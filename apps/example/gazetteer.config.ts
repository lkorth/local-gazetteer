import { defineConfig } from '@local-gazetteer/core';

/**
 * Anytown is fictional. Its map sits on open plains so the demo never describes a real place.
 * An instance repo has a file like this one with its own locality.
 */
export default defineConfig({
  site: {
    name: 'The Anytown Gazetteer',
    origin: 'https://anytown.example',
    language: 'en-US',
    timeZone: 'America/Chicago',
    contentLicense: {
      name: 'CC BY-SA 4.0',
      url: 'https://creativecommons.org/licenses/by-sa/4.0/',
    },
    description:
      'The people’s guide to Anytown: its places, its history, and the things only locals know.',
  },
  locality: { name: 'Anytown', kind: 'village', label: 'the Village of Anytown' },
  map: {
    center: { lat: 40.0, lng: -100.0 },
    zoom: 14,
    bounds: { sw: { lat: 39.95, lng: -100.07 }, ne: { lat: 40.05, lng: -99.93 } },
  },
  // Anytown calls its areas neighborhoods, so their pages live under /neighborhoods.
  areaPath: 'neighborhoods',
  areas: [
    { slug: 'old-town', name: 'Old Town' },
    { slug: 'riverside', name: 'Riverside' },
    { slug: 'mill-district', name: 'Mill District' },
    { slug: 'north-hill', name: 'North Hill' },
    { slug: 'orchard-flats', name: 'Orchard Flats' },
  ],
  placeTypes: [
    { slug: 'restaurant', name: 'Restaurant' },
    { slug: 'cafe', name: 'Café', plural: 'Cafés' },
    { slug: 'shop', name: 'Shop' },
    { slug: 'park', name: 'Park' },
    { slug: 'monument', name: 'Statue or monument', plural: 'Statues and monuments' },
    { slug: 'historic-building', name: 'Historic building' },
    { slug: 'school', name: 'School' },
    { slug: 'civic', name: 'Civic building' },
    { slug: 'farm', name: 'Farm' },
    { slug: 'worship', name: 'Place of worship', plural: 'Places of worship' },
  ],
  eventCategories: [
    { slug: 'village-government', name: 'Village government' },
    { slug: 'school-days-off', name: 'School days off', plural: 'School days off' },
    { slug: 'sports-varsity', name: 'Varsity sports', plural: 'Varsity sports' },
    { slug: 'festivals', name: 'Festival' },
    { slug: 'library', name: 'Library event' },
  ],
  geoGate: { allowedRegions: [] },
  moderation: { editsUntilTrusted: 5 },
  labels: { area: 'Neighborhood', areas: 'Neighborhoods' },
});
