import type { RenderContext } from './context.js';

/**
 * The descriptions that the engine writes for the home page and for listings, for search engines
 * and link previews. They use only names from the configuration and the vocabulary, so they read
 * well for any locality. A listing with nothing on it gets none, which is null.
 */

export function homeDescription({ config }: RenderContext): string {
  return (
    config.site.description ??
    `A guide to ${config.locality.label}, written by people who live there.`
  );
}

/**
 * The description of the listing of an area or another entry: the summary of its description
 * page, or else the start of its text, or else these words if the listing has pages.
 */
export function entryDescription(
  view: { page: { summary?: string }; excerpt?: string } | undefined,
  words: string,
  pages: readonly unknown[],
): string | null {
  return view?.page.summary || view?.excerpt || (pages.length ? words : null);
}

export function areaWords({ config }: RenderContext, area: string): string {
  return `Pages about ${area}, part of ${config.locality.label}.`;
}

/** For a group, a place type or an event category, by its plural name. */
export function entryWords({ config }: RenderContext, name: string): string {
  return `${name} in ${config.locality.label}.`;
}

export function tagWords({ config }: RenderContext, tag: string): string {
  return `Pages about ${config.locality.label} with the tag “${tag}”.`;
}

export function areaIndexWords({ config }: RenderContext): string {
  return `${config.labels.areas} in ${config.locality.label}, and the pages about each one.`;
}

export function placeIndexWords({ config }: RenderContext): string {
  return `Places in ${config.locality.label}, by type.`;
}

export function eventIndexWords({ config }: RenderContext): string {
  return `Events in ${config.locality.label}, by category.`;
}

export function tagIndexWords({ config }: RenderContext): string {
  return `Browse pages about ${config.locality.label} by tag.`;
}

export function questionsWords({ config }: RenderContext): string {
  return `Questions about ${config.locality.label} that are still open.`;
}

export function recentWords({ config }: RenderContext): string {
  return `Pages about ${config.locality.label} that people edited recently.`;
}
