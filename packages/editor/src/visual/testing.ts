/** The visual editor without a page, for tests: a text, what the editor makes of it, and back. */
import { editorStateCtx } from '@milkdown/core';
import type { Node } from '@milkdown/prose/model';
import { EditorState } from '@milkdown/prose/state';
import type { Transaction } from '@milkdown/prose/state';
import type { Settled } from './setup.js';
import {
  blockWriter,
  makeEditor,
  parseDocument,
  readMarkdown,
  settle,
  settleNear,
} from './setup.js';
import { SourceText } from './source-text.js';

/** One editor reads many texts, because making one takes long. */
export async function visualText() {
  const editor = await makeEditor().enableView(false).create();
  const { ctx } = editor;
  const empty = ctx.get(editorStateCtx);
  const write = blockWriter(ctx);
  return {
    ctx,
    schema: empty.schema,
    writeBlocks: write,
    parse: (markdown: string): Node => parseDocument(ctx, markdown),
    /** Null if the visual editor leaves this text to the text box. */
    open(markdown: string) {
      const loaded = readMarkdown(ctx, write, markdown);
      if (!loaded) return null;
      const text = new SourceText(write);
      text.load(loaded);
      let state = EditorState.create({ doc: loaded.doc, plugins: [...empty.plugins] });
      return {
        text,
        get doc() {
          return state.doc;
        },
        get markdown() {
          return text.write(state.doc).markdown;
        },
        /** What the editor has before the text goes away. */
        settle() {
          return settle(ctx, text, state.doc);
        },
        /** The same after a pause in typing, since `last`. */
        settleNear(last: Settled) {
          return settleNear(ctx, text, state.doc, last);
        },
        change(edit: (tr: Transaction) => Transaction) {
          state = state.apply(edit(state.tr));
        },
      };
    },
  };
}
