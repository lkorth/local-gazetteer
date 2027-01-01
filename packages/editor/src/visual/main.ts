/**
 * The visual editor (decision 0037). The editor script loads this file unless someone chose
 * Markdown. The Markdown in the text box stays the text of the page: this writes into it after
 * each change, and reads it again whenever something else changed it.
 */
import { commandsCtx, editorViewCtx, editorViewOptionsCtx, rootCtx } from '@milkdown/core';
import type { MilkdownPlugin } from '@milkdown/ctx';
import { history, redoCommand, undoCommand } from '@milkdown/plugin-history';
import * as commonmark from '@milkdown/preset-commonmark';
import * as gfm from '@milkdown/preset-gfm';
import { gapCursor } from '@milkdown/prose/gapcursor';
import { closeHistory, redoDepth, undoDepth } from '@milkdown/prose/history';
import { InputRule } from '@milkdown/prose/inputrules';
import type { Node } from '@milkdown/prose/model';
import {
  AllSelection,
  EditorState,
  NodeSelection,
  Plugin,
  Selection,
  TextSelection,
} from '@milkdown/prose/state';
import type { Command, Transaction } from '@milkdown/prose/state';
import {
  deleteColumn,
  deleteRow,
  deleteTable,
  isInTable,
  selectedRect,
} from '@milkdown/prose/tables';
import type { EditorView } from '@milkdown/prose/view';
import type { $Command } from '@milkdown/utils';
import { $inputRule, $prose, $view } from '@milkdown/utils';
import { TIDYING, sameLabel } from '../shared.js';
import type { PageLink, VisualModule, VisualText } from '../visual-text.js';
import { webAddress } from '@local-gazetteer/core/writing';
import { isItsAddress } from './addresses.js';
import { headingRule, keepWhole, keys, topLevel, webLinkAt, withLine } from './behavior.js';
import { changeButton, selectedPiece } from './change-button.js';
import { clipboard } from './clipboard.js';
import { PAUSE, WHOLE_TEXT } from './composition.js';
import { photoView } from './photo-view.js';
import { referenceNumbers } from './reference-numbers.js';
import { tableView } from './table-view.js';
import type { Settled } from './setup.js';
import {
  blockWriter,
  makeEditor,
  parseDocument,
  readMarkdown,
  settle,
  settleNear,
} from './setup.js';
import { SourceText, isEmptyParagraph } from './source-text.js';
import { offsetAt, positionAt } from './spot.js';
import { keepInView } from './keep-in-view.js';
import { makeToolbar } from './toolbar.js';
import { wikiLinkText } from './wiki-link.js';

/** A pause in typing before the editor reads back what it wrote. */
const PAUSE_MS = 400;

const NEW_TABLE = '|  |  |\n| - | - |\n|  |  |\n|  |  |\n';

export const openVisual: VisualModule['openVisual'] = async (options) => {
  const { text, root, forms } = options;
  const page = Object.assign(document.createElement('div'), { className: 'visual-holder' });
  /** Says that a block reads differently on the page, for as long as it does. */
  const problem = Object.assign(document.createElement('div'), { className: 'text-status' });
  problem.setAttribute('role', 'status');

  /** Null until the editor is on the page. */
  let inView: ReturnType<typeof keepInView> | null = null;
  const isHeadingRule = new Set<MilkdownPlugin>([commonmark.wrapInHeadingInputRule].flat());
  const isHeadingKey = new Set<MilkdownPlugin>([commonmark.headingKeymap].flat());
  const editor = await makeEditor()
    .config((ctx) => {
      ctx.set(rootCtx, page);
      ctx.set(editorViewOptionsCtx, {
        attributes: {
          'aria-labelledby': options.label,
          ...(options.description && { 'aria-describedby': options.description }),
          'aria-multiline': 'true',
          class: 'visual-page',
          ...(text.getAttribute('aria-invalid') && { 'aria-invalid': 'true' }),
          spellcheck: 'true',
        },
        handleScrollToSelection: () => {
          inView?.showCursor();
          return inView !== null;
        },
        dispatchTransaction(this: EditorView, tr: Transaction) {
          apply(this, tr);
        },
      });
    })
    .use(keys)
    .use(keepWhole)
    .use(headingRule)
    .use(
      $inputRule(
        () =>
          // Two brackets start a link in the text box too.
          new InputRule(/\[\[$/, (state, _match, start, end) => {
            // In code and in another link, they are words.
            const marks = state.storedMarks ?? state.selection.$from.marks();
            if (marks.some(({ type }) => type.name === 'link' || type.name === 'inlineCode'))
              return null;
            window.setTimeout(() => runForm(changePageLink));
            return state.tr.delete(start, end);
          }),
      ),
    )
    .use(commonmark.inputRules.filter((plugin) => !isHeadingRule.has(plugin)))
    .use(commonmark.markInputRules)
    .use(commonmark.keymap.filter((plugin) => !isHeadingKey.has(plugin)))
    .use(commonmark.commands)
    .use([gfm.insertTableInputRule, gfm.wrapInTaskListInputRule])
    .use(gfm.markInputRules)
    .use([gfm.tableKeymap, gfm.strikethroughKeymap].flat())
    .use(gfm.commands)
    .use(history)
    .use(clipboard(forms.say))
    .use($view(commonmark.imageSchema.node, () => photoView))
    .use(referenceNumbers)
    .use(tableView)
    .use($prose(() => gapCursor()))
    .use(
      $prose(
        () =>
          new Plugin({
            props: {
              handleKeyDown: (view, event) => {
                if (event.key !== 'Enter') return false;
                if (selectedPiece(view.state, 'wiki_link')) runForm(changePageLink);
                else if (selectedPiece(view.state, 'reference_mark')) changeReference();
                else return false;
                return true;
              },
            },
          }),
      ),
    )
    .create();
  if (options.signal.aborted) {
    await editor.destroy();
    return null;
  }
  const { ctx } = editor;
  const view = ctx.get(editorViewCtx);
  const writeBlocks = blockWriter(ctx);
  const source = new SourceText(writeBlocks);
  const read = (markdown: string) => {
    const loaded = readMarkdown(ctx, writeBlocks, markdown);
    return loaded && { ...loaded, doc: withLine(loaded.doc) };
  };

  /** What the text box has if nothing else changed it. */
  let known = '';
  /** How often another text came in. A form is about the text that was there when it opened. */
  let loads = 0;
  let isOpen = false;
  let wasInText = false;
  /** True from a change until the cursor moves by itself. */
  let isTyping = false;
  let timer: number | undefined;
  const listening = new AbortController();

  const destroy = () => {
    isOpen = false;
    listening.abort();
    window.clearTimeout(timer);
    void editor.destroy().catch(() => undefined);
    root.replaceChildren();
  };
  const leave = (reason: 'unreadable' | 'failed') => {
    if (!isOpen) return;
    const hadFocus = root.contains(document.activeElement);
    destroy();
    options.leave(reason, hadFocus);
  };
  /** Runs something that must never cost the author their text, which the text box still has. */
  const safely = (run: () => void) => {
    if (!isOpen) return;
    try {
      run();
    } catch (error) {
      console.error(error);
      leave('failed');
    }
  };

  const runForm = (form: () => Promise<void>) =>
    void form().catch((error: unknown) => {
      console.error(error);
      leave('failed');
    });

  /** Shows a text that came from somewhere else. No undo leads from it to an older one. */
  const load = (markdown: string): boolean => {
    const loaded = read(markdown);
    if (!loaded) return false;
    source.clear();
    source.load(loaded);
    known = markdown;
    loads++;
    // The cursor is no longer where the author put it.
    wasInText = view.hasFocus();
    // A text that nobody changed reads as itself.
    settled = { ...source.write(loaded.doc), problem: null };
    whole = loaded.doc;
    problem.replaceChildren();
    const { plugins } = view.state;
    view.updateState(EditorState.create({ doc: loaded.doc, plugins: [...plugins] }));
    return true;
  };
  /** The text box is right if it has another text than this wrote, for example a draft. */
  const sync = (): boolean => {
    if (text.value === known) return true;
    window.clearTimeout(timer);
    if (load(text.value)) {
      bar.update();
      button.update(view);
      return true;
    }
    leave('unreadable');
    return false;
  };
  /** With `isTidying`, the author did nothing, so a message about what they did stays. */
  const writeOut = (markdown: string, isTidying = false) => {
    if (markdown === known) return;
    known = markdown;
    text.value = markdown;
    text.dispatchEvent(
      new InputEvent('input', { bubbles: true, inputType: isTidying ? TIDYING : '' }),
    );
  };
  function apply(now: EditorView, tr: Transaction) {
    if (!isOpen) return now.updateState(now.state.apply(tr));
    safely(() => {
      // A change of an older text must not go over a newer one.
      if (tr.docChanged && !sync()) return;
      const { doc } = now.state;
      if (!tr.before.eq(doc)) return;
      now.updateState(now.state.apply(tr));
      // An address or a link to a page can change after a pause, without a change in `tr`.
      const isChanged = now.state.doc !== doc;
      if (isChanged) isTyping = true;
      else if (tr.selectionSet) isTyping = false;
      if (isChanged) {
        writeOut(source.write(now.state.doc).markdown, !tr.docChanged);
        window.clearTimeout(timer);
        timer = window.setTimeout(check, PAUSE_MS);
      }
      bar.update();
      button.update(now);
    });
  }

  /** The last text that read back as its author sees it. */
  let settled: Settled | null = null;
  /** The document that was read back as a whole. */
  let whole: Node | null = null;
  /** Reads back what this wrote. */
  const check = () => {
    window.clearTimeout(timer);
    if (view.composing) {
      timer = window.setTimeout(check, PAUSE_MS);
      return;
    }
    safely(() => checkNow(false));
  };
  const checkNow = (isWhole: boolean) => {
    window.clearTimeout(timer);
    if (!sync()) return;
    if (!view.composing) view.dispatch(view.state.tr.setMeta(PAUSE, true));
    if (!isOpen) return;
    window.clearTimeout(timer);
    const { doc } = view.state;
    if (whole === doc) return;
    settled = isWhole ? settle(ctx, source, doc) : settleNear(ctx, source, doc, settled);
    if (isWhole) whole = doc;
    writeOut(settled.markdown, true);
    const words = settled.problem && differs(settled.problem);
    if (words === problem.textContent) return;
    problem.replaceChildren(
      ...(words ? [Object.assign(document.createElement('p'), { textContent: words })] : []),
    );
  };

  /** An answer to a form comes while the focus is elsewhere, and nothing scrolls to the cursor then. */
  const focusText = () => {
    view.focus();
    inView?.showCursor();
  };
  const run = <T>(command: $Command<T>, payload?: T) => {
    ctx.get(commandsCtx).call(command.key, payload);
    focusText();
  };
  const can = (command: Command) => () => command(view.state);
  const act = (command: Command) => () => {
    command(view.state, view.dispatch);
    focusText();
  };

  const pieceAt = (state: EditorState) => {
    const page = selectedPiece(state, 'wiki_link');
    if (page) return { kind: 'link' as const, end: page.pos + 1 };
    const mark = selectedPiece(state, 'reference_mark');
    if (mark) return { kind: 'reference' as const, end: mark.pos + 1 };
    const link = webLinkAt(ctx, state);
    // Right after an address that someone types, the button would be in the way.
    const isWritten = isTyping && state.selection.empty && state.selection.from === link?.to;
    return link && !isWritten
      ? { kind: 'link' as const, end: Math.max(state.selection.to, link.from + 1) }
      : null;
  };
  const button = changeButton(pieceAt, (kind) => {
    if (kind === 'reference') changeReference();
    else if (selectedPiece(view.state, 'wiki_link')) runForm(changePageLink);
    else runForm(changeWebLink);
  });
  const changeReference = () => {
    const mark = selectedPiece(view.state, 'reference_mark');
    if (mark) forms.changeReference(String(mark.node.attrs.label));
  };

  /** Runs what a form asks for, if the text is still the one that the form was about. */
  const ifSameText = () => {
    const before = loads;
    return (run: () => void) =>
      safely(() => {
        if (!sync()) return;
        if (loads === before) return run();
        forms.say('Your text changed while the form was open. Check it, then try again.');
      });
  };

  async function changePageLink() {
    const old = selectedPiece(view.state, 'wiki_link');
    const { from, to } = view.state.selection;
    const words = view.state.doc.textBetween(from, to, ' ', ' ').trim();
    const attrs = old?.node.attrs as { target: string; label: string } | undefined;
    const then = ifSameText();
    const remove = () =>
      then(() => {
        if (!old || !attrs) return;
        const plain = view.state.schema.text(attrs.label || attrs.target, old.node.marks);
        view.dispatch(view.state.tr.replaceWith(old.pos, old.pos + 1, plain));
        focusText();
      });
    const link = await (attrs
      ? forms.askForPage('', { target: attrs.target, words: attrs.label }, remove)
      : forms.askForPage(words));
    if (link) then(() => putPageLink(link, old?.node));
  }
  function putPageLink(link: PageLink, old: Node | undefined) {
    const { state } = view;
    const { $to } = state.selection;
    const label = link.words === link.target ? '' : link.words;
    const node = state.schema.nodes.wiki_link?.create(
      { target: link.target, label, value: wikiLinkText(link.target, label) },
      null,
      old?.marks ??
        $to.marks().filter(({ type }) => type.name !== 'link' && type.name !== 'inlineCode'),
    );
    if (!node) return;
    const { tr } = state;
    // A selection of more than one paragraph stays, and the link goes after it.
    if (state.selection.$from.sameParent($to)) tr.replaceSelectionWith(node, false);
    else tr.insert($to.pos, node);
    const after = tr.mapping.map($to.pos);
    view.dispatch(tr.setSelection(TextSelection.near(tr.doc.resolve(after), -1)).scrollIntoView());
    focusText();
  }

  async function changeWebLink() {
    const old = webLinkAt(ctx, view.state);
    // Readers see an address as a link in any case.
    const isAddress =
      old !== undefined && isItsAddress(view.state.doc.textBetween(old.from, old.to), old.href);
    const needsWords = !old && view.state.selection.empty;
    const then = ifSameText();
    const answer = await forms.ask<'address' | 'words'>({
      title: old ? 'Change the link' : 'Link to a website',
      submit: old ? 'Save link' : 'Add link',
      fields: [
        {
          name: 'address',
          label: 'Web address',
          hint: 'For example: https://www.example.org',
          value: old?.href ?? '',
          inputMode: 'url',
        },
        ...(needsWords
          ? [
              {
                name: 'words' as const,
                label: 'Words in the text, if not the address',
                value: '',
              },
            ]
          : []),
      ],
      check: ({ address }) =>
        linkAddress(address)
          ? null
          : { address: 'This isn’t a web address. Check it, and start it with https://.' },
      ...(!isAddress &&
        old && {
          remove: {
            label: 'Remove link',
            run: () => then(() => run(commonmark.removeLinkCommand)),
          },
        }),
    });
    const href = answer && linkAddress(answer.address);
    if (!answer || !href) return;
    const words = needsWords ? answer.words.replace(/\s+/g, ' ').trim() : '';
    then(() =>
      run(commonmark.setLinkCommand, {
        href,
        title: old?.title ?? null,
        ...(needsWords && { text: words || href }),
      }),
    );
  }

  const format = () => commonmark.getCommonmarkFormat(ctx, view.state);
  const heading = (smaller: 0 | 1) => {
    const level = () => topLevel(view.state.doc) + smaller;
    return {
      isOn: () => format().headingLevel === level(),
      run: () =>
        format().headingLevel === level()
          ? run(commonmark.turnIntoTextCommand)
          : run(commonmark.wrapInHeadingCommand, level()),
      canRun: () => !inTable() && !inCode(),
    };
  };
  const inTable = () => isInTable(view.state);
  const inCode = () => {
    const { $from, $to } = view.state.selection;
    return Boolean($from.parent.type.spec.code || $to.parent.type.spec.code);
  };
  const takesWords = () => view.state.selection.$to.parent.inlineContent && !inCode();
  /** The same for what changes words in place, which a selection of everything can have too. */
  const changesWords = () => takesWords() || view.state.selection instanceof AllSelection;
  /** A table needs its first row and one more, or the site doesn't show it as a table. */
  const canRemoveRow = () => {
    if (!inTable()) return false;
    const { top, bottom, map } = selectedRect(view.state);
    return top > 0 && map.height - (bottom - top) >= 2;
  };
  const list = (kind: 'bullet' | 'ordered', command: $Command<unknown>) => ({
    isOn: () => format().list === kind,
    run: () => run(command),
    canRun: () => !inTable() && !inCode(),
  });
  const bar = makeToolbar(
    [
      { label: 'Heading', icon: 'heading', only: 'outside table', ...heading(0) },
      { label: 'Smaller heading', icon: 'smallHeading', only: 'outside table', ...heading(1) },
      {
        label: 'Bold',
        icon: 'bold',
        run: () => run(commonmark.toggleStrongCommand),
        isOn: () => format().strong,
        canRun: changesWords,
      },
      {
        label: 'Italic',
        icon: 'italic',
        run: () => run(commonmark.toggleEmphasisCommand),
        isOn: () => format().emphasis,
        canRun: changesWords,
      },
      {
        label: 'List',
        icon: 'list',
        only: 'outside table',
        ...list('bullet', commonmark.toggleBulletListCommand),
      },
      {
        label: 'Numbered list',
        icon: 'numberedList',
        only: 'outside table',
        ...list('ordered', commonmark.toggleOrderedListCommand),
      },
      {
        label: 'Quote',
        icon: 'quote',
        only: 'outside table',
        run: () => run(commonmark.toggleBlockquoteCommand),
        isOn: () => format().blockquote,
        canRun: () => !inTable() && !inCode(),
      },
      {
        label: 'Link to a page',
        icon: 'page',
        run: () => runForm(changePageLink),
        canRun: takesWords,
      },
      {
        label: 'Link to a website',
        icon: 'website',
        run: () => runForm(changeWebLink),
        canRun: changesWords,
      },
      { label: 'Add a reference', icon: 'reference', run: () => forms.addReference() },
      ...(forms.addPhoto
        ? [{ label: 'Add a photo', icon: 'photo' as const, run: forms.addPhoto }]
        : []),
      {
        label: 'Add a table',
        icon: 'table',
        only: 'outside table',
        run: () => {
          insertBelow(NEW_TABLE, 'start');
        },
        canRun: () => view.state.selection.$from.depth > 0 && !inCode(),
      },
      {
        label: 'Add a row',
        icon: 'addRow',
        only: 'in table',
        run: () => run(gfm.addRowAfterCommand),
      },
      {
        label: 'Add a column',
        icon: 'addColumn',
        only: 'in table',
        run: () => run(gfm.addColAfterCommand),
      },
      {
        label: 'Remove row',
        icon: 'removeRow',
        only: 'in table',
        run: act(deleteRow),
        canRun: canRemoveRow,
      },
      {
        label: 'Remove column',
        icon: 'removeColumn',
        only: 'in table',
        run: act(deleteColumn),
        canRun: can(deleteColumn),
      },
      { label: 'Remove table', icon: 'removeTable', only: 'in table', run: act(deleteTable) },
      {
        label: 'Undo',
        icon: 'undo',
        run: () => run(undoCommand),
        canRun: () => undoDepth(view.state) > 0,
      },
      {
        label: 'Redo',
        icon: 'redo',
        run: () => run(redoCommand),
        canRun: () => redoDepth(view.state) > 0,
      },
    ],
    inTable,
  );

  /**
   * Puts blocks below the one with the cursor, or in its place if it's an empty line. They go to the
   * end if the author never was in the text. The cursor goes to their start or their end.
   */
  const insertBelow = (markdown: string, cursor: 'start' | 'end') => {
    const { state } = view;
    const { content } = parseDocument(ctx, markdown);
    const { $to } = state.selection;
    const isIn = wasInText && $to.depth > 0;
    const isEmptyLine = isIn && $to.depth === 1 && isEmptyParagraph($to.parent);
    const to = isIn ? $to.after(1) : endOfText(state.doc);
    const from = isEmptyLine ? $to.before(1) : to;
    const tr = closeHistory(state.tr).replaceWith(from, to, content);
    const end = from + content.size;
    tr.setSelection(
      cursor === 'start'
        ? Selection.near(tr.doc.resolve(from + 1))
        : Selection.near(tr.doc.resolve(end), -1),
    );
    view.dispatch(tr.scrollIntoView());
    focusText();
  };

  /** Every node of a type, with its place. */
  const all = (name: string, label: string) => {
    const found: { node: Node; pos: number }[] = [];
    view.state.doc.descendants((node, pos) => {
      if (node.type.name === name && sameLabel(String(node.attrs.label)) === sameLabel(label))
        found.push({ node, pos });
    });
    return found;
  };
  /** Where a mark can go: at the cursor, after the link or code around it, or after all words. */
  const placeForMark = (): { at: number; where: 'cursor' | 'end' } | null => {
    const { $to } = view.state.selection;
    if (wasInText && $to.parent.inlineContent && !inCode()) {
      let at = $to.pos;
      for (;;) {
        const $at = view.state.doc.resolve(at);
        const { nodeBefore, nodeAfter } = $at;
        const isInside = nodeAfter?.marks.some(
          (mark) =>
            (mark.type.name === 'link' || mark.type.name === 'inlineCode') &&
            nodeBefore?.marks.some((other) => other.eq(mark)),
        );
        if (!isInside || !nodeAfter) break;
        at = $at.pos + nodeAfter.nodeSize;
      }
      return { at, where: 'cursor' };
    }
    let words: number | null = null;
    let line: number | null = null;
    view.state.doc.descendants((node, pos) => {
      if (!node.isTextblock || node.type.spec.code) return;
      line ??= pos + 1;
      if (node.content.size) words = pos + 1 + node.content.size;
    });
    const at = words ?? line;
    return at === null ? null : { at, where: 'end' };
  };

  root.replaceChildren(bar.element, page, problem);
  page.append(button.element);
  // Whoever clicks below the last line wants to go on there.
  page.addEventListener('mousedown', (event) => {
    if (event.target !== page) return;
    event.preventDefault();
    view.dispatch(view.state.tr.setSelection(Selection.atEnd(view.state.doc)));
    focusText();
  });

  if (!load(text.value)) {
    destroy();
    return null;
  }
  isOpen = true;
  inView = keepInView({ view, root, bar: bar.element, signal: listening.signal });

  const on = { signal: listening.signal, capture: true };
  const syncSafely = () => safely(() => void sync());
  for (const type of ['beforeinput', 'keydown', 'compositionstart', 'paste', 'drop', 'focus'])
    view.dom.addEventListener(type, syncSafely, on);
  view.dom.addEventListener('focus', () => (wasInText = true), on);
  // A form that closes gives the focus back, but a phone leaves the cursor outside the text.
  view.dom.addEventListener(
    'focus',
    () =>
      window.setTimeout(() => {
        const { anchorNode } = document.getSelection() ?? {};
        if (isOpen && view.hasFocus() && !view.dom.contains(anchorNode ?? null)) focusText();
      }, 30),
    on,
  );
  for (const type of ['input', 'change']) text.addEventListener(type, syncSafely, on);
  // A browser fills the text box again after a reload, and not every one says so.
  for (const type of ['pageshow', 'load'])
    window.addEventListener(type, () => window.setTimeout(syncSafely), on);
  document.addEventListener(
    'visibilitychange',
    () => {
      if (document.visibilityState === 'hidden') safely(() => checkNow(true));
    },
    on,
  );
  window.addEventListener(
    'error',
    ({ filename }) => {
      if (filename === import.meta.url) leave('failed');
    },
    on,
  );
  window.addEventListener('resize', () => safely(() => button.update(view)), on);

  const visual: VisualText = {
    setText: (markdown) =>
      safely(() => {
        if (!sync()) return;
        const loaded = read(markdown);
        if (!loaded) {
          writeOut(markdown);
          return leave('unreadable');
        }
        const before = source.write(view.state.doc);
        // So that an undo gives back the text of now.
        source.load({ source: before.markdown, nodes: before.nodes, places: before.places });
        source.load(loaded);
        const [old, now] = [view.state.doc.children, loaded.doc.children];
        let start = 0;
        while (start < old.length && start < now.length && old[start]?.eq(now[start] as Node))
          start++;
        let end = 0;
        const most = Math.min(old.length, now.length) - start;
        while (end < most && old.at(-1 - end)?.eq(now.at(-1 - end) as Node)) end++;
        const sizeOf = (nodes: Node[]) => nodes.reduce((sum, { nodeSize }) => sum + nodeSize, 0);
        const from = sizeOf(old.slice(0, start));
        const to = from + sizeOf(old.slice(start, old.length - end));
        const tr = closeHistory(view.state.tr).setMeta(WHOLE_TEXT, true);
        if (start + end < Math.max(old.length, now.length))
          view.dispatch(tr.replaceWith(from, to, now.slice(start, now.length - end)));
        // Right away, so that what the author sees now is what a button takes back.
        checkNow(false);
      }),
    addMark: (label, words) => {
      let where: 'cursor' | 'end' | null = null;
      safely(() => {
        if (!sync()) return;
        const place = placeForMark();
        const { reference_mark: mark, reference_text: reference } = view.state.schema.nodes;
        if (!place || !mark || !reference) return;
        const tr = closeHistory(view.state.tr).insert(place.at, mark.create({ label }));
        let after = place.at + 1;
        if (words !== undefined) {
          let end = tr.doc.content.size;
          tr.doc.forEach((node, offset) => {
            if (node.type === reference) end = offset + node.nodeSize;
          });
          const node = reference.create({ label, value: words });
          tr.insert(end, node);
          if (end < after) after += node.nodeSize;
        }
        tr.setSelection(TextSelection.create(tr.doc, after));
        view.dispatch(tr.scrollIntoView());
        focusText();
        ({ where } = place);
      });
      return where;
    },
    isMarkAtCursor: () => placeForMark()?.where === 'cursor',
    addPhoto: (line) =>
      safely(() => {
        if (sync()) insertBelow(line, 'end');
      }),
    select: (start) => {
      let isFound = false;
      safely(() => {
        if (!sync()) return;
        const { doc } = view.state;
        const at = positionAt(doc, source.write(doc), start, (words) => parseDocument(ctx, words));
        if (at === null) return;
        const $at = doc.resolve(at);
        const isPiece = $at.nodeAfter?.isAtom && !$at.nodeAfter.isText;
        const selection = isPiece ? NodeSelection.create(doc, at) : Selection.near($at);
        view.dispatch(view.state.tr.setSelection(selection).scrollIntoView());
        focusText();
        isFound = true;
      });
      return isFound;
    },
    selectMark: (label) => {
      let index: number | null = null;
      safely(() => {
        const marks = all('reference_mark', label);
        const current = marks.findIndex(
          ({ pos }) => pos === selectedPiece(view.state, 'reference_mark')?.pos,
        );
        const next = (current + 1) % marks.length;
        const mark = marks[next];
        if (!mark) return;
        const selection = NodeSelection.create(view.state.doc, mark.pos);
        view.dispatch(view.state.tr.setSelection(selection).scrollIntoView());
        focusText();
        index = next;
      });
      return index;
    },
    isWritingAt: (start) => {
      if (!view.hasFocus()) return false;
      const { doc, selection } = view.state;
      const block = doc.maybeChild(selection.$head.index(0));
      const { nodes, places } = source.write(doc);
      const place = block && places[nodes.indexOf(block)];
      return Boolean(place && place.from <= start && start <= place.to);
    },
    focus: () => focusText(),
    finish: () => safely(() => checkNow(true)),
    close: () => {
      let caret: number | null = null;
      safely(() => {
        checkNow(true);
        const { doc, selection } = view.state;
        if (isOpen && wasInText)
          caret = offsetAt(doc, source.write(doc), selection.head, writeBlocks);
      });
      destroy();
      return caret;
    },
  };
  const caret = options.caret();
  if (caret !== null) {
    wasInText = true;
    const { doc } = view.state;
    const at = positionAt(doc, source.write(doc), caret, (words) => parseDocument(ctx, words));
    if (at !== null) view.dispatch(view.state.tr.setSelection(Selection.near(doc.resolve(at))));
  }
  bar.update();
  return visual;
};

/** An address for a link of the text. The form for references takes no mail address. */
function linkAddress(value: string): string | null {
  const address = value.trim();
  const mail = /^(?:mailto:)?([^\s@/:]+@[^\s@/:]+\.[^\s@/:]+)$/i.exec(address)?.[1];
  return mail ? `mailto:${mail}` : webAddress(address) || null;
}

/** Where the blocks end that show. */
function endOfText(doc: Node): number {
  let end = 0;
  doc.forEach((node, offset) => {
    if (node.type.name !== 'reference_text') end = offset + node.nodeSize;
  });
  return end;
}

function differs(node: Node): string {
  const words = node.textContent.trim().replace(/\s+/g, ' ');
  const short = words.length > 40 ? `${words.slice(0, 40).trimEnd()}…` : words;
  const where = short ? `The text around “${short}”` : 'A part of your text';
  return `${where} can look different on the page than it does here. Press “Preview” to check it.`;
}
