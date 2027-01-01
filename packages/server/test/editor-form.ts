export const unescape = (html = '') =>
  html
    .replace(/&#39;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&');

/** What a browser without scripts sends from the editor. */
export function formIn(html: string): Record<string, string> {
  const value = (name: string) =>
    unescape(new RegExp(`name="${name}"[^>]* value="([^"]*)"`).exec(html)?.[1]);
  const choices = Object.fromEntries(
    [
      ...html.matchAll(
        /<input type="(radio|hidden)" name="(choice_[^"]*)" value="([^"]*)"( checked)?/g,
      ),
    ]
      .filter(([, type, , , checked]) => type === 'hidden' || checked)
      .map(([, , name = '', value = '']) => [name, value]),
  );
  return {
    base_revision_id: value('base_revision_id'),
    waiting_revision_id: value('waiting_revision_id'),
    title: value('title'),
    type: /<select id="f-type".*?value="([^"]*)" selected/s.exec(html)?.[1] ?? '',
    main_photo: /name="main_photo" value="([^"]*)" checked/.exec(html)?.[1] ?? '',
    tags: value('tags'),
    summary: unescape(/<textarea id="f-summary"[^>]*>\n([^<]*)</.exec(html)?.[1]),
    edit_summary: value('edit_summary'),
    ...choices,
    body: unescape(/<textarea id="f-body"[^>]*>\n([^<]*)</.exec(html)?.[1]),
  };
}

/** The ids of the parts that the author has to decide about, in the order of the page. */
export const conflictsIn = (html: string): string[] => [
  ...new Set([...html.matchAll(/type="radio" name="choice_([^"]*)"/g)].map(([, id = '']) => id)),
];
