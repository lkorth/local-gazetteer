import type { GazetteerConfig, Vocabulary } from '../index.js';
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
  geoGate: { allowedRegions: ['US-XX'] },
  moderation: { editsUntilTrusted: 3 },
  labels: { area: 'Neighborhood', areas: 'Neighborhoods' },
});

/**
 * Minimal fictional vocabulary for unit tests: two areas, two groups with one place type each,
 * two event categories and two tags.
 */
export const testVocabulary: Vocabulary = {
  areas: [
    { slug: 'old-town', name: 'Old Town' },
    { slug: 'riverside', name: 'Riverside' },
  ],
  groups: [
    { slug: 'food-and-drink', name: 'Food and drink', plural: 'Food and drink' },
    { slug: 'parks-and-outdoors', name: 'Parks and outdoors', plural: 'Parks and outdoors' },
  ],
  placeTypes: [
    { slug: 'restaurant', name: 'Restaurant', group: 'food-and-drink', terms: ['diner'] },
    {
      slug: 'park',
      name: 'Park',
      group: 'parks-and-outdoors',
      terms: ['green'],
      schemaType: 'Park',
    },
  ],
  eventCategories: [
    { slug: 'festival', name: 'Festival' },
    { slug: 'meeting', name: 'Public meeting' },
  ],
  tags: [
    { slug: 'breakfast', name: 'breakfast' },
    { slug: 'dogs', name: 'dogs' },
  ],
};
