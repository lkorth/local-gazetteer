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
  /**
   * The place has closed or is gone, or the event series no longer takes place. Only for these two
   * types, and left out otherwise. A historic building that still stands is a place of today, and
   * an event series that pauses for the winter still takes place.
   */
  former?: true;
  location?: LatLng;
  /** Only for `type: place`. */
  address?: Address;
  /** Slug of an area in the vocabulary. Not allowed on description pages. */
  area?: string;
  tags: string[];
  /** The id of the photo at the top of the page. There may be no such photo (decision 0026). */
  mainPhoto?: string;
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
  former: ['place', 'event-series'],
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

/**
 * A page as stored: its current published state. The main photo is only in the source and among the
 * photos of the page, because no listing shows it.
 */
export interface PageRecord extends Omit<PageFrontmatter, 'mainPhoto'> {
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
  /** The questions that its author ticked as answered (decision 0027). Left out if there are none. */
  questionIds?: readonly string[];
  /**
   * The edit that waited for review, if a reviewer approved its changes together with newer ones of the
   * page (decision 0035).
   */
  combines?: string;
  /** The other way round: the version in which this edit went live. */
  combinedAs?: string;
  hidden?: false;
}

/**
 * A version that a moderator hid (decision 0031). It has no source and no summary, so the compiler
 * finds every place that would show them.
 */
export interface HiddenRevision extends Omit<RevisionRecord, 'source' | 'summary' | 'hidden'> {
  hidden: true;
}

/** A version as the database gives it out. */
export type StoredRevision = RevisionRecord | HiddenRevision;

/** The fields listings need. */
export type PageSummary = Pick<
  PageRecord,
  | 'slug'
  | 'title'
  | 'type'
  | 'placeType'
  | 'otherPlaceTypes'
  | 'eventCategories'
  | 'former'
  | 'area'
  | 'tags'
  | 'location'
  | 'address'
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
export type MapKind = 'event' | 'history' | 'former' | 'ended';

/**
 * What the page is on the map, or undefined for something of today, such as a place, a guide or an
 * event that keeps happening. The map shows only those at first. An event that happens once counts
 * as past, because events have no dates yet that could say otherwise. So does a page with `former`.
 */
export function mapKind({
  type,
  former,
}: Pick<PageFrontmatter, 'type' | 'former'>): MapKind | undefined {
  if (former) return type === 'event-series' ? 'ended' : 'former';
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
