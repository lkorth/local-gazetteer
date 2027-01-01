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
    // The page is content/writing-for-the-gazetteer.md.
    writingGuide: { slug: 'writing-for-the-gazetteer', label: 'Writing for the Gazetteer' },
    // The page is content/privacy.md.
    privacyPage: { slug: 'privacy', label: 'Privacy Policy' },
    // The form for a report shows it.
    contactEmail: 'privacy@anytown.example',
    description:
      'The people’s guide to Anytown: its places, its history, and the things only locals know.',
  },
  locality: { name: 'Anytown', kind: 'village', label: 'the Village of Anytown' },
  map: {
    center: { lat: 40.0, lng: -100.0 },
    zoom: 14,
    bounds: { sw: { lat: 39.95, lng: -100.07 }, ne: { lat: 40.05, lng: -99.93 } },
    // `pnpm seed` builds this file from scripts/basemap/drawing.ts. After a change to the
    // drawing, raise the number: browsers keep a file with the same name for a year.
    basemap: {
      file: 'anytown-1.pmtiles',
      credit: {
        name: 'drawn for this demo, because Anytown is fictional',
        url: 'https://github.com/lkorth/local-gazetteer',
      },
    },
  },
  // Made up, like Anytown: no state is XX, and no ZIP code is 00000.
  address: { region: 'XX', postalCode: '00000', country: 'US' },
  // Anytown calls its areas neighborhoods, so their pages live under /neighborhoods.
  areaPath: 'neighborhoods',
  // `reports: 'everyone'` is the default: people can report a problem without an account.
  moderation: { editsUntilTrusted: 5, reports: 'everyone' },
  labels: {
    area: 'Neighborhood',
    areas: 'Neighborhoods',
    // Short, so the menu fits on one line of a phone.
    areasMenu: 'Areas',
    addressLocality: 'City or village',
    postalCode: 'ZIP code',
  },
});
