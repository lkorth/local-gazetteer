import type {
  EntryData,
  EntryForm,
  EntryKind,
  RetiredEntry,
  Vocabulary,
} from '@local-gazetteer/core';
import {
  descriptionSlug,
  entriesOfKind,
  findGroup,
  missingDefaults,
  placeTypesOfGroup,
  pluralName,
  prefixOf,
  routesFor,
} from '@local-gazetteer/core';
import type { AppContext } from './app-layout.js';
import { appLayout, csrfField, errorList, option } from './app-layout.js';
import type { RenderContext } from './context.js';
import type { RawHtml } from './html.js';
import { html } from './html.js';
import { editPath } from './pages.js';

/** The admin pages for areas, groups and place types (decision 0010). */

export const VOCABULARY_PATH = '/admin/vocabulary';

/** The heading of the overview. It uses the site's own word for areas. */
export function vocabularyTitle(ctx: RenderContext): string {
  return `${ctx.config.labels.areas} and place types`;
}

function kindName(ctx: RenderContext, kind: EntryKind): string {
  if (kind === 'area') return ctx.config.labels.area.toLowerCase();
  return kind === 'group' ? 'group' : 'place type';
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

/** Every entry, with buttons for the order and links to change it. */
export function renderVocabulary(ctx: AppContext, view: VocabularyView): string {
  const { vocabulary } = view;
  const { labels } = ctx.config;
  const missing = missingDefaults(vocabulary);
  const defaults = missing.groups.length + missing.placeTypes.length;
  const areas = entriesOfKind(vocabulary, 'area');
  const groups = entriesOfKind(vocabulary, 'group');
  const types = entriesOfKind(vocabulary, 'place-type');
  const title = vocabularyTitle(ctx);
  const body = html`<h1>${title}</h1>
<p>These words classify pages, and each one has a listing. The lists on the site use this order.</p>
${view.waiting ? waitingNotice(ctx, view.waiting) : ''}<p class="editor-links"><a href="${VOCABULARY_PATH}/new/area">Add a ${kindName(ctx, 'area')}</a> <a href="${VOCABULARY_PATH}/new/group">Add a group</a> <a href="${VOCABULARY_PATH}/new/place-type">Add a place type</a>${defaults ? html` <a href="${VOCABULARY_PATH}/defaults">Add from the standard list (${defaults})</a>` : ''}</p>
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
        return html`${entryRow(group, i, groups.length, view)}
${inside.length ? entryList(inside, view) : html`<p class="empty">No place types in this group.</p>`}
</li>`;
      })}</ol>`
    : html`<p class="empty">No groups yet. Add a group first, then its place types.</p>`
}
</section>
</form>
${retiredList(ctx, view)}`;
  return appLayout(ctx, {
    title,
    path: VOCABULARY_PATH,
    body,
    showAreas: vocabulary.areas.length > 0,
  });
}

function waitingNotice(ctx: AppContext, waiting: number): RawHtml {
  return html`<form class="notice notice--warning" method="post" action="${VOCABULARY_PATH}/render" role="status">
${csrfField(ctx)}
<p>The change is saved. ${waiting === 1 ? 'One page still shows' : `${waiting.toLocaleString('en-US')} pages still show`} the old version.</p>
<div class="form-actions"><button class="button-primary" type="submit">Update the next pages</button></div>
</form>
`;
}

function entryList(entries: readonly EntryData[], view: VocabularyView): RawHtml {
  return html`<ol class="entry-list">${entries.map((e, i) => html`${entryRow(e, i, entries.length, view)}</li>`)}</ol>`;
}

/** An open list item: a group's row also holds the list of its place types. */
function entryRow(entry: EntryData, index: number, count: number, view: VocabularyView): RawHtml {
  const id = storageSlug(entry);
  const uses = view.uses.get(id) ?? 0;
  const button = (direction: 'up' | 'down', arrow: string, isEnd: boolean) =>
    html`<button type="submit" name="move" value="${direction} ${id}" aria-label="Move ${entry.name} ${direction}"${isEnd ? html` disabled` : ''}>${arrow}</button>`;
  return html`<li id="${id}"><div class="entry-row"><a href="${entryAdminPath(entry)}">${entry.name}</a>${entry.kind === 'group' ? '' : html` <span class="count">${pageCount(uses)}</span>`}<span class="entry-order">${button('up', '↑', index === 0)}${button('down', '↓', index === count - 1)}</span></div>`;
}

function retiredList(ctx: AppContext, view: VocabularyView): RawHtml | '' {
  const { vocabulary } = view;
  const retired = vocabulary.retired ?? [];
  if (!retired.length) return '';
  return html`<section>
<h2>Not in use</h2>
<ul class="entry-list">${retired.map((e) => {
    const replacement = replacementOf(vocabulary, e);
    const uses = view.uses.get(storageSlug(e)) ?? 0;
    return html`<li id="${storageSlug(e)}"><div class="entry-row"><a href="${entryAdminPath(e)}">${e.name}</a> <span class="count">${kindName(ctx, e.kind)}${replacement ? html`, replaced by ${replacement.name}` : ''}${uses ? html`, ${pageCount(uses)}` : ''}</span></div></li>`;
  })}</ul>
</section>`;
}

function replacementOf(vocabulary: Vocabulary, entry: RetiredEntry): EntryData | undefined {
  return entriesOfKind(vocabulary, entry.kind).find((e) => e.slug === entry.replacement);
}

function pageCount(n: number): string {
  return n === 1 ? '1 page' : `${n.toLocaleString('en-US')} pages`;
}

export interface EntryView {
  kind: EntryKind;
  /** The stored entry, or null for a new one. */
  entry: EntryData | null;
  /** Set if the entry is not in use. */
  retired?: RetiredEntry;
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

/** The form for a new entry, or the page of an entry with its fields and retirement. */
export function renderEntry(ctx: AppContext, view: EntryView): string {
  const { kind, entry, form, retired } = view;
  const name = kindName(ctx, kind);
  const title = entry ? `Change “${entry.name}”` : `Add a ${name}`;
  const path = entry ? entryAdminPath(entry) : `${VOCABULARY_PATH}/new/${kind}`;
  const routes = routesFor(ctx.config);
  const body = html`<p class="breadcrumb"><a href="${VOCABULARY_PATH}">${vocabularyTitle(ctx)}</a></p>
<h1>${title}</h1>
${entry && !retired ? html`<p class="editor-links"><a href="${routes.pagePath(storageSlug(entry))}">View the listing</a> <a href="${editPath(storageSlug(entry))}">Edit the description</a></p>\n` : ''}${retired ? retiredNotice(view, retired) : ''}${errorList(view.errors)}
<form class="form" method="post" action="${path}">
${csrfField(ctx)}
<input type="hidden" name="version" value="${view.version}">
<div class="field">
<label for="v-name">Name</label>
<input id="v-name" name="name" required maxlength="100" value="${form.name}">
</div>
${kind === 'area' ? '' : pluralField(form)}
${entry ? html`<p class="hint">Its address uses <code>${entry.slug}</code>, which never changes, even when the name does.</p>` : slugField(form)}
${kind === 'place-type' ? placeTypeFields(view) : ''}
<div class="form-actions">
<button class="button-primary" type="submit">${retired ? 'Save and use again' : entry ? 'Save' : 'Add'}</button>
<a href="${VOCABULARY_PATH}">Cancel</a>
</div>
</form>
${entry ? retireSection(ctx, view, entry) : ''}`;
  return appLayout(ctx, { title, path, body, showAreas: view.vocabulary.areas.length > 0 });
}

function retiredNotice(view: EntryView, retired: RetiredEntry): RawHtml {
  const replacement = replacementOf(view.vocabulary, retired);
  return html`<div class="notice"><p>This entry is not in use. ${replacement ? html`Its pages show under <a href="${entryAdminPath(replacement)}">${replacement.name}</a>, and its address leads there.` : 'It has no replacement, so its listing is gone.'}</p></div>\n`;
}

/** Not for an area, whose listing has the area's own name as its heading. */
function pluralField(form: EntryForm): RawHtml {
  return html`<div class="field">
<label for="v-plural">Plural name</label>
<input id="v-plural" name="plural" maxlength="100" aria-describedby="v-plural-hint" value="${form.plural}">
<p class="hint" id="v-plural-hint">The heading of the listing. Leave it empty if the plural is the name plus “s”.</p>
</div>`;
}

function slugField(form: EntryForm): RawHtml {
  return html`<div class="field">
<label for="v-slug">Address</label>
<input id="v-slug" name="slug" maxlength="100" autocomplete="off" autocapitalize="none" spellcheck="false" aria-describedby="v-slug-hint" value="${form.slug}">
<p class="hint" id="v-slug-hint">The last part of the listing’s address, for example <code>east-side</code>. Leave it empty to make it from the name. It can never change later.</p>
</div>`;
}

function placeTypeFields(view: EntryView): RawHtml {
  const { form, vocabulary } = view;
  // A retired group is no choice, so the form then asks for another one.
  const selected = findGroup(vocabulary, form.group) ? form.group : '';
  return html`<div class="field">
<label for="v-group">Group</label>
<select id="v-group" name="group" required>${option('', 'Choose a group', selected)}${vocabulary.groups.map((g) => option(g.slug, pluralName(g), selected))}</select>
</div>
<div class="field">
<label for="v-terms">Search words</label>
<textarea id="v-terms" name="terms" rows="2" aria-describedby="v-terms-hint">
${form.terms}</textarea>
<p class="hint" id="v-terms-hint">Other words people use for it, with commas between them.</p>
</div>`;
}

/** The value of the form for an entry that retires with no replacement. */
export const NO_REPLACEMENT = 'none!';

function retireSection(ctx: AppContext, view: EntryView, entry: EntryData): RawHtml {
  const { vocabulary, retired } = view;
  const heading = retired ? 'Change the replacement' : 'Stop using it';
  const types = entry.kind === 'group' ? placeTypesOfGroup(vocabulary, entry.slug) : [];
  if (types.length)
    return html`<section>
<h2>${heading}</h2>
<p>First move or stop using the place types of this group: ${types.map((t, i) => html`${i ? ', ' : ''}<a href="${entryAdminPath({ kind: 'place-type', slug: t.slug })}">${t.name}</a>`)}.</p>
</section>`;
  const others = entriesOfKind(vocabulary, entry.kind).filter((e) => e.slug !== entry.slug);
  const selected = view.replacement ?? retired?.replacement ?? (retired ? NO_REPLACEMENT : '');
  const count = view.uses === 1 ? 'One page names' : `${pageCount(view.uses)} name`;
  return html`<section>
<h2>${heading}</h2>
<p>${entry.kind === 'group' ? '' : `${count} it. `}The text of a page never changes. With a replacement, those pages show under the replacement, and old links lead there. Without one, the listing is gone. You can use the entry again later.</p>
${errorList(view.retireErrors ?? [])}
<form class="form" method="post" action="${entryAdminPath(entry)}/retire">
${csrfField(ctx)}
<input type="hidden" name="version" value="${view.version}">
<div class="field">
<label for="v-replacement">Replacement</label>
<select id="v-replacement" name="replacement" required>${option('', 'Choose one', selected)}${option(NO_REPLACEMENT, 'No replacement', selected)}${others.map((e) => option(e.slug, e.name, selected))}</select>
</div>
<div class="form-actions"><button type="submit">${retired ? 'Save the replacement' : `Stop using ${entry.name}`}</button></div>
</form>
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
  const body = html`<p class="breadcrumb"><a href="${VOCABULARY_PATH}">${vocabularyTitle(ctx)}</a></p>
<h1>${title}</h1>
${
  sections.length
    ? html`<p>These groups and place types come with the software, and this site does not have them. You can change their names after you add them.</p>
${errorList(view.errors)}
<form class="form" method="post" action="${path}">
${csrfField(ctx)}
${sections}
<div class="form-actions">
<button class="button-primary" type="submit">Add</button>
<a href="${VOCABULARY_PATH}">Cancel</a>
</div>
</form>`
    : html`<p class="empty">This site has every group and place type of the standard list.</p>`
}`;
  return appLayout(ctx, { title, path, body, showAreas: vocabulary.areas.length > 0 });
}
