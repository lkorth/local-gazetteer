import type { PageFrontmatter, Vocabulary } from '@local-gazetteer/core';
import { formatPageSource, slugify } from '@local-gazetteer/core';
import type { Rng } from './rng.js';

/** A page produced by the generator: final frontmatter and body. History is added later. */
export interface GeneratedPage {
  slug: string;
  frontmatter: PageFrontmatter;
  body: string;
  source: string;
}

type Box = { lat: [number, number]; lng: [number, number] };

/** Where each area sits on the fictional map. Must stay inside the map bounds of the configuration. */
export const AREA_BOXES: Record<string, Box> = {
  'old-town': { lat: [39.997, 40.004], lng: [-100.006, -99.995] },
  riverside: { lat: [39.99, 39.997], lng: [-100.015, -99.995] },
  'mill-district': { lat: [39.998, 40.006], lng: [-100.03, -100.015] },
  'north-hill': { lat: [40.008, 40.02], lng: [-100.008, -99.99] },
  'orchard-flats': { lat: [39.992, 40.008], lng: [-99.99, -99.965] },
};

const SURNAMES = [
  'Abernathy',
  'Bauer',
  'Castellano',
  'Dunbar',
  'Eklund',
  'Fairweather',
  'Gutierrez',
  'Halvorsen',
  'Ingram',
  'Jablonski',
  'Kowalczyk',
  'Lindqvist',
  'McAllister',
  'Nakamura',
  'Okafor',
  'Pettibone',
  'Quintero',
  'Rasmussen',
  'Sorensen',
  'Thibodeaux',
  'Underwood',
  'Vasquez',
  'Whitcomb',
  'Yoder',
  'Zielinski',
];
const STREETS = [
  'Main',
  'Mill',
  'Second',
  'Depot',
  'Orchard',
  'Hill',
  'Walnut',
  'Cottonwood',
  'River',
  'Schoolhouse',
];
const ADJECTIVES = [
  'Golden',
  'Rusty',
  'Little',
  'Old',
  'Red',
  'Prairie',
  'Lucky',
  'Quiet',
  'Copper',
  'Crooked',
];
const NOUNS = [
  'Fiddle',
  'Kettle',
  'Plow',
  'Lantern',
  'Heron',
  'Acorn',
  'Wagon',
  'Thimble',
  'Bucket',
  'Owl',
];
const LANDMARKS = [
  'Courthouse Square',
  'Mill Race Trail',
  'Little Muddy River',
  'Founders Park',
  'Anytown Water Tower',
  'Anytown High School',
  'Statue of Cornelius Pratt',
  "Pratt's Grist Mill",
  'Senior Rock',
  "Lucky's Diner",
  'Anytown Public Library',
  'Hollis Family Farm',
];

type Facts = Readonly<Record<string, string | number>>;

interface Template {
  placeType: string;
  name: (rng: Rng) => string;
  tags: readonly string[];
  /**
   * What the summary says. The text says it too, because a page with a text does not show its
   * summary, and both must agree.
   */
  facts: (rng: Rng) => Facts;
  summary: (facts: Facts) => string;
  paragraphs: readonly ((name: string, facts: Facts, rng: Rng) => string)[];
}

const year = (rng: Rng, from: number, to: number) => rng.int(from, to);
const link = (rng: Rng) => `[[${rng.pick(LANDMARKS)}]]`;
const capitalized = (text: Facts[string] | undefined) =>
  String(text).replace(/^./, (first) => first.toUpperCase());

const TEMPLATES: readonly Template[] = [
  {
    placeType: 'restaurant',
    name: (r) =>
      `${r.pick(SURNAMES)}'s ${r.pick(['Grill', 'Kitchen', 'Pizza', 'Taqueria', 'Smokehouse', 'Supper Club'])}`,
    tags: ['dinner', 'lunch', 'takeout', 'family-friendly', 'patio', 'pie'],
    facts: (r) => ({
      kind: r.pick(['a local favorite', 'a no-frills spot', 'a family-run place']),
      dish: r.pick([
        'burgers',
        'fried chicken',
        'tamales',
        'brisket',
        'walleye',
        'thin-crust pizza',
      ]),
    }),
    summary: (f) => `${capitalized(f.kind)} known for its ${f.dish}.`,
    paragraphs: [
      (n, f, r) =>
        `${n} is ${f.kind} known for its ${f.dish}. It opened in ${year(r, 1948, 2022)} a short walk from ${link(r)}.`,
      (_n, _f, r) =>
        `Regulars recommend the ${r.pick(['Friday fish fry', 'daily special', 'tomato soup', 'house pickles', 'Sunday brunch'])}. ${r.pick(['Expect a wait after home football games.', 'The booths by the window fill up first.', 'Cash and cards are both fine.'])}`,
      (_n, _f, r) =>
        `During [[Harvest Days]] the menu adds ${r.pick(['apple fritters', 'a chili special', 'caramel apples', 'cider doughnuts'])}.`,
    ],
  },
  {
    placeType: 'cafe',
    name: (r) =>
      `The ${r.pick(ADJECTIVES)} ${r.pick(NOUNS)} ${r.pick(['Café', 'Coffee House', 'Bakery'])}`,
    tags: ['coffee', 'pastries', 'wifi', 'breakfast'],
    facts: (r) => ({ pastry: r.pick(['kolaches', 'cinnamon rolls', 'scones', 'banana bread']) }),
    summary: (f) => `Coffee, ${f.pastry} and conversation.`,
    paragraphs: [
      (n, f, r) =>
        `${n} serves ${f.pastry}, and coffee roasted ${r.pick(['in the back room', 'two counties over', 'by the owner on Sundays'])}.`,
      (_n, _f, r) => `It is a popular stop before a walk on the ${link(r)}.`,
    ],
  },
  {
    placeType: 'shop',
    name: (r) =>
      `${r.pick(ADJECTIVES)} ${r.pick(NOUNS)} ${r.pick(['Antiques', 'Books', 'Hardware', 'Quilts', 'Records', 'Hobby Shop', 'Florist'])}`,
    tags: ['shopping', 'gifts', 'antiques', 'books', 'local-made'],
    facts: (r) => ({
      kind: r.pick(['a small shop', 'a cluttered treasure trove', 'a tidy storefront']),
      street: r.pick(STREETS),
    }),
    summary: (f) => `${capitalized(f.kind)} on ${f.street} Street.`,
    paragraphs: [
      (n, f, r) =>
        `${n} is ${f.kind} on ${f.street} Street. It opened in ${year(r, 1955, 2023)} and is closed on ${r.pick(['Sundays', 'Mondays', 'Tuesdays'])}.`,
      (_n, _f, r) =>
        `The owner ${r.pick(['knows everyone by name', 'keeps a cat named Biscuit in the window', 'will order anything you ask for', 'posts Harvest Days flyers in the window every September'])}.`,
    ],
  },
  {
    placeType: 'park',
    name: (r) =>
      `${r.pick(SURNAMES)} ${r.pick(['Park', 'Commons', 'Green', 'Playground', 'Prairie Preserve'])}`,
    tags: ['parks', 'playgrounds', 'picnics', 'dogs'],
    facts: (r) => ({
      kind: r.pick(['pocket park', 'neighborhood park', 'restored prairie', 'shady green']),
      feature: r.pick(['swings', 'a ball diamond', 'picnic tables', 'a walking loop']),
    }),
    summary: (f) => `A ${f.kind} with ${f.feature}.`,
    paragraphs: [
      (n, f, r) =>
        `${n} is a ${f.kind} with ${f.feature}. It was ${r.pick(['donated to the village', 'built on an old rail yard', 'planted by volunteers', 'cleared after the [[Flood of 1951]]'])} in ${year(r, 1920, 2015)}.`,
      (_n, _f, r) => `It connects to the ${link(r)} by a short path.`,
    ],
  },
  {
    placeType: 'historic-building',
    name: (r) =>
      `The ${r.pick(SURNAMES)} ${r.pick(['House', 'Block', 'Opera House', 'Bank Building', 'Barn', 'Hotel'])}`,
    tags: ['historic-buildings', 'architecture', 'history'],
    facts: (r) => ({
      kind: r.pick(['a brick', 'a limestone', 'a clapboard', 'an Italianate', 'a Craftsman']),
      year: year(r, 1872, 1930),
    }),
    summary: (f) => `${capitalized(f.kind)} building from ${f.year}.`,
    paragraphs: [
      (n, f, r) =>
        `${n} is ${f.kind} building with ${r.pick(['two', 'three'])} floors. It was built in ${f.year} for a ${r.pick(['banker', 'grain dealer', 'doctor', 'railroad agent', 'newspaper editor'])}.`,
      (_n, _f, r) =>
        `${r.pick(['The cornerstone was laid by', 'The opening was attended by', 'The plans were approved by'])} [[Cornelius Pratt]], according to the [[Anytown Historical Society]].`,
      (_n, _f, r) =>
        `Today it ${r.pick(['holds apartments', 'is a private home', 'houses a law office', 'stands empty, waiting for a buyer'])}.`,
    ],
  },
  {
    placeType: 'farm',
    name: (r) =>
      `${r.pick(SURNAMES)} ${r.pick(['Family Farm', 'Orchard', 'Acres', 'Berry Patch', 'Dairy'])}`,
    tags: ['farms', 'farm-stand', 'u-pick'],
    facts: (r) => ({
      crop: r.pick(['sweet corn', 'apples', 'strawberries', 'eggs and honey', 'peaches']),
    }),
    summary: (f) => `${capitalized(f.crop)} at the end of a gravel lane.`,
    paragraphs: [
      (n, f, r) =>
        `${n} sells ${f.crop} at the end of a gravel lane. It has been in the same family since ${year(r, 1890, 1975)}.`,
      (_n, _f, r) =>
        `They also sell at the Saturday market on [[Courthouse Square]] from June to October. Their stand is in the same spot it has held for ${r.int(5, 40)} years.`,
    ],
  },
  {
    placeType: 'worship',
    name: (r) =>
      `${r.pick(['St. Brigid', 'Grace', 'Zion', 'Trinity', 'Prairie Friends'])} ${r.pick(['Church', 'Chapel', 'Meeting House'])}`,
    tags: ['churches', 'history', 'pie'],
    facts: (r) => ({ year: year(r, 1875, 1960) }),
    summary: (f) => `A congregation founded in ${f.year}.`,
    paragraphs: [
      (n, f, r) =>
        `The congregation of ${n} was founded in ${f.year}. It holds a ${r.pick(['fall supper', 'strawberry social', 'pancake breakfast', 'rummage sale'])} every year that half the village attends.`,
    ],
  },
];

/** Generates `count` fictional places spread across the areas of the vocabulary. */
export function generatePlaces(
  rng: Rng,
  vocabulary: Vocabulary,
  count: number,
  taken: ReadonlySet<string>,
): GeneratedPage[] {
  const used = new Set(taken);
  const pages: GeneratedPage[] = [];
  let attempts = 0;
  while (pages.length < count && attempts++ < count * 20) {
    const template = rng.pick(TEMPLATES);
    if (!vocabulary.placeTypes.some((t) => t.slug === template.placeType)) continue;
    const title = template.name(rng);
    const slug = slugify(title);
    if (used.has(slug)) continue;
    used.add(slug);

    const area = rng.pick(vocabulary.areas).slug;
    const box = AREA_BOXES[area];
    const tags = rng.sample(template.tags, rng.int(1, 3)).sort();
    const facts = template.facts(rng);
    const frontmatter: PageFrontmatter = {
      title,
      type: 'place',
      placeType: template.placeType,
      area,
      tags,
      summary: template.summary(facts),
    };
    if (box) {
      frontmatter.location = {
        lat: round(box.lat[0] + rng.next() * (box.lat[1] - box.lat[0])),
        lng: round(box.lng[0] + rng.next() * (box.lng[1] - box.lng[0])),
      };
    }
    const body = `${template.paragraphs.map((p) => p(title, facts, rng)).join('\n\n')}\n`;
    pages.push({ slug, frontmatter, body, source: formatPageSource(frontmatter, body) });
  }
  return pages;
}

function round(value: number): number {
  return Math.round(value * 1e5) / 1e5;
}
