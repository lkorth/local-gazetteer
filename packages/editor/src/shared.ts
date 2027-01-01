/** Small things that the editor script and the visual editor both need, each in its own file. */

/** The same for every way to write a label, as the parser compares them. */
export const sameLabel = (label: string) => label.toUpperCase().toLowerCase();

/** The `inputType` of a change that the visual editor makes by itself, after the author's. */
export const TIDYING = 'visualTidying';
