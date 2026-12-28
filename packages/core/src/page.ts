import type { Address } from './address.js';
import type { LatLng } from './config.js';

export const PAGE_TYPES = [
  'place',
  'event',
  'event-series',
  'history',
  'person-or-group',
  'project',
  'topic',
  'guide',
  /**
   * The text of a vocabulary entry, such as an area or a tag, shown above its listing. Only on
   * a page whose storage slug names the entry, such as `areas/old-town` (decision 0010).
   */
  'description',
] as const;

export type PageType = (typeof PAGE_TYPES)[number];

export function isPageType(value: unknown): value is PageType {
  return typeof value === 'string' && (PAGE_TYPES as readonly string[]).includes(value);
}

/** Structured data from a page's frontmatter, after validation. */
export interface PageFrontmatter {
  title: string;
  type: PageType;
  /** Slug of a place type in the vocabulary. Only for `type: place`. */
  placeType?: string;
  /**
   * Slugs of more place types that fit, sorted. The page is in their listings too. Only with
   * a `placeType`, which is the primary one, and never holding it. Left out when empty.
   */
  otherPlaceTypes?: string[];
  /**
   * Slugs of event categories in the vocabulary, sorted. Only for events and event series. Left
   * out when empty.
   */
  eventCategories?: string[];
  location?: LatLng;
  /** Only for `type: place`. */
  address?: Address;
  /** Slug of an area in the vocabulary. Not allowed on description pages. */
  area?: string;
  tags: string[];
  /** One-sentence summary used in listings and meta descriptions. */
  summary?: string;
}

/** Most place types a place can have besides its primary one. */
export const MAX_OTHER_PLACE_TYPES = 3;

/** Most event categories an event can have. */
export const MAX_EVENT_CATEGORIES = 3;

/**
 * The frontmatter keys that only some kinds of page can have, with those kinds. The validation
 * and the form of the editor both take the rule from here. A key that is not here has no such rule.
 */
export const KINDS_WITH = {
  place_type: ['place'],
  other_place_types: ['place'],
  address: ['place'],
  event_categories: ['event', 'event-series'],
} as const satisfies Readonly<Record<string, readonly PageType[]>>;

/** True if a page of this kind can have the key. */
export function kindHas(type: string, key: keyof typeof KINDS_WITH): boolean {
  return (KINDS_WITH[key] as readonly string[]).includes(type);
}

/** Longest edit summary, in characters. */
export const MAX_EDIT_SUMMARY_LENGTH = 200;

export type RevisionStatus = 'published' | 'pending' | 'rejected' | 'reverted';

export type TrustLevel = 'new' | 'trusted' | 'moderator' | 'admin';

/** A page as stored: its current published state. */
export interface PageRecord extends PageFrontmatter {
  slug: string;
  currentRevisionId: string;
  createdAt: string;
  updatedAt: string;
}

export interface RevisionRecord {
  id: string;
  slug: string;
  parentRevisionId: string | null;
  authorId: string;
  /** The full source: frontmatter and Markdown body. */
  source: string;
  summary: string;
  status: RevisionStatus;
  createdAt: string;
}

/** The fields listings need. */
export type PageSummary = Pick<
  PageRecord,
  | 'slug'
  | 'title'
  | 'type'
  | 'placeType'
  | 'otherPlaceTypes'
  | 'eventCategories'
  | 'area'
  | 'tags'
  | 'location'
  | 'summary'
  | 'updatedAt'
>;

/** True for a page that the map shows. A description page describes an area, not a point. */
export function isOnMap<T extends Pick<PageFrontmatter, 'type' | 'location'>>(
  page: T,
): page is T & { location: LatLng } {
  return page.location !== undefined && page.type !== 'description';
}

/** What a point on the map can be, besides something of today. */
export type MapKind = 'event' | 'history';

/**
 * What the page is on the map, or undefined for something of today, such as a place, a guide or an
 * event that keeps happening. The map shows only those at first. An event that happens once counts
 * as past, because events have no dates yet that could say otherwise.
 */
export function mapKind({ type }: Pick<PageFrontmatter, 'type'>): MapKind | undefined {
  return type === 'event' || type === 'history' ? type : undefined;
}

/** The fields that name a page's place types. */
export type PlaceTypeFields = Pick<PageFrontmatter, 'placeType' | 'otherPlaceTypes'>;

/** Every place type a page names in its source, the primary one first. */
export function placeTypeSlugs(page: PlaceTypeFields): string[] {
  return [
    ...(page.placeType === undefined ? [] : [page.placeType]),
    ...(page.otherPlaceTypes ?? []),
  ];
}
