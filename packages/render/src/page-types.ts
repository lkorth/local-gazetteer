import type { PageType } from '@local-gazetteer/core';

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
