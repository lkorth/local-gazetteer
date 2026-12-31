import type { PhotoDetails } from '@local-gazetteer/core';

/**
 * Photos for the demo. They are drawings, because nobody can take a photo in Anytown. The seed
 * turns each one into a PNG and uploads it as an editor would.
 */
export interface SeedPhoto {
  /** Fixed, because the pages in `content/` name it. */
  id: string;
  uploaderId: string;
  details: Pick<PhotoDetails, 'description' | 'caption' | 'author'> & {
    /** Only for the photo of someone else. The own ones get the license of the site. */
    license?: string;
    /** The web address of the original. Only for the photo of someone else too. */
    sourceUrl?: string;
  };
  /** Before the first version of every page that shows it. */
  daysAgo: number;
  /** A moderator hides the photo a few days ago, for this reason. */
  hiddenFor?: string;
  /** For the photo of a new account: a moderator approves it, and later a correction waits. */
  correction?: { changes: Partial<PhotoDetails>; daysAgo: number };
  drawing: string;
}

const drawing = (width: number, height: number, shapes: string) =>
  `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width / 10} ${height / 10}">${shapes}</svg>`;

const rect = (x: number, y: number, width: number, height: number, fill: string) =>
  `<rect x="${x}" y="${y}" width="${width}" height="${height}" fill="${fill}"/>`;
const circle = (x: number, y: number, r: number, fill: string) =>
  `<circle cx="${x}" cy="${y}" r="${r}" fill="${fill}"/>`;
const shape = (points: string, fill: string) => `<polygon points="${points}" fill="${fill}"/>`;

const tree = (x: number, y: number, r: number) =>
  rect(x - r / 8, y, r / 4, r * 1.6, '#5b4632') + circle(x, y, r, '#4f7a4a');

const MILL = drawing(
  2000,
  1300,
  rect(0, 0, 200, 130, '#bcd6e6') +
    circle(165, 25, 10, '#fbe9a9') +
    rect(0, 95, 200, 35, '#a9985f') +
    [20, 45, 70]
      .map((x) => rect(x, 40, 23, 58, '#dcd8cf') + rect(x + 17, 40, 6, 58, '#c4bfb3'))
      .join('') +
    shape('20,40 57,22 93,40', '#8f3b32') +
    rect(98, 62, 55, 36, '#9c4a3c') +
    shape('95,62 125,48 156,62', '#5d2f29') +
    [105, 120, 135].map((x) => rect(x, 70, 8, 10, '#f0e2b6')).join('') +
    rect(0, 106, 200, 2, '#4b4b4b') +
    rect(0, 112, 200, 2, '#4b4b4b'),
);

const POND = drawing(
  1800,
  1200,
  rect(0, 0, 180, 120, '#f3c99b') +
    circle(130, 45, 12, '#fdf0c4') +
    shape('0,62 50,48 100,60 150,46 180,58 180,120 0,120', '#6d8a5c') +
    '<ellipse cx="95" cy="95" rx="70" ry="17" fill="#7fa6b8"/>' +
    '<ellipse cx="120" cy="92" rx="18" ry="3" fill="#dfe3cf"/>' +
    tree(25, 55, 17) +
    tree(52, 60, 12) +
    tree(163, 58, 15) +
    rect(75, 74, 24, 2.5, '#5b4632') +
    rect(77, 76, 2, 7, '#5b4632') +
    rect(95, 76, 2, 7, '#5b4632'),
);

const LIBRARY = drawing(
  1200,
  1600,
  rect(0, 0, 120, 160, '#cfe0ea') +
    rect(0, 138, 120, 22, '#8f9b80') +
    rect(15, 65, 90, 75, '#d1ac62') +
    shape('10,65 60,35 110,65', '#554a44') +
    rect(48, 20, 24, 45, '#d1ac62') +
    shape('46,20 60,6 74,20', '#554a44') +
    circle(60, 33, 8, '#f7f3e6') +
    rect(59.4, 27, 1.2, 6.5, '#222222') +
    rect(60, 32.4, 5, 1.2, '#222222') +
    [23, 83].map((x) => rect(x, 78, 14, 24, '#f2e6c0')).join('') +
    rect(50, 105, 20, 35, '#3f2f26') +
    rect(45, 140, 30, 4, '#d5d0c4'),
);

const BALLFIELD = drawing(
  1600,
  900,
  rect(0, 0, 160, 90, '#1e2b45') +
    rect(0, 60, 160, 30, '#3f7a47') +
    shape('80,64 118,78 80,90 42,78', '#b98a5a') +
    shape('80,69 104,78 80,86 56,78', '#3f7a47') +
    [25, 135]
      .map(
        (x) =>
          rect(x, 18, 2, 45, '#9aa3ad') +
          rect(x - 8, 12, 18, 7, '#f8f3cf') +
          circle(x + 1, 15, 14, 'rgba(255,248,200,0.25)'),
      )
      .join(''),
);

const TOWER = drawing(
  1200,
  1600,
  rect(0, 0, 120, 160, '#a9cbe0') +
    '<ellipse cx="25" cy="30" rx="20" ry="6" fill="#eef4f7"/>' +
    '<ellipse cx="100" cy="18" rx="16" ry="5" fill="#eef4f7"/>' +
    rect(0, 142, 120, 18, '#6f8f58') +
    [32, 58, 84].map((x) => rect(x, 66, 4, 80, '#7d8790')).join('') +
    rect(32, 100, 56, 2.5, '#7d8790') +
    shape('26,34 60,14 94,34', '#5f1f24') +
    rect(26, 34, 68, 34, '#9f2b32') +
    [32, 48, 64, 80].map((x) => rect(x, 34, 7, 34, '#2f6b45')).join('') +
    [40, 53].map((y) => rect(26, y, 68, 5, 'rgba(47,107,69,0.7)')).join('') +
    [36, 52, 68, 84].map((x) => rect(x, 34, 1, 34, '#f0e3c0')).join('') +
    rect(26, 34, 68, 3, '#222222') +
    rect(24, 67, 72, 3, '#5d666e') +
    tree(12, 128, 9) +
    tree(107, 131, 8),
);

const FENCE = drawing(
  900,
  600,
  rect(0, 0, 90, 60, '#b9c4c9') +
    Array.from({ length: 11 }, (_, i) => rect(i * 8.4, 22, 6.5, 38, '#8a7259')).join('') +
    tree(60, 14, 11),
);

const FERRY = drawing(
  1600,
  1000,
  rect(0, 0, 160, 100, '#d9e4e8') +
    rect(0, 48, 160, 52, '#7fa6b8') +
    shape('0,48 40,40 90,46 160,38 160,52 0,52', '#6d8a5c') +
    rect(45, 60, 74, 9, '#7a5a3c') +
    rect(72, 44, 20, 16, '#f0e3c0') +
    rect(69, 41, 26, 3, '#9c4a3c') +
    rect(0, 57, 160, 0.6, '#4b4b4b'),
);

const STREET_MAP = drawing(
  1600,
  1000,
  rect(0, 0, 160, 100, '#efe4c8') +
    [0, 1, 2, 3]
      .flatMap((x) => [0, 1].map((y) => rect(12 + x * 35, 12 + y * 34, 30, 28, '#e3b7a0')))
      .join('') +
    rect(47, 12, 30, 28, '#a9bd8f') +
    [16, 28, 86, 98, 121, 133].map((x) => rect(x, 30, 8, 10, '#c7705c')).join('') +
    shape('0,84 60,78 110,86 160,80 160,92 110,97 60,89 0,95', '#9dbccb'),
);

export const SEED_PHOTOS: readonly SeedPhoto[] = [
  {
    id: 'e81c3f5a7b9d42068fa1c2d3e4b59677',
    uploaderId: 'u-ron',
    details: {
      description:
        'A colored street map of eight blocks, with a green square and a river below them',
      caption: 'Old Town on an insurance map of 1912',
      author: 'Quill & Crane Map Company',
      license: 'Public domain, because it was published in 1912',
      sourceUrl: 'https://maps.example.org/anytown/1912/sheet-4',
    },
    daysAgo: 440,
    drawing: STREET_MAP,
  },
  {
    id: 'c955f8951c08e388d400c20a59a10342',
    uploaderId: 'u-dot',
    details: {
      description: 'Three pale grain silos next to a red brick mill, with a railway track in front',
      caption: 'The grain elevator, from the north side of the tracks',
      author: null,
    },
    daysAgo: 430,
    drawing: MILL,
  },
  {
    id: '8ba9f0c179bec1d819657d1385e4865e',
    uploaderId: 'u-millrat',
    details: {
      description: 'A wooden bench at the edge of a pond at sunset, with old elms around it',
      caption: '',
      author: null,
    },
    daysAgo: 425,
    drawing: POND,
  },
  {
    id: '9d7809c7343702a6fd66900271fb13fa',
    uploaderId: 'u-millrat',
    details: {
      description: 'An empty ballfield at night under two tall floodlights',
      caption: 'The first night with the new lights',
      author: 'Marguerite Oddly',
      license: 'Marguerite Oddly gave permission by letter, for this site only',
    },
    daysAgo: 420,
    drawing: BALLFIELD,
  },
  {
    id: '4e0a7d92c61bf385a90c3d7e58b1264f',
    uploaderId: 'u-ron',
    details: {
      description: 'A water tower on three steel legs, painted in a red and green plaid',
      caption: 'The tower with its coat of 2013',
      author: null,
    },
    daysAgo: 418,
    drawing: TOWER,
  },
  {
    id: 'b62f06b114ab862693d4a74261612c44',
    uploaderId: 'u-ron',
    details: {
      description: 'A wooden fence with a tree behind it',
      caption: '',
      author: null,
    },
    daysAgo: 415,
    hiddenFor: 'It shows the garden of a private home, and the owner asked us to remove it',
    drawing: FENCE,
  },
  {
    id: '37d5e0b1c84f4a2f9b6de1705c23a98f',
    uploaderId: 'u-newbie',
    details: {
      description: 'A flat wooden ferry with a small cabin on a wide river',
      caption: 'The ferry',
      author: null,
    },
    daysAgo: 20,
    correction: {
      changes: {
        caption: 'The cable ferry, on a postcard of 1908',
        author: 'Prentiss & Daughters',
        license: 'Public domain, because it was published in 1908',
        licenseUrl: null,
        sourceUrl: 'https://postcards.example.org/anytown/ferry-1908',
      },
      daysAgo: 2,
    },
    drawing: FERRY,
  },
  {
    id: 'b26ed9e8d509cc12053b648fa2354cb9',
    uploaderId: 'u-newbie',
    details: {
      description: 'A yellow brick library with a clock in its tower and a dark wooden door',
      caption: 'Taken on my first visit',
      author: null,
    },
    daysAgo: 1,
    drawing: LIBRARY,
  },
];
