/**
 * What the editor's script takes from core, apart from the rest, so that its download stays
 * small.
 */
export {
  addReference,
  changeReference,
  listReferences,
  referenceFields,
  referencePlainText,
  referenceText,
  removeReference,
  useReference,
  webAddress,
} from './references.js';
export type { Placed, Range, Reference, ReferenceFields } from './references.js';
export { photoIdOfImage } from './photo-text.js';
export * from './text-edits.js';
export * from './text-hints.js';
