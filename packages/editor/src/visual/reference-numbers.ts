/** Shows the number of each mark, as readers see it. */
import { $prose } from '@milkdown/utils';
import type { Node } from '@milkdown/prose/model';
import { Plugin } from '@milkdown/prose/state';
import type { EditorView } from '@milkdown/prose/view';
import { sameLabel } from '../shared.js';

/** The labels that have a reference. */
export function definedLabels(doc: Node): Set<string> {
  const labels = new Set<string>();
  doc.descendants((node) => {
    if (node.type.name === 'reference_text') labels.add(sameLabel(node.attrs.label as string));
    return !node.isTextblock;
  });
  return labels;
}

export const referenceNumbers = $prose(
  () =>
    new Plugin({
      props: {
        nodeViews: {
          reference_mark: ({ attrs }) => {
            const dom = document.createElement('sup');
            dom.className = 'visual-reference';
            dom.dataset.reference = attrs.label as string;
            dom.setAttribute('role', 'link');
            return { dom, ignoreMutation: () => true };
          },
        },
      },
      view: (view) => {
        const number = ({ dom, state }: EditorView) => {
          const defined = definedLabels(state.doc);
          const numbers = new Map<string, number>();
          for (const mark of dom.querySelectorAll<HTMLElement>('sup[data-reference]')) {
            const label = sameLabel(mark.dataset.reference ?? '');
            const isKnown = defined.has(label);
            if (isKnown && !numbers.has(label)) numbers.set(label, numbers.size + 1);
            const words = isKnown ? `[${numbers.get(label)}]` : '[?]';
            if (mark.textContent === words) continue;
            mark.textContent = words;
            mark.setAttribute(
              'aria-label',
              isKnown ? `Reference ${numbers.get(label)}` : 'A reference without a source',
            );
          }
        };
        number(view);
        return {
          update: (now, before) => {
            if (now.state.doc !== before.doc) number(now);
          },
        };
      },
    }),
);
