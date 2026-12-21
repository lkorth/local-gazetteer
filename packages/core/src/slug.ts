/**
 * Slugs are the stable, URL-safe names of pages, areas, place types and tags.
 * A slug is lowercase ASCII letters, digits and single hyphens.
 */

const SLUG_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const MAX_SLUG_LENGTH = 100;

/**
 * Top-level URL segments that the engine owns. A page slug can never take one of these,
 * because page URLs live at the site root (`/<slug>`). The instance's area path is reserved
 * too, through `Routes.isValidPageSlug`.
 */
export const RESERVED_SLUGS: ReadonlySet<string> = new Set([
  'admin',
  'api',
  'assets',
  'cal',
  'edit',
  'login',
  'logout',
  'map',
  'media',
  'recent',
  'search',
  'signup',
  'tags',
  'types',
]);

export function isValidSlug(value: string): boolean {
  return value.length <= MAX_SLUG_LENGTH && SLUG_PATTERN.test(value);
}

/** A slug no engine route uses. Use `Routes.isValidPageSlug` to also exclude the area path. */
export function isValidPageSlug(value: string): boolean {
  return isValidSlug(value) && !RESERVED_SLUGS.has(value);
}

/** Turns a human title into a slug. Returns an empty string if nothing usable remains. */
export function slugify(title: string): string {
  return title
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/['’]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, MAX_SLUG_LENGTH)
    .replace(/-+$/, '');
}
