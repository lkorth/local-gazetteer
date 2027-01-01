/** The `data-` attributes of an element. Some packages that use this code have no types for a page. */
export const dataOf = (element: unknown) =>
  (element as { dataset: Record<string, string | undefined> }).dataset;
