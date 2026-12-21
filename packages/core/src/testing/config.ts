import type { GazetteerConfig } from '../index.js';
import { defineConfig } from '../index.js';

/** Minimal fictional configuration for unit tests. The full demo instance is apps/example. */
export const testConfig: GazetteerConfig = defineConfig({
  site: {
    name: 'The Anytown Gazetteer',
    origin: 'https://anytown.example',
    language: 'en-US',
    timeZone: 'America/Chicago',
    contentLicense: {
      name: 'CC BY-SA 4.0',
      url: 'https://creativecommons.org/licenses/by-sa/4.0/',
    },
  },
  locality: { name: 'Anytown', kind: 'village', label: 'the Village of Anytown' },
  map: {
    center: { lat: 40.0, lng: -100.0 },
    zoom: 14,
    bounds: { sw: { lat: 39.9, lng: -100.1 }, ne: { lat: 40.1, lng: -99.9 } },
  },
  areas: [
    { slug: 'old-town', name: 'Old Town' },
    { slug: 'riverside', name: 'Riverside' },
  ],
  placeTypes: [
    { slug: 'restaurant', name: 'Restaurant' },
    { slug: 'park', name: 'Park' },
  ],
  eventCategories: [{ slug: 'community', name: 'Community' }],
  geoGate: { allowedRegions: ['US-XX'] },
  moderation: { editsUntilTrusted: 3 },
  labels: { area: 'Neighborhood', areas: 'Neighborhoods' },
});
