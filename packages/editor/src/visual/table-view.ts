/** A table in a box that scrolls sideways by itself, so that a wide one doesn't move the page. */
import { Plugin } from '@milkdown/prose/state';
import { $prose } from '@milkdown/utils';

export const tableView = $prose(
  () =>
    new Plugin({
      props: {
        nodeViews: {
          table: () => {
            const dom = Object.assign(document.createElement('div'), { className: 'visual-table' });
            const table = dom.appendChild(document.createElement('table'));
            return { dom, contentDOM: table.appendChild(document.createElement('tbody')) };
          },
        },
      },
    }),
);
