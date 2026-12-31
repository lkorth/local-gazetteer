import type { GazetteerConfig, PageType } from '@local-gazetteer/core';
import { parseEntrySlug } from '@local-gazetteer/core';

/** What people read for each kind of page. */
export const PAGE_TYPE_LABELS: Readonly<Record<PageType, string>> = {
  place: 'Place',
  event: 'Event',
  'event-series': 'Event series',
  history: 'History',
  'person-or-group': 'Person or group',
  project: 'Project',
  topic: 'Topic',
  guide: 'Guide',
  description: 'Description',
};

/**
 * What readers see as the kind of a page. A description page says which kind of entry it
 * describes, because "Description" says nothing to them.
 */
export function kindLabel(config: GazetteerConfig, page: { type: PageType; slug: string }): string {
  if (page.type !== 'description') return PAGE_TYPE_LABELS[page.type];
  const prefix = parseEntrySlug(page.slug)?.prefix;
  if (prefix === 'areas') return config.labels.area;
  if (prefix === 'events') return 'Event category';
  return prefix === 'tags' ? 'Tag' : 'Place type';
}

/** The facts about a page in one line, such as "Place · Old Town", without the ones it lacks. */
export function factLine(facts: readonly (string | false | undefined)[]): string {
  return facts.filter(Boolean).join(' · ');
}

/** Stands next to the type of a page with `former: true`, which is a place or an event series. */
export function formerLabel(type: PageType): string {
  return type === 'event-series' ? 'Ended' : 'Former';
}
