/** Copying and pasting in the visual text. */
import { parserCtx, schemaCtx } from '@milkdown/core';
import type { Ctx } from '@milkdown/ctx';
import { DOMSerializer, Fragment, Slice } from '@milkdown/prose/model';
import type { Node } from '@milkdown/prose/model';
import { Plugin } from '@milkdown/prose/state';
import { $prose } from '@milkdown/utils';
import { canHoldPageLink } from './behavior.js';
import { sameLabel } from '../shared.js';
import { COPIED_FROM, cleanHtml } from './paste.js';
import { ownPhoto } from './photo-view.js';
import { splitWikiLinks } from './wiki-link.js';

const PICTURES =
  'Pictures can’t be pasted. Save the picture as a file, then press “Add a photo” and upload it.';
const REFERENCES =
  'The text that you pasted had references from another page, and they didn’t come along. Add them again here.';

/** Changes every node of a fragment. Null takes one away. */
function mapNodes(content: Fragment, change: (node: Node) => Node | Node[] | null): Fragment {
  const nodes: Node[] = [];
  content.forEach((node) => {
    const inner = node.isText || node.isAtom ? node : node.copy(mapNodes(node.content, change));
    const changed = change(inner);
    if (changed) nodes.push(...[changed].flat());
  });
  return Fragment.fromArray(nodes);
}

/** What each reference of a document or a fragment says, by its label. */
function referencesIn(content: Node | Fragment): Map<string, string> {
  const found = new Map<string, string>();
  content.descendants((node) => {
    const { label, value } = node.attrs as { label: string; value: string };
    if (node.type.name === 'reference_text' && !found.has(sameLabel(label)))
      found.set(sameLabel(label), value);
  });
  return found;
}

/** The labels of all marks. */
function marksIn(content: Node | Fragment): Set<string> {
  const labels = new Set<string>();
  content.descendants((node) => {
    if (node.type.name === 'reference_mark') labels.add(sameLabel(String(node.attrs.label)));
  });
  return labels;
}

/** Adds to each mark what its reference says, so that a paste can tell if it's the same one. */
export function withWords(slice: Slice, doc: Node): Slice {
  const references = referencesIn(doc);
  const content = mapNodes(slice.content, (node) =>
    node.type.name === 'reference_mark'
      ? node.type.create(
          { ...node.attrs, words: references.get(sameLabel(node.attrs.label as string)) ?? null },
          null,
          node.marks,
        )
      : node,
  );
  return new Slice(content, slice.openStart, slice.openEnd);
}

/**
 * Fits the references of a paste into the page. A mark stays if its reference came along or is the
 * same one here. A reference gets a free label if the page uses its own for something else, and
 * a mark without one goes away, because it would name a wrong source.
 */
export function fitReferences(slice: Slice, doc: Node): { slice: Slice; lost: number } {
  const here = referencesIn(doc);
  const brought = referencesIn(slice.content);
  const marked = marksIn(doc);
  const broughtMarks = marksIn(slice.content);
  const taken = new Set([...here.keys(), ...marked, ...brought.keys()]);
  const labels = new Map<string, string>();
  for (const [label, words] of brought) {
    // A mark of the page that waits for its source must not get that of another fact.
    const isWaiting = !here.has(label) && marked.has(label) && broughtMarks.has(label);
    if (!isWaiting && (!here.has(label) || here.get(label) === words)) continue;
    let next = 1;
    while (taken.has(String(next))) next++;
    taken.add(String(next));
    labels.set(label, String(next));
  }
  let lost = 0;
  const seen = new Set<string>();
  const content = mapNodes(slice.content, (node) => {
    const { name } = node.type;
    if (name !== 'reference_mark' && name !== 'reference_text') return node;
    const label = sameLabel(node.attrs.label as string);
    const attrs = { ...node.attrs, label: labels.get(label) ?? node.attrs.label };
    if (name === 'reference_text') {
      // The page has this one already, or the paste has it twice.
      const isHere = !labels.has(label) && here.has(label);
      if (isHere || seen.has(label)) return null;
      seen.add(label);
      return node.type.create(attrs);
    }
    const { words } = node.attrs as { words: string | null };
    const isKnown = brought.has(label) || (words !== null && here.get(label) === words);
    if (!isKnown) {
      // The same source can have another label here.
      const same = words === null ? undefined : [...here].find(([, text]) => text === words)?.[0];
      // A mark that nobody has written the source for yet stays what it is.
      if (same === undefined && (words !== null || here.has(label))) {
        lost++;
        return null;
      }
      if (same !== undefined) attrs.label = same;
    }
    return node.type.create({ ...attrs, words: null }, null, node.marks);
  });
  return { slice: new Slice(content, slice.openStart, slice.openEnd), lost };
}

/** Readers see a link where the words have `[[` and `]]`, wherever the words came from. */
function withPageLinks(slice: Slice, ctx: Ctx): Slice {
  const link = ctx.get(schemaCtx).nodes.wiki_link;
  const content = mapNodes(slice.content, (node) => {
    if (!node.isText || !link || !canHoldPageLink(node)) return node;
    const parts = splitWikiLinks(node.text ?? '');
    if (parts.every((part) => typeof part === 'string')) return node;
    return parts.map((part) =>
      typeof part === 'string'
        ? node.type.schema.text(part, node.marks)
        : link.create(
            { target: part.target, label: part.label, value: part.value },
            null,
            node.marks,
          ),
    );
  });
  return new Slice(content, slice.openStart, slice.openEnd);
}

/** Plain text is Markdown, as it is in the text box. */
function readPlain(ctx: Ctx, text: string): Slice {
  const { content } = ctx.get(parserCtx)(text.replace(/\r\n?/g, '\n'));
  // Words at an end join the paragraph with the cursor. Any other block stays what it is.
  const isOpen = (node: Node | null) => (node?.type.name === 'paragraph' ? 1 : 0);
  return new Slice(content, isOpen(content.firstChild), isOpen(content.lastChild));
}

/** Writes what someone copies, and says which site it's from. */
class CopySerializer extends DOMSerializer {
  override serializeFragment(
    ...[content, options, target]: Parameters<DOMSerializer['serializeFragment']>
  ) {
    const written = super.serializeFragment(content, options, target);
    // With a target, this is the inside of a node.
    const first = target ? null : written.firstChild;
    if (first?.nodeType === 1) (first as Element).setAttribute(COPIED_FROM, window.location.origin);
    return written;
  }
}

export const clipboard = (say: (message: string) => void) =>
  $prose((ctx) => {
    const schema = ctx.get(schemaCtx);
    let hasLostPictures = false;
    /** Fits something into the page, and says what didn't come along once it's there. */
    const fit = (slice: Slice, doc: Node, isPlain: boolean): Slice => {
      const { slice: fitted, lost } = fitReferences(slice, doc);
      const messages = [...(hasLostPictures ? [PICTURES] : []), ...(lost ? [REFERENCES] : [])];
      hasLostPictures = false;
      if (messages.length) window.setTimeout(() => say(messages.join(' ')));
      // In code, two brackets are words.
      return isPlain ? fitted : withPageLinks(fitted, ctx);
    };
    return new Plugin({
      props: {
        clipboardSerializer: new CopySerializer(
          DOMSerializer.nodesFromSchema(schema),
          DOMSerializer.marksFromSchema(schema),
        ),
        transformPastedHTML: (html) => {
          hasLostPictures = false;
          return cleanHtml(html, ownPhoto, () => (hasLostPictures = true));
        },
        transformCopied: (slice, view) => withWords(slice, view.state.doc),
        transformPasted: (slice, view, isPlain) =>
          // Something that moves inside the text is still there while this runs.
          view.dragging?.move ? slice : fit(slice, view.state.doc, isPlain),
        // Shift with the keys for pasting asks for the signs as they are.
        clipboardTextParser: (text, _, isPlain) =>
          isPlain ? (null as unknown as Slice) : readPlain(ctx, text),
        handlePaste: (view, event) => {
          const data = event.clipboardData;
          if (!data) return false;
          const [html, text] = [data.getData('text/html'), data.getData('text/plain')];
          if (!html && !text && data.files.length) {
            say(PICTURES);
            return true;
          }
          // Its HTML only has the colors of the code.
          if (
            text &&
            data.getData('vscode-editor-data') &&
            !view.state.selection.$from.parent.type.spec.code
          ) {
            hasLostPictures = false;
            const slice = fit(readPlain(ctx, text), view.state.doc, false);
            view.dispatch(view.state.tr.replaceSelection(slice).scrollIntoView());
            return true;
          }
          if (!/<img\b/i.test(html)) return false;
          let isLost = false;
          const cleaned = cleanHtml(html, ownPhoto, () => (isLost = true));
          const isEmpty = !/<img\b/i.test(cleaned) && !cleaned.replace(/<[^>]*>/g, '').trim();
          if (isLost && isEmpty) say(PICTURES);
          return isLost && isEmpty;
        },
        handleDrop: (_, event) => {
          if (!event.dataTransfer?.files.length) return false;
          event.preventDefault();
          say(PICTURES);
          return true;
        },
      },
    });
  });
