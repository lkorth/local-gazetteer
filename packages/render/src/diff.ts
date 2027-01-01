import type { DiffHunk } from '@local-gazetteer/core';
import type { RawHtml } from './html.js';
import { html } from './html.js';

/** A diff as a list of lines. Removed lines use `del`, added lines use `ins`. */
export function renderDiff(hunks: readonly DiffHunk[]): RawHtml {
  if (hunks.length === 0) return html`<p class="empty">No changes to the text.</p>`;
  return html`<div class="diff">${hunks.map(
    (hunk) =>
      html`<ol class="diff-hunk" aria-label="Changes near line ${hunk.newStart}">${hunk.lines.map(
        (line) =>
          line.kind === 'added'
            ? html`<li class="diff-added"><ins>${line.text || ' '}</ins></li>`
            : line.kind === 'removed'
              ? html`<li class="diff-removed"><del>${line.text || ' '}</del></li>`
              : html`<li class="diff-same">${line.text || ' '}</li>`,
      )}</ol>`,
  )}</div>`;
}
