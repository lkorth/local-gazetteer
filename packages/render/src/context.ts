import type { GazetteerConfig } from '@local-gazetteer/core';

/** Hashed URLs of built assets, read from the asset manifest at deploy time. */
export interface AssetManifest {
  stylesheets: readonly string[];
  /** Scripts for pages that need them. Reading pages load none. */
  mapScript?: string;
  /** The editor's progressive enhancements: drafts saved in the browser. */
  editorScript?: string;
}

export interface RenderContext {
  config: GazetteerConfig;
  assets: AssetManifest;
}

/** Formats an ISO timestamp as a date in the locality's time zone. Deterministic per input. */
export function formatDate(iso: string, config: GazetteerConfig): string {
  return new Intl.DateTimeFormat(config.site.language, {
    timeZone: config.site.timeZone,
    year: 'numeric',
    month: 'long',
    day: 'numeric',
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
