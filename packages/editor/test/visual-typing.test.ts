// @vitest-environment happy-dom
import { editorViewCtx, rootCtx } from '@milkdown/core';
import type { Ctx } from '@milkdown/ctx';
import { history } from '@milkdown/plugin-history';
import * as commonmark from '@milkdown/preset-commonmark';
import { undo } from '@milkdown/prose/history';
import type { Node } from '@milkdown/prose/model';
import { EditorState, NodeSelection, TextSelection } from '@milkdown/prose/state';
import type { EditorView } from '@milkdown/prose/view';
import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { headingRule, keepWhole, keys, withLine } from '../src/visual/behavior.js';
import { clipboard } from '../src/visual/clipboard.js';
import { tableView } from '../src/visual/table-view.js';
import { blockWriter, makeEditor, parseDocument } from '../src/visual/setup.js';

/** The editor in a page that has no layout. What needs one is in the end-to-end tests. */
let view: EditorView;
let ctx: Ctx;
let said: string[] = [];

beforeAll(async () => {
  const editor = await makeEditor()
    .config((one) => one.set(rootCtx, document.body))
    .use([keys, keepWhole, headingRule])
    .use(commonmark.commands)
    .use(history)
    .use(tableView)
    .use(clipboard((message) => said.push(message)))
    .create();
  ({ ctx } = editor);
  view = ctx.get(editorViewCtx);
});
beforeEach(() => {
  said = [];
});

function show(markdown: string): void {
  const doc = withLine(parseDocument(ctx, markdown));
  view.updateState(EditorState.create({ doc, plugins: [...view.state.plugins] }));
}
const markdown = () => blockWriter(ctx)(view.state.doc.children).filter(Boolean).join('\n\n');

/** Right after these words, or at the start of the text. */
function cursorAfter(words: string): void {
  let at = 1;
  view.state.doc.descendants((node, pos) => {
    const found = node.isText ? (node.text?.indexOf(words) ?? -1) : -1;
    if (found >= 0) at = pos + found + words.length;
  });
  view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, at)));
}
function type(text: string): void {
  for (const sign of text) {
    const { from, to } = view.state.selection;
    const isTaken = view.someProp('handleTextInput', (handle) =>
      handle(view, from, to, sign, () => view.state.tr.insertText(sign, from, to)),
    );
    if (!isTaken) view.dispatch(view.state.tr.insertText(sign, from, to));
  }
}
const press = (key: string, more: object = {}) =>
  Boolean(
    view.someProp('handleKeyDown', (handle) =>
      handle(view, new KeyboardEvent('keydown', { key, ...more })),
    ),
  );
const nodesNamed = (name: string) => {
  const found: Node[] = [];
  view.state.doc.descendants((node) => void (node.type.name === name && found.push(node)));
  return found;
};

describe('typing', () => {
  it.each([
    ['# ', 2],
    ['## ', 2],
    ['### ', 3],
  ])('%j starts a heading', (signs, level) => {
    show('');
    cursorAfter('');
    type(`${signs}Title`);
    expect(view.state.doc.child(0).attrs.level).toBe(level);
  });

  it('starts no heading in a table', () => {
    show('| a | b |\n|---|---|\n| c | d |\n');
    view.dispatch(view.state.tr.insertText('## ', 1));
    cursorAfter('c');
    view.dispatch(view.state.tr.delete(view.state.selection.from - 1, view.state.selection.from));
    type('# ');
    expect(nodesNamed('heading')).toHaveLength(0);
  });

  it('makes a link of an address, without the end of the sentence', () => {
    show('See\n');
    cursorAfter('See');
    type(' (https://x.example/a_b), and https://y.example. End');
    const links = nodesNamed('text').filter(({ marks }) => marks.length);
    expect(links.map(({ text }) => text)).toEqual(['https://x.example/a_b', 'https://y.example']);
    expect(links.map(({ marks }) => marks[0]?.attrs.href as string)).toEqual(
      links.map(({ text }) => text),
    );
    expect(view.state.doc.textContent).toBe(
      'See (https://x.example/a_b), and https://y.example. End',
    );
  });

  /** The address and the words of every link. */
  const links = () =>
    nodesNamed('text').flatMap(({ marks, text }) =>
      marks
        .filter(({ type }) => type.name === 'link')
        .map(({ attrs }) => [text, attrs.href as string]),
    );

  it('corrects the link of an address whose words change', () => {
    show('See https://x.example now, and [their page](https://y.example).\n');
    cursorAfter('x.example');
    type('/abc');
    expect(links()).toEqual([
      ['https://x.example/abc', 'https://x.example/abc'],
      ['their page', 'https://y.example'],
    ]);
    const { from } = view.state.selection;
    view.dispatch(view.state.tr.delete(from - 8, from));
    expect(links()[0]).toEqual(['https://x.exa', 'https://x.exa']);
    // Without its start it's no address, and readers see no link.
    view.dispatch(view.state.tr.delete(5, 13));
    expect(links()).toEqual([['their page', 'https://y.example']]);
    expect(markdown()).toBe('See x.exa now, and [their page](https://y.example).');
  });

  it('leaves the link with its own words alone', () => {
    show('See [y.example](https://y.example/a) and `me@x.example`.\n');
    cursorAfter('y.exa');
    type('mm');
    cursorAfter('me@x.exa');
    type('mm');
    expect(links()).toEqual([['y.exammmple', 'https://y.example/a']]);
  });

  it('makes a link of an address before Enter, and none in code', () => {
    show('See https\n');
    cursorAfter('https');
    type('://x.example');
    press('Enter');
    expect(nodesNamed('text').some(({ marks }) => marks.length)).toBe(true);
    show('```\nSee\n```\n');
    cursorAfter('See');
    type(' https://x.example ');
    expect(nodesNamed('text').some(({ marks }) => marks.length)).toBe(false);
  });

  it('shows a link to a page as soon as its words make one', () => {
    show('See [[Elm Park\n');
    cursorAfter('Park');
    type(']] now');
    expect(nodesNamed('wiki_link')).toHaveLength(1);
    expect(markdown()).toBe('See [[Elm Park]] now');
  });

  it('waits with that for the end of a composition', () => {
    show('See [[Elm Park\n');
    cursorAfter('Park');
    view.dom.dispatchEvent(new CompositionEvent('compositionstart'));
    view.dispatch(view.state.tr.insertText(']]'));
    expect(nodesNamed('wiki_link')).toHaveLength(0);
    view.dom.dispatchEvent(new CompositionEvent('compositionend'));
    type('.');
    expect(nodesNamed('wiki_link')).toHaveLength(1);
  });
});

describe('keys', () => {
  it('make words of a heading at its start', () => {
    show('## Title\n');
    cursorAfter('');
    expect(press('Backspace')).toBe(true);
    expect(markdown()).toBe('Title');
  });

  it('move an item of a list in and out', () => {
    show('- one\n- two\n');
    cursorAfter('two');
    press(']', { ctrlKey: true });
    expect(markdown()).toBe('- one\n  - two');
    press('[', { ctrlKey: true });
    expect(markdown()).toBe('- one\n- two');
  });

  it('leave the keys for the history of the browser alone outside a list', () => {
    show('one\n');
    cursorAfter('one');
    for (const key of ['[', ']']) expect(press(key, { metaKey: true })).toBe(false);
    show('- one\n');
    cursorAfter('one');
    for (const key of [']', '[']) expect(press(key, { ctrlKey: true })).toBe(true);
  });

  it('leave the Tab key to the browser', () => {
    show('- one\n- two\n');
    cursorAfter('two');
    const tab = new KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true });
    view.dom.dispatchEvent(tab);
    expect(tab.defaultPrevented).toBe(false);
    expect(markdown()).toBe('- one\n- two');
  });
});

describe('references that nobody sees', () => {
  const TEXT = 'One.[^1]\n\n[^1]: A sign.\n\nTwo.\n';

  it('come back after a change that took them by accident, and an undo is exact', () => {
    show(TEXT);
    const before = view.state.doc;
    const { doc } = view.state;
    // From the end of the first paragraph to the start of the last one.
    const from = doc.child(0).nodeSize - 1;
    const to = doc.child(0).nodeSize + doc.child(1).nodeSize + 1;
    view.dispatch(view.state.tr.delete(from, to));
    expect(markdown()).toBe('One.[^1]Two.\n\n[^1]: A sign.');
    undo(view.state, view.dispatch);
    expect(view.state.doc.eq(before)).toBe(true);
  });

  it('go with everything else', () => {
    show(TEXT);
    view.dispatch(view.state.tr.delete(0, view.state.doc.content.size));
    expect(markdown()).toBe('');
    expect(nodesNamed('reference_text')).toHaveLength(0);
  });
});

it('a table at the end keeps a line below it', () => {
  show('| a | b |\n|---|---|\n| c | d |\n');
  const { doc, tr } = view.state;
  expect(doc.childCount).toBe(2);
  // The box around it scrolls, and not the page.
  expect(view.dom.querySelectorAll('.visual-table > table > tbody > tr')).toHaveLength(2);
  view.dispatch(tr.delete(doc.child(0).nodeSize, doc.content.size));
  expect(view.state.doc.childCount).toBe(2);
  expect(view.state.doc.child(1).type.name).toBe('paragraph');
});

describe('pasting', () => {
  /** As the browser does with a clipboard that only has words. */
  const pasteWords = (text: string) => {
    const clipboardData = new DataTransfer();
    clipboardData.setData('text/plain', text);
    view.dom.dispatchEvent(new ClipboardEvent('paste', { clipboardData, cancelable: true }));
  };

  it('reads plain text as Markdown, and joins words to the paragraph', () => {
    show('Start  end\n');
    cursorAfter('Start ');
    pasteWords('**bold** [[Oak]]');
    expect(markdown()).toBe('Start **bold** [[Oak]] end');
    show('');
    pasteWords('## Plan\r\n\r\n- one\r\n- two');
    expect(markdown()).toBe('## Plan\n\n- one\n- two');
  });

  it('keeps the signs if someone asks for the plain words', () => {
    show('');
    view.pasteText('**bold**\n- one');
    expect(markdown()).toBe('\\*\\*bold\\*\\*\n\n\\- one');
  });

  it('keeps the words of code', () => {
    show('```\na\n```\n');
    cursorAfter('a');
    view.pasteText('**b**\n[[c]]');
    expect(view.state.doc.child(0).textContent).toBe('a**b**\n[[c]]');
  });

  it('takes over HTML', () => {
    show('');
    view.pasteHTML(
      '<h1>Big</h1><p>See [[Oak]], <b>this</b> and <a href="/x">that</a></p><table><tr><td>a</td><td>b</td></tr><tr><td>c</td><td><p>d</p><p>e</p></td></tr></table>',
    );
    expect(markdown().replace(/ +\|/g, ' |').replace(/:?-+/g, '-')).toBe(
      '## Big\n\nSee [[Oak]], **this** and that\n\n| a | b |\n| - | - |\n| c | d e |',
    );
  });

  it('brings back what it copied itself', () => {
    const TEXT =
      'See [[Elm Park|the park]].[^1] H<sub>2</sub>O\n\n<!-- note -->\n\n![The mill](/media/8ba9f0c179bec1d819657d1385e4865e)\n\n[^1]: A sign.';
    show(`${TEXT}\n`);
    const { dom } = view.serializeForClipboard(
      view.state.doc.slice(0, view.state.doc.content.size),
    );
    show('');
    view.pasteHTML(dom.innerHTML);
    expect(markdown()).toBe(TEXT);
  });

  it('says on a copy which site it’s from', () => {
    show('# Big\n\nSee [that](/elm-park).\n');
    const { dom } = view.serializeForClipboard(
      view.state.doc.slice(0, view.state.doc.content.size),
    );
    expect(dom.querySelectorAll(`[data-gazetteer-copy="${window.location.origin}"]`)).toHaveLength(
      1,
    );
    show('');
    view.pasteHTML(dom.innerHTML);
    expect(markdown()).toBe('# Big\n\nSee [that](/elm-park).');
    show('');
    view.pasteHTML(dom.innerHTML.replace(window.location.origin, 'https://other.example'));
    expect(markdown()).toBe('## Big\n\nSee that.');
  });

  it('makes words of a link to a page in a link to a website', () => {
    show('See [[Elm Park|the park]] now\n');
    const link = view.state.schema.marks.link!.create({ href: 'https://x.example' });
    view.dispatch(view.state.tr.addMark(1, 10, link));
    expect(markdown()).toBe('[See the park now](https://x.example)');
  });

  it('says which references didn’t come along', async () => {
    show('One.[^1]\n\n[^1]: A sign.\n');
    const { dom } = view.serializeForClipboard(view.state.doc.slice(1, 6));
    expect(dom.innerHTML).toContain('data-words="A sign."');
    show('Other.\n');
    cursorAfter('Other.');
    view.pasteHTML(dom.innerHTML);
    expect(nodesNamed('reference_mark')).toHaveLength(0);
    await new Promise((resolve) => setTimeout(resolve, 5));
    expect(said.join()).toContain('references from another page');
  });

  const event = (data: Record<string, string>, files: unknown[] = []) =>
    ({
      preventDefault: () => undefined,
      clipboardData: { getData: (kind: string) => data[kind] ?? '', files },
      dataTransfer: { files },
    }) as unknown as ClipboardEvent & DragEvent;
  const paste = (one: ClipboardEvent) =>
    Boolean(
      view.someProp('handlePaste', (handle) =>
        handle(view, one, view.state.doc.slice(0, 0), false),
      ),
    );

  it('sends people with a picture to the form for photos', () => {
    show('');
    expect(paste(event({}, [{}]))).toBe(true);
    expect(paste(event({ 'text/html': '<img src="https://x.example/a.png">' }))).toBe(true);
    expect(
      view.someProp('handleDrop', (handle) =>
        handle(view, event({}, [{}]), view.state.doc.slice(0, 0), false),
      ),
    ).toBe(true);
    expect(said).toHaveLength(3);
    expect(paste(event({ 'text/html': '<p>words</p>' }))).toBe(false);
    expect(
      paste(event({ 'text/html': '<img src="/media/8ba9f0c179bec1d819657d1385e4865e" alt="x">' })),
    ).toBe(false);
  });

  it('says that pictures among words are gone, but not a picture that nobody sees', async () => {
    show('');
    view.pasteHTML('<p>Words <img src="https://x.example/a.gif" width="1" height="1"></p>');
    await new Promise((resolve) => setTimeout(resolve, 5));
    expect(said).toEqual([]);
    view.pasteHTML('<p>Words <img src="https://x.example/a.png"></p>');
    await new Promise((resolve) => setTimeout(resolve, 5));
    expect(said).toHaveLength(1);
    expect(said[0]).toMatch(/^Pictures can’t be pasted/);
  });

  it('fits the references of a code editor into the page too', () => {
    show('One.[^1]\n\n[^1]: A sign.\n');
    cursorAfter('One.');
    paste(event({ 'text/plain': 'Two.[^1]\n\n[^1]: The Courier.', 'vscode-editor-data': '{}' }));
    expect(markdown()).toContain('Two.[^2]');
    expect(markdown()).toContain('[^2]: The Courier.');
    expect(markdown()).toContain('[^1]: A sign.');
  });

  it('reads the text of a code editor and not its colors', () => {
    show('');
    expect(
      paste(
        event({
          'text/html': '<div style="color:red">- a</div>',
          'text/plain': '- a',
          'vscode-editor-data': '{}',
        }),
      ),
    ).toBe(true);
    expect(markdown()).toBe('- a');
  });
});

it('a selected piece goes as one', () => {
  show('See [[Oak]] now.\n');
  const at = 5;
  view.dispatch(view.state.tr.setSelection(NodeSelection.create(view.state.doc, at)));
  view.dispatch(view.state.tr.deleteSelection());
  expect(markdown()).toBe('See  now.');
});
