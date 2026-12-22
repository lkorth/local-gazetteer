import { defineSeed } from '@local-gazetteer/core';

/**
 * Anytown's starting vocabulary. The bootstrap command loads it into an empty database once,
 * and `pnpm reset` runs that command. After that, the vocabulary lives in D1.
 *
 * It names Anytown's five neighborhoods, since the engine has no areas of its own. It starts
 * from the engine's place types, leaves out what a small village does not have, and adds two
 * kinds of place that Anytown has many of.
 */
export default defineSeed({
  areas: [
    { slug: 'old-town', name: 'Old Town' },
    { slug: 'riverside', name: 'Riverside' },
    { slug: 'mill-district', name: 'Mill District' },
    { slug: 'north-hill', name: 'North Hill' },
    { slug: 'orchard-flats', name: 'Orchard Flats' },
  ],
  remove: ['college', 'hospital', 'golf-course', 'parking'],
  placeTypes: [
    { slug: 'mill', name: 'Mill', group: 'history-and-culture', terms: ['grist mill', 'sawmill'] },
    {
      slug: 'covered-bridge',
      name: 'Covered bridge',
      group: 'history-and-culture',
      terms: ['bridge', 'kissing bridge'],
    },
  ],
});
