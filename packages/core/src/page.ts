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
   * The text of an area, a group or a place type, shown above its listing. Only on a page
   * whose storage slug names the entry, such as `areas/old-town` (decision 0010).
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
  location?: LatLng;
  /** Slug of an area in the vocabulary. Not allowed on description pages. */
  area?: string;
  tags: string[];
  /** One-sentence summary used in listings and meta descriptions. */
  summary?: string;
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
  'slug' | 'title' | 'type' | 'placeType' | 'area' | 'tags' | 'location' | 'summary' | 'updatedAt'
>;
