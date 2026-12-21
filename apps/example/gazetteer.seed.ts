import { defineSeed } from '@local-gazetteer/core';

/**
 * Anytown's starting vocabulary. The bootstrap command loads it into an empty database once,
 * and `pnpm reset` runs that command. After that, the vocabulary lives in D1.
 *
 * It starts from the engine's defaults, leaves out what a small village does not have, and
 * adds two kinds of place that Anytown has many of.
 */
export default defineSeed({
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
