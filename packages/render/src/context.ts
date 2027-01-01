import type { GazetteerConfig, Vocabulary } from '@local-gazetteer/core';

/** Hashed URLs of built assets, read from the asset manifest at deploy time. */
export interface AssetManifest {
  stylesheets: readonly string[];
  /**
   * The reader script, which every page loads: search suggestions and other small
   * enhancements of pages that work without it (decision 0009).
   */
  readerScript?: string;
  /** The script that starts the map, for the pages that show one (decision 0013). */
  mapScript?: string;
  /** The editor's progressive enhancements: drafts saved in the browser. */
  editorScript?: string;
  /** The visual editor, which the editor script loads (decision 0037). */
  visualScript?: string;
  /** Passkeys, for the pages that use, add or offer one (decision 0019). */
  passkeyScript?: string;
  /** The icons of the site. /favicon.ico has a fixed path, so it is not here. */
  icons?: { svg: string; appleTouch: string };
  /** The logo in the header, if the theme has one. */
  logo?: {
    src: string;
    /** Shown in dark mode instead of `src`. */
    dark?: string;
    /** The proportions, so that the header does not move when the picture arrives. */
    width: number;
    height: number;
    /** True for a logo with the name in letters, which then stands in place of the name. */
    replacesName: boolean;
  };
  /** The color of the header in the theme, for the browser's own bars. */
  themeColor?: { light: string; dark: string };
}

export interface RenderContext {
  config: GazetteerConfig;
  assets: AssetManifest;
}

/** The context of the pages that show names from the vocabulary, which lives in D1. */
export interface VocabularyContext extends RenderContext {
  vocabulary: Vocabulary;
}

/**
 * Formats an ISO timestamp as a date in the locality's time zone. Deterministic per input. A
 * short month leaves room in a narrow row for the words that the reader script adds.
 */
export function formatDate(
  iso: string,
  config: GazetteerConfig,
  month: 'long' | 'short' = 'long',
): string {
  return new Intl.DateTimeFormat(config.site.language, {
    timeZone: config.site.timeZone,
    year: 'numeric',
    month,
    day: 'numeric',
  }).format(new Date(iso));
}

/** Formats the time of day of an ISO timestamp in the locality's time zone. */
export function formatTime(iso: string, config: GazetteerConfig): string {
  return new Intl.DateTimeFormat(config.site.language, {
    timeZone: config.site.timeZone,
    hour: 'numeric',
    minute: '2-digit',
  }).format(new Date(iso));
}

/** Formats an ISO timestamp as a date and time in the locality's time zone. */
export function formatDateTime(iso: string, config: GazetteerConfig): string {
  return new Intl.DateTimeFormat(config.site.language, {
    timeZone: config.site.timeZone,
    year: 'numeric',
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  }).format(new Date(iso));
}
