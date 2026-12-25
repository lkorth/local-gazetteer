/**
 * The route parameter for a page's storage slug: an ordinary slug, or a slug under one of
 * the explicit entry prefixes, such as `areas/old-town` (decision 0010). No other slash
 * matches, so `/edit/x/history` keeps its meaning. Handlers still check the slug itself.
 *
 * It is a literal, so Hono can type the parameter. A test keeps the prefixes equal to
 * `ENTRY_PREFIXES` in core.
 */
export const SLUG_PARAM = ':slug{(?:(?:areas|types|events|tags)/)?[a-z0-9]+(?:-[a-z0-9]+)*}';

/** The route parameter for the storage slug of an entry, such as `types/cafe`. */
export const ENTRY_PARAM = ':entry{(?:areas|types|events|tags)/[a-z0-9]+(?:-[a-z0-9]+)*}';

/** The route parameter for the kind of a new entry. */
export const NEW_PARAM = ':kind{area|group|place-type|event-category|tag}';
