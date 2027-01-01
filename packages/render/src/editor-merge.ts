import type {
  DiffHunk,
  FieldConflict,
  GazetteerConfig,
  MergeChoice,
  PageFormFields,
  RenamedReference,
  TextConflict,
  Vocabulary,
} from '@local-gazetteer/core';
import type { KINDS_WITH } from '@local-gazetteer/core';
import { fieldsWithoutKind, isPageType, photoIdInPath } from '@local-gazetteer/core';
import type { AppContext } from './app-layout.js';
import { TAKES_FOCUS } from './app-layout.js';
import { renderDiff } from './diff.js';
import { editorLabels } from './editor-problems.js';
import type { HtmlValue, RawHtml } from './html.js';
import { html } from './html.js';
import { icon } from './icons.js';
import { PAGE_TYPE_LABELS } from './page-types.js';

/** What the editor says when someone else changed the page in the meantime (decision 0035). */

/** The names of the radio buttons start with this, and the id of the conflict follows. */
export const CHOICE_PREFIX = 'choice_';

export type MergeChoices = Readonly<Record<string, MergeChoice>>;

export interface EditorMerge {
  /** The people who changed the page, without the visitor. Empty if it was only the visitor. */
  people: readonly string[];
  /** Whether they did while the form was open, or after the visitor sent the edit that waits. */
  since: 'opened' | 'sent';
  /** What they changed. */
  hunks: readonly DiffHunk[];
  /**
   * What the visitor has to decide, with both versions. The form then still has the text of the
   * visitor alone. Empty if the form has the changes of everyone.
   */
  conflicts: readonly (FieldConflict | TextConflict)[];
  /** True if the form just opened. Otherwise this answers a form that the visitor sent. */
  isOpening?: boolean;
  /** True if the visitor sent choices, and at least one is missing. */
  isIncomplete?: boolean;
  /** True if the form has what the visitor chose. */
  isChosen?: boolean;
  /** True if the page has all changes of the visitor already. */
  isPublished?: boolean;
  renamed?: readonly RenamedReference[];
  /** References without a source, because the visitor chose a version without it. */
  lost?: readonly string[];
  /** References that can show another source than their author meant, because of a choice. */
  unclear?: readonly string[];
}

/** "Dot", "Dot and Kim", "Dot, Kim and others", or "You". */
function namesOf(people: readonly string[]): string {
  const [first = 'You', second, ...others] = people;
  if (second === undefined) return first;
  return others.length ? `${first}, ${second} and others` : `${first} and ${second}`;
}

const titleOf = ({ people, since }: EditorMerge) =>
  `${namesOf(people)} changed this page ${since === 'sent' ? 'after you sent your edit' : 'while you were editing'}`;

const changesHeading = ({ people }: EditorMerge) =>
  people.length === 1 ? `What ${people[0]} changed` : 'What changed on the page';

/** Above a form that has the changes of everyone. */
export function mergedNotice(
  { config }: AppContext,
  merge: EditorMerge,
  fields: PageFormFields,
  takesFocus: boolean,
): RawHtml {
  const { people, since, isChosen, isPublished, renamed = [], lost = [], unclear = [] } = merge;
  const again = since === 'sent' ? 'publish it again' : 'publish it';
  const text = isPublished
    ? 'The page already has everything you wrote, so there’s nothing left to publish.'
    : isChosen
      ? `The text below has what you chose, together with the other changes. Nothing is published yet. Check the text, then ${again}.`
      : people.length
        ? `Your changes and theirs are both in the text below. Nothing is published yet. Check the text, then ${again}.`
        : `The changes from both of your edits are in the text below. Check the text, then ${again}.`;
  const dropped = lostFields(config, fields);
  // Only the answer to a form is an alert.
  const state = merge.isOpening ? '' : takesFocus ? TAKES_FOCUS : html` role="alert"`;
  return html`<section class="notice${isPublished ? '' : ' notice--warning'}"${state}>
${isPublished ? '' : icon('problem')}<h2>${titleOf(merge)}</h2>
<p>${text}</p>
${renamed.length ? html`<p>${renamedText(renamed)}</p>\n` : ''}${
    lost.length
      ? html`<p>The text no longer says where ${references(lost)} ${lost.length === 1 ? 'comes' : 'come'} from. Add the source at the end of the text, or take ${references(lost)} out.</p>\n`
      : ''
  }${
    unclear.length
      ? html`<p>Check ${references(unclear)}. Your choices put together parts that name different sources for ${unclear.length === 1 ? 'it' : 'them'}, and readers see only one. If that’s the wrong one, give one of the sources another number.</p>\n`
      : ''
  }${dropped.length ? html`<p>“${typeLabel(fields.type)}” pages don’t have these fields, so publishing leaves them out: ${dropped.join(', ')}.</p>\n` : ''}<h3>${changesHeading(merge)}</h3>
${renderDiff(merge.hunks)}
</section>`;
}

const references = (labels: readonly string[]): HtmlValue =>
  html`${labels.map((label, i) => html`${i ? (i === labels.length - 1 ? ' and ' : ', ') : ''}<code>[^${label}]</code>`)}`;

function renamedText(renamed: readonly RenamedReference[]): RawHtml {
  const [first] = renamed;
  if (renamed.length === 1 && first)
    return html`The other changes also have a new reference called <code>[^${first.from}]</code>, so yours is <code>[^${first.to}]</code> now.`;
  return html`The other changes have new references with the same names as yours, so yours have new ones: ${renamed.map(({ from, to }, i) => html`${i ? ', ' : ''}<code>[^${from}]</code> is <code>[^${to}]</code> now`)}.`;
}

const typeLabel = (type: string) => (isPageType(type) ? PAGE_TYPE_LABELS[type] : type);

/** The labels of the fields that publishing drops, because the chosen kind of page has none. */
function lostFields(config: GazetteerConfig, fields: PageFormFields): string[] {
  const labels = editorLabels(config);
  const names: Record<keyof typeof KINDS_WITH, string> = {
    place_type: labels.placeType,
    other_place_types: labels.otherPlaceTypes,
    former: `“${labels.former}”`,
    address: labels.street,
    event_categories: labels.eventCategories,
  };
  return fieldsWithoutKind(fields.type, fields).map((key) => names[key]);
}

/**
 * The choices, as a part of the form. The fields below still have the text of the visitor alone, so
 * every answer of the server to this form can give it back.
 */
export function choiceFields(
  ctx: AppContext,
  merge: EditorMerge,
  choices: MergeChoices,
  view: { vocabulary: Vocabulary; photos?: readonly { id: string; words: RawHtml }[] },
  takesFocus: boolean,
): RawHtml {
  const { conflicts, people, isIncomplete } = merge;
  const isOne = conflicts.length === 1;
  const name = people.length === 1 ? people[0] : undefined;
  const words = {
    theirs: name
      ? `Use ${name}’s version`
      : people.length
        ? 'Use their version'
        : 'Use the version on the page',
    mine: people.length ? 'Use my version' : 'Use the version in this form',
    both: 'Keep both, one after the other',
  };
  const text = `${!people.length ? 'Both of your edits changed' : name ? 'You both changed' : 'You and the others changed'} the same ${isOne ? 'part' : 'parts'} of the page. Choose what to keep${isOne ? '' : ' in each one'}. You can still change the text after that. Nothing is published yet, and the form below still has your own text.`;
  const state = merge.isOpening ? '' : takesFocus ? TAKES_FOCUS : html` role="alert"`;
  return html`<section class="merge" aria-labelledby="merge-heading">
<div class="notice notice--warning"${state}>
${icon('problem')}<h2 id="merge-heading">${titleOf(merge)}</h2>
${isIncomplete ? html`<p>${isOne ? 'Choose a version first.' : 'Choose a version for every part. At least one is missing.'}</p>\n` : ''}<p>${text}</p>
</div>
${conflicts.map((conflict, i) => {
  const id = `merge-${i + 1}`;
  const isField = 'field' in conflict;
  const hint =
    !isField && conflict.isReference
      ? 'One of you changed this reference, and the other one used it in new text.'
      : isField && conflict.field === 'type'
        ? 'Each kind of page has its own fields, so this can take some of them away.'
        : '';
  const body = (side: 'theirs' | 'mine' | 'before'): RawHtml =>
    isField
      ? side === 'before'
        ? html``
        : html`<p>${fieldValue(ctx, conflict, conflict[side], view)}</p>`
      : lines(conflict[side]);
  const version = (choice: MergeChoice, content: RawHtml | '') =>
    html`<div class="merge-version">
<label class="check"><input type="radio" name="${CHOICE_PREFIX}${conflict.id}" value="${choice}"${choices[conflict.id] === choice ? html` checked` : ''}${content ? html` aria-describedby="${id}-${choice}"` : ''}> <span>${words[choice]}</span></label>
${content ? html`<div id="${id}-${choice}">${content}</div>\n` : ''}</div>
`;
  return html`<fieldset>
<legend>${isOne ? '' : `${i + 1} of ${conflicts.length}: `}${legendOf(ctx, conflict)}</legend>
${hint ? html`<p class="hint">${hint}</p>\n` : ''}${version('theirs', body('theirs'))}${version('mine', body('mine'))}${!isField && conflict.both ? version('both', '') : ''}${
    !isField && conflict.before.some((line) => line.trim())
      ? html`<details>
<summary>How it was before</summary>
${body('before')}
</details>
`
      : ''
  }</fieldset>
`;
})}<div class="form-actions"><button class="button-primary" type="submit" name="action" value="combine">${isOne ? 'Use my choice' : 'Use my choices'}</button></div>
<details>
<summary>${changesHeading(merge)}</summary>
${renderDiff(merge.hunks)}
</details>
</section>
`;
}

/** The choices that the form can't show at the moment, so that the next answer still has them. */
export const hiddenChoices = (choices: MergeChoices): RawHtml =>
  html`${Object.entries(choices).map(([id, choice]) => html`<input type="hidden" name="${CHOICE_PREFIX}${id}" value="${choice}">\n`)}`;

function legendOf({ config }: AppContext, conflict: FieldConflict | TextConflict): string {
  if (!('field' in conflict))
    return conflict.section ? `Text below “${conflict.section}”` : 'Text at the top of the page';
  const labels = editorLabels(config);
  const { field, theirs, mine } = conflict;
  if (field === 'address') return labels.street;
  if (field === 'location') return `${labels.lat} and ${labels.lng.toLowerCase()}`;
  if (field === 'former')
    return [theirs, mine].some(({ type }) => type === 'event-series')
      ? labels.ended
      : labels.former;
  return labels[field];
}

const lines = (text: readonly string[]): RawHtml =>
  text.some((line) => line.trim())
    ? html`<div class="diff"><ol class="diff-hunk">${text.map((line) => html`<li class="diff-same">${line || ' '}</li>`)}</ol></div>`
    : html`<p class="empty">No text</p>`;

/** The value of a field in the words of the form. */
function fieldValue(
  { config }: AppContext,
  { field }: FieldConflict,
  form: PageFormFields,
  { vocabulary, photos = [] }: Parameters<typeof choiceFields>[3],
): HtmlValue {
  const nameIn = (list: readonly { slug: string; name: string }[], slug: string) =>
    list.find((entry) => entry.slug === slug)?.name ??
    vocabulary.retired?.find((entry) => entry.slug === slug)?.name ??
    slug;
  const labels = editorLabels(config);
  const value = (): HtmlValue => {
    switch (field) {
      case 'type':
        return typeLabel(form.type);
      case 'placeType':
        return nameIn(vocabulary.placeTypes, form.placeType);
      case 'area':
        return nameIn(vocabulary.areas, form.area);
      case 'former':
        return form.former ? 'Checked' : 'Not checked';
      case 'address':
        return [form.addressStreet, form.addressLocality, form.addressPostalCode]
          .filter(Boolean)
          .join(', ');
      case 'location':
        return form.lat || form.lng
          ? `${labels.lat} ${form.lat}, ${labels.lng.toLowerCase()} ${form.lng}`
          : '';
      case 'mainPhoto': {
        const path = form.pastedMainPhoto || form.mainPhoto;
        const id = photoIdInPath(path);
        return photos.find((photo) => photo.id === id)?.words ?? path;
      }
      default:
        return form[field];
    }
  };
  return value() || html`<span class="empty">Nothing</span>`;
}
