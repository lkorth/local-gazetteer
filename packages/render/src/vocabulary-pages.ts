import type {
  EntryData,
  EntryForm,
  EntryKind,
  PageLink,
  PageSummary,
  RetiredEntry,
  PlaceSymbol,
  UnapprovedTag,
  Vocabulary,
} from '@local-gazetteer/core';
import {
  PLACE_SYMBOLS,
  SCHEMA_PLACE_TYPES,
  descriptionSlug,
  entriesOfKind,
  findGroup,
  kindName as kindInWords,
  missingDefaults,
  placeTypesOfGroup,
  pluralName,
  prefixOf,
  routesFor,
  schemaTypeLabel,
  withArticle,
} from '@local-gazetteer/core';
import type { AppContext, Problem } from './app-layout.js';
import { appLayout, csrfField, errorList, fieldState, option, tieProblems } from './app-layout.js';
import type { RenderContext } from './context.js';
import type { RawHtml } from './html.js';
import { html } from './html.js';
import { placeSymbol } from './icons.js';
import { TAGS_PATH, VOCABULARY_PATH, vocabularyTitle } from './moderation-menu.js';
import { editPath, placesPerGroup } from './pages.js';

/**
 * The admin pages for the vocabulary (decision 0010): areas, groups, place types and
 * event categories for admins, and tags for moderators.
 */

/** The overview that lists entries of a kind. */
function listOf(ctx: RenderContext, kind: EntryKind): { path: string; title: string } {
  return kind === 'tag'
    ? { path: TAGS_PATH, title: 'Tags' }
    : { path: VOCABULARY_PATH, title: vocabularyTitle(ctx) };
}

function kindName(ctx: RenderContext, kind: EntryKind): string {
  return kind === 'area' ? ctx.config.labels.area.toLowerCase() : kindInWords(kind);
}

/** The admin page of one entry. */
export function entryAdminPath(entry: { kind: EntryKind; slug: string }): string {
  return `${VOCABULARY_PATH}/${storageSlug(entry)}`;
}

function storageSlug(entry: { kind: EntryKind; slug: string }): string {
  return descriptionSlug(prefixOf(entry.kind), entry.slug);
}

export interface VocabularyView {
  vocabulary: Vocabulary;
  /** Pages that name each entry in their source, by storage slug. */
  uses: ReadonlyMap<string, number>;
  /** Pages that still wait for a render after a change. */
  waiting: number;
}

export interface VocabularyOverview extends VocabularyView {
  pages: readonly PageSummary[];
}

/** Every entry, with buttons for the order and links to change it. */
export function renderVocabulary(ctx: AppContext, view: VocabularyOverview): string {
  const { vocabulary } = view;
  const { labels } = ctx.config;
  const missing = missingDefaults(vocabulary);
  const defaults = missing.groups.length + missing.placeTypes.length;
  const areas = entriesOfKind(vocabulary, 'area');
  const groups = entriesOfKind(vocabulary, 'group');
  const types = entriesOfKind(vocabulary, 'place-type');
  const events = entriesOfKind(vocabulary, 'event-category');
  const groupPlaces = placesPerGroup(vocabulary, view.pages);
  const title = vocabularyTitle(ctx);
  const body = html`<h1>${title}</h1>
<p>These words classify pages, and each one has a listing. The lists on the site use this order.</p>
${view.waiting ? waitingNotice(ctx, view.waiting, VOCABULARY_PATH) : ''}<p class="editor-links"><a href="${VOCABULARY_PATH}/new/area">Add ${withArticle(kindName(ctx, 'area'))}</a> <a href="${VOCABULARY_PATH}/new/group">Add a group</a> <a href="${VOCABULARY_PATH}/new/place-type">Add a place type</a> <a href="${VOCABULARY_PATH}/new/event-category">Add an event category</a>${defaults ? html` <a href="${VOCABULARY_PATH}/defaults">Add from the standard list (${defaults})</a>` : ''}</p>
<form method="post" action="${VOCABULARY_PATH}/move">
${csrfField(ctx)}
<section>
<h2>${labels.areas}</h2>
${areas.length ? entryList(areas, view) : html`<p class="empty">No ${labels.areas.toLowerCase()} yet.</p>`}
</section>
<section>
<h2>Place types</h2>
${
  groups.length
    ? html`<ol class="entry-list">${groups.map((group, i) => {
        const inside = types.filter((t) => t.group === group.slug);
        const places = groupPlaces.get(group.slug) ?? 0;
        return html`${entryRow(group, i, groups.length, places === 1 ? '1 place' : `${places.toLocaleString('en-US')} places`)}
${inside.length ? entryList(inside, view) : html`<p class="empty">No place types in this group.</p>`}
</li>`;
      })}</ol>`
    : html`<p class="empty">No groups yet. Add a group first, then its place types.</p>`
}
</section>
<section>
<h2>Event categories</h2>
${events.length ? entryList(events, view) : html`<p class="empty">No event categories yet.</p>`}
</section>
</form>
${retiredList(ctx, view, 'Not in use', (e) => e.kind !== 'tag')}`;
  return appLayout(ctx, {
    title,
    path: VOCABULARY_PATH,
    body,
    showAreas: vocabulary.areas.length > 0,
  });
}

function waitingNotice(ctx: AppContext, waiting: number, list: string): RawHtml {
  return html`<form class="notice notice--warning" method="post" action="${VOCABULARY_PATH}/render">
${csrfField(ctx)}
<input type="hidden" name="list" value="${list}">
<p role="status">Every change is saved. ${waiting === 1 ? 'One page still shows' : `${waiting.toLocaleString('en-US')} pages still show`} the old version. The site updates ${waiting === 1 ? 'it' : 'them'} automatically, usually within an hour. You can also start now.</p>
<div class="form-actions"><button class="button-primary" type="submit">Update pages now</button></div>
</form>
`;
}

function entryList(entries: readonly EntryData[], view: VocabularyView): RawHtml {
  return html`<ol class="entry-list">${entries.map((e, i) => html`${entryRow(e, i, entries.length, pageCount(view.uses.get(storageSlug(e)) ?? 0))}</li>`)}</ol>`;
}

/** An open list item: a group's row also holds the list of its place types. */
function entryRow(entry: EntryData, index: number, count: number, used: string): RawHtml {
  const id = storageSlug(entry);
  const button = (direction: 'up' | 'down', isEnd: boolean) =>
    html`<button type="submit" name="move" value="${direction} ${id}"${isEnd ? html` disabled` : ''}>Move ${direction}<span class="visually-hidden"> ${entry.name}</span></button>`;
  return html`<li id="${id}"><div class="entry-row"><a href="${entryAdminPath(entry)}">${entry.name}</a> <span class="count">${used}</span><span class="entry-order">${button('up', index === 0)}${button('down', index === count - 1)}</span></div>`;
}

function retiredList(
  ctx: AppContext,
  view: VocabularyView,
  heading: string,
  includes: (entry: RetiredEntry) => boolean,
): RawHtml | '' {
  const { vocabulary } = view;
  const retired = (vocabulary.retired ?? []).filter(includes);
  if (!retired.length) return '';
  return html`<section>
<h2>${heading}</h2>
<ul class="entry-list">${retired.map((e) => {
    const replacement = replacementOf(vocabulary, e);
    const uses = view.uses.get(storageSlug(e)) ?? 0;
    return html`<li id="${storageSlug(e)}"><div class="entry-row"><a href="${entryAdminPath(e)}">${e.name}</a> <span class="entry-facts">${kindName(ctx, e.kind)}${replacement ? html`, replaced by ${replacement.name}` : ''}${uses ? html`, ${pageCount(uses)}` : ''}</span></div></li>`;
  })}</ul>
</section>`;
}

function replacementOf(vocabulary: Vocabulary, entry: RetiredEntry): EntryData | undefined {
  return entriesOfKind(vocabulary, entry.kind).find((e) => e.slug === entry.replacement);
}

function pageCount(n: number): string {
  return n === 1 ? '1 page' : `${n.toLocaleString('en-US')} pages`;
}

/** The part of a proposed tag's page that picks another tag instead. */
const OTHER_TAG_ID = 'use-another-tag';

export interface TagsView extends VocabularyView {
  /** A few of the pages that name each proposed tag, by storage slug. */
  examples: ReadonlyMap<string, readonly PageLink[]>;
  errors: readonly string[];
}

/** Every tag, with the proposed ones first, so that a moderator can decide quickly. */
export function renderTags(ctx: AppContext, view: TagsView): string {
  const { vocabulary } = view;
  const tags = entriesOfKind(vocabulary, 'tag');
  const unapproved = vocabulary.unapprovedTags ?? [];
  const proposed = unapproved.filter((t) => t.status === 'proposed');
  const rejected = unapproved.filter((t) => t.status === 'rejected');
  const row = (tag: { slug: string; name: string }, extra: RawHtml | '' = '') => {
    const id = descriptionSlug('tags', tag.slug);
    return html`<li id="${id}"><div class="entry-row"><a href="${VOCABULARY_PATH}/${id}">${tag.name}</a> <span class="count">${pageCount(view.uses.get(id) ?? 0)}</span>${extra}</div>`;
  };
  const decide = (tag: UnapprovedTag) =>
    html`<span class="entry-order"><button type="submit" name="decide" value="approve ${tag.slug}" aria-label="Approve ${tag.name}">Approve</button><button type="submit" name="decide" value="reject ${tag.slug}" aria-label="Reject ${tag.name}">Reject</button><a class="button" href="${VOCABULARY_PATH}/${descriptionSlug('tags', tag.slug)}#${OTHER_TAG_ID}">Use another tag<span class="visually-hidden"> instead of ${tag.name}</span></a></span>`;
  const body = html`<h1>Tags</h1>
<p>Readers see a tag only after a moderator approves it. Approve words that help people find pages, and merge words that mean the same thing.</p>
${view.waiting ? waitingNotice(ctx, view.waiting, TAGS_PATH) : ''}<p class="editor-links"><a href="${VOCABULARY_PATH}/new/tag">Add a tag</a> <a href="/tags">View the tag index</a></p>
${errorList(tieProblems(view.errors, {}), html``)}
<section>
<h2>Waiting for review</h2>
${
  proposed.length
    ? html`<p class="hint">Open a tag to change its name.</p>
<form method="post" action="${TAGS_PATH}">
${csrfField(ctx)}
<ul class="entry-list">${proposed.map((t) => html`${row(t, decide(t))}${exampleLinks(ctx, view.examples.get(descriptionSlug('tags', t.slug)))}</li>`)}</ul>
</form>`
    : html`<p class="empty">No new tags.</p>`
}
</section>
<section>
<h2>In use</h2>
${tags.length ? html`<ul class="entry-list">${tags.map((t) => html`${row(t)}</li>`)}</ul>` : html`<p class="empty">No tags yet.</p>`}
</section>
${retiredList(ctx, view, 'Aliases and tags no longer in use', (e) => e.kind === 'tag')}${
    rejected.length
      ? html`<section>
<h2>Rejected</h2>
<ul class="entry-list">${rejected.map((t) => html`${row(t)}</li>`)}</ul>
</section>`
      : ''
  }`;
  return appLayout(ctx, {
    title: 'Tags',
    path: TAGS_PATH,
    body,
    showAreas: vocabulary.areas.length > 0,
  });
}

function exampleLinks(ctx: RenderContext, pages: readonly PageLink[] = []): RawHtml | '' {
  const routes = routesFor(ctx.config);
  return pages.length
    ? html`<p class="hint">On ${pages.map((p, i) => html`${i ? ', ' : ''}<a href="${routes.pagePath(p.slug)}">${p.title}</a>`)}</p>`
    : '';
}

export interface EntryView {
  kind: EntryKind;
  /** The stored entry, or null for a new one. */
  entry: EntryData | null;
  /** Set if the entry is not in use. */
  retired?: RetiredEntry;
  /** Set for a proposed or a rejected tag. */
  unapproved?: UnapprovedTag;
  /** For a tag: a few of the pages that name it. */
  examples?: readonly PageLink[];
  /** The version the form started from. Empty for a new entry. */
  version: string;
  form: EntryForm;
  vocabulary: Vocabulary;
  /** Pages that name the entry in their source. */
  uses: number;
  errors: readonly string[];
  /** Problems with the form that retires the entry, and what it had selected. */
  retireErrors?: readonly string[];
  replacement?: string;
}

/** The fixed words of the messages from `entryFromForm`, by the id of the field. */
const ENTRY_RULES: Readonly<Record<string, RegExp>> = {
  'v-name': /^Enter a name\.$|^The name |^".*" is already in use as a name\. Choose another one\.$/,
  'v-plural': /^The plural name /,
  'v-slug': /^The (?:web address|tag) /,
  'v-group': /^That group |^Choose a group\.$/,
  'v-terms': /^A place type can have at most |^A search word /,
  'v-schema-type': /^Choose a type for search engines /,
  // The link leads to a button that can take the focus. The group around it names the problem.
  'v-symbol-choice': /^Choose a symbol /,
  'v-symbol': /^Choose a symbol /,
};

/** The form for a new entry, or the page of an entry with its fields and retirement. */
export function renderEntry(ctx: AppContext, view: EntryView): string {
  const { kind, entry, form, retired, unapproved } = view;
  const problems = tieProblems(view.errors, ENTRY_RULES);
  const list = listOf(ctx, kind);
  const name = kindName(ctx, kind);
  const title = entry ? `Change “${entry.name}”` : `Add ${withArticle(name)}`;
  const path = entry ? entryAdminPath(entry) : `${VOCABULARY_PATH}/new/${kind}`;
  const routes = routesFor(ctx.config);
  const fields = html`<form class="form" method="post" action="${path}">
${csrfField(ctx)}
<input type="hidden" name="version" value="${view.version}">
<div class="field">
<label for="v-name">Name</label>
<input id="v-name" name="name" required maxlength="100"${fieldState(problems, 'v-name')} value="${form.name}">
</div>
${kind === 'area' || kind === 'tag' ? '' : pluralField(view, problems)}
${entry ? html`<p class="hint">Its web address uses <code>${entry.slug}</code>, which never changes, even when the name does.</p>` : slugField(view, problems)}
${kind === 'place-type' ? placeTypeFields(view, problems) : ''}
${kind === 'place-type' || kind === 'group' ? symbolField(view, problems) : ''}
<div class="form-actions">
<button class="button-primary" type="submit">${unapproved ? 'Approve' : retired ? 'Save and use again' : entry ? 'Save' : 'Add'}</button>
<a href="${list.path}">Cancel</a>
</div>
</form>`;
  const body = html`<h1>${title}</h1>
${entry && !retired && !unapproved ? html`<p class="editor-links"><a href="${routes.pagePath(storageSlug(entry))}">View the listing</a> <a href="${editPath(storageSlug(entry))}">Edit the description</a></p>\n` : ''}${retired ? retiredNotice(view, retired) : ''}${unapproved ? unapprovedNotice(view, unapproved) : ''}${exampleLinks(ctx, view.examples)}${errorList(problems, fields)}
${fields}
${entry ? retireSection(ctx, view, entry) : ''}`;
  return appLayout(ctx, { title, path, body, showAreas: view.vocabulary.areas.length > 0 });
}

function retiredNotice(view: EntryView, retired: RetiredEntry): RawHtml {
  const replacement = replacementOf(view.vocabulary, retired);
  return html`<div class="notice"><p>This entry isn’t in use. ${replacement ? html`Its pages show under <a href="${entryAdminPath(replacement)}">${replacement.name}</a>, and its web address goes there.` : 'It has no replacement, so its listing is gone.'}</p></div>\n`;
}

function unapprovedNotice(view: EntryView, tag: UnapprovedTag): RawHtml {
  const pages = view.uses === 1 ? 'One page names' : `${pageCount(view.uses)} name`;
  return html`<div class="notice"><p>${tag.status === 'proposed' ? 'This tag is waiting for review.' : 'This tag was rejected.'} ${pages} it, and readers don’t see it.</p></div>\n`;
}

/** Not for areas and tags, whose listings use the name itself in the heading. */
function pluralField({ form }: EntryView, problems: readonly Problem[]): RawHtml {
  return html`<div class="field">
<label for="v-plural">Plural name</label>
<p class="hint" id="v-plural-hint">The heading of the listing. Leave it empty if the plural is the name plus “s”.</p>
<input id="v-plural" name="plural" maxlength="100"${fieldState(problems, 'v-plural', 'v-plural-hint')} value="${form.plural}">
</div>`;
}

function slugField({ form }: EntryView, problems: readonly Problem[]): RawHtml {
  return html`<div class="field">
<label for="v-slug">Web address</label>
<p class="hint" id="v-slug-hint">The last part of the listing’s web address, for example <code>east-side</code>. Leave it empty to make it from the name. It can never change later.</p>
<input id="v-slug" name="slug" maxlength="100" autocomplete="off" autocapitalize="none" spellcheck="false"${fieldState(problems, 'v-slug', 'v-slug-hint')} value="${form.slug}">
</div>`;
}

/** One choice for each symbol, with its drawing, so an admin sees what readers will see. */
function symbolField({ form }: EntryView, problems: readonly Problem[]): RawHtml {
  const first = Object.hasOwn(PLACE_SYMBOLS, form.symbol) ? form.symbol : '';
  const choice = (value: string, label: string, symbol?: PlaceSymbol) =>
    html`<label class="check"><input type="radio"${value === first ? html` id="v-symbol-choice"` : ''} name="symbol" value="${value}"${value === form.symbol ? html` checked` : ''}> ${placeSymbol(symbol)} ${label}</label>`;
  const symbols = Object.entries(PLACE_SYMBOLS) as [PlaceSymbol, string][];
  return html`<fieldset id="v-symbol" role="radiogroup"${fieldState(problems, 'v-symbol', 'v-symbol-hint')}>
<legend>Symbol</legend>
<p class="hint" id="v-symbol-hint">Shown beside the name, and beside each place in a list.</p>
<div class="symbol-choices">${choice('', 'Plain dot')}${symbols.map(([value, label]) => choice(value, label, value))}</div>
</fieldset>`;
}

function placeTypeFields(view: EntryView, problems: readonly Problem[]): RawHtml {
  const { form, vocabulary } = view;
  // A retired group is no choice, so the form then asks for another one.
  const selected = findGroup(vocabulary, form.group) ? form.group : '';
  return html`<div class="field">
<label for="v-group">Group</label>
<select id="v-group" name="group" required${fieldState(problems, 'v-group')}>${option('', 'Choose a group', selected)}${vocabulary.groups.map((g) => option(g.slug, pluralName(g), selected))}</select>
</div>
<div class="field">
<label for="v-terms">Search words</label>
<p class="hint" id="v-terms-hint">Other words people use for it, with commas between them.</p>
<textarea id="v-terms" name="terms" rows="2"${fieldState(problems, 'v-terms', 'v-terms-hint')}>
${form.terms}</textarea>
</div>
<div class="field">
<label for="v-schema-type">Type for search engines</label>
<p class="hint" id="v-schema-type-hint">Pages with this place type tell search engines what the place is. Choose the closest one that is true for all of them, or leave it at Place.</p>
<select id="v-schema-type" name="schema_type"${fieldState(problems, 'v-schema-type', 'v-schema-type-hint')}>${option('', 'Place', form.schemaType)}${SCHEMA_PLACE_TYPES.map((t) => option(t, schemaTypeLabel(t), form.schemaType))}</select>
</div>`;
}

/** The value of the form for an entry that retires with no replacement. */
export const NO_REPLACEMENT = 'none!';

function retireSection(ctx: AppContext, view: EntryView, entry: EntryData): RawHtml {
  const { vocabulary, retired, unapproved } = view;
  const heading = unapproved
    ? 'Use another tag, or reject it'
    : retired
      ? 'Change the replacement'
      : `Stop using this ${kindName(ctx, entry.kind)}`;
  const types = entry.kind === 'group' ? placeTypesOfGroup(vocabulary, entry.slug) : [];
  if (types.length)
    return html`<section>
<h2>${heading}</h2>
<p>First move or stop using the place types of this group: ${types.map((t, i) => html`${i ? ', ' : ''}<a href="${entryAdminPath({ kind: 'place-type', slug: t.slug })}">${t.name}</a>`)}.</p>
</section>`;
  const others = entriesOfKind(vocabulary, entry.kind).filter((e) => e.slug !== entry.slug);
  const selected =
    view.replacement ??
    retired?.replacement ??
    (retired || unapproved?.status === 'rejected' ? NO_REPLACEMENT : '');
  const count = view.uses === 1 ? 'One page names' : `${pageCount(view.uses)} name`;
  const problems = tieProblems(view.retireErrors ?? [], {
    'v-replacement': /^Choose an option from “Replacement”|^Choose a replacement that/,
  });
  const form = html`<form class="form" method="post" action="${entryAdminPath(entry)}/retire">
${csrfField(ctx)}
<input type="hidden" name="version" value="${view.version}">
<div class="field">
<label for="v-replacement">Replacement</label>
<select id="v-replacement" name="replacement" required${fieldState(problems, 'v-replacement')}>${option('', 'Choose one', selected)}${option(NO_REPLACEMENT, unapproved ? 'None, reject the tag' : 'No replacement', selected)}${others.map((e) => option(e.slug, e.name, selected))}</select>
</div>
<div class="form-actions"><button type="submit">${unapproved ? 'Save the decision' : retired ? 'Save the replacement' : `Stop using ${entry.name}`}</button></div>
</form>`;
  return html`<section${unapproved ? html` id="${OTHER_TAG_ID}"` : ''}>
<h2>${heading}</h2>
<p>${
    unapproved
      ? 'The text of a page never changes. With a replacement, readers see that tag on these pages. Without one, they see no tag, and nobody has to decide again when an author types it. You can still approve the tag later.'
      : html`${entry.kind === 'group' ? '' : `${count} it. `}The text of a page never changes. With a replacement, those pages show under the replacement, and old links lead there. Without one, the listing is gone. You can use the entry again later.`
  }</p>
${errorList(problems, form)}
${form}
</section>`;
}

export interface DefaultsView {
  vocabulary: Vocabulary;
  chosen: ReadonlySet<string>;
  errors: readonly string[];
}

/** The engine's default groups and place types that this site does not have. */
export function renderDefaults(ctx: AppContext, view: DefaultsView): string {
  const { vocabulary } = view;
  const missing = missingDefaults(vocabulary);
  const box = (e: { slug: string; name: string }, label: string) =>
    html`<label class="check"><input type="checkbox" name="slug" value="${e.slug}"${view.chosen.has(e.slug) ? html` checked` : ''}> ${label}</label>`;
  const slugs = [
    ...new Set([...missing.groups.map((g) => g.slug), ...missing.placeTypes.map((t) => t.group)]),
  ];
  const sections = slugs.map((slug) => {
    const added = missing.groups.find((g) => g.slug === slug);
    const group = added ?? findGroup(vocabulary, slug);
    const types = missing.placeTypes.filter((t) => t.group === slug);
    return html`<fieldset>
<legend>${group ? pluralName(group) : slug}</legend>
${added ? box(added, 'Add this group') : ''}${types.map((t) => box(t, t.name))}
</fieldset>`;
  });
  const title = 'Add from the standard list';
  const path = `${VOCABULARY_PATH}/defaults`;
  const body = html`<h1>${title}</h1>
${
  sections.length
    ? html`<p>These groups and place types come with the software, and this site doesn’t have them. You can change their names after you add them.</p>
${errorList(tieProblems(view.errors, {}), html``)}
<form class="form" method="post" action="${path}">
${csrfField(ctx)}
${sections}
<div class="form-actions">
<button class="button-primary" type="submit">Add</button>
<a href="${VOCABULARY_PATH}">Cancel</a>
</div>
</form>`
    : html`<p class="empty">This site has every group and place type from the standard list.</p>`
}`;
  return appLayout(ctx, { title, path, body, showAreas: vocabulary.areas.length > 0 });
}
