import { describe, expect, it } from 'vitest';
import type { PageVersion, TrustLevel } from '../src/index.js';
import {
  TRUST_LEVELS,
  addedLinesStillIn,
  canHideVersions,
  canReadEdit,
  canReadHiddenVersions,
  canShowVersions,
  checkHiding,
  linesToFind,
  versionsWithText,
} from '../src/index.js';

const levels = (may: (level: TrustLevel) => boolean) => TRUST_LEVELS.filter(may);

describe('who may hide versions', () => {
  it('lets moderators and admins hide, and only admins read and show again', () => {
    expect(levels(canHideVersions)).toEqual(['moderator', 'admin']);
    expect(levels(canReadHiddenVersions)).toEqual(['admin']);
    expect(levels(canShowVersions)).toEqual(['admin']);
  });

  it('keeps a hidden version from everyone in the lists, also from its author and admins', () => {
    const edit = { authorId: 'u-kim', status: 'rejected', hidden: true } as const;
    for (const visitor of [
      null,
      { id: 'u-kim', trustLevel: 'new' },
      { id: 'u-sam', trustLevel: 'admin' },
    ] as const)
      expect(canReadEdit(edit, visitor)).toBe(false);
  });
});

describe('versionsWithText', () => {
  const version = (
    id: string,
    parentRevisionId: string | null,
    status: PageVersion['status'] = 'published',
    authorId = 'u-sam',
  ): PageVersion => ({ id, parentRevisionId, status, authorId });
  const ids = (history: PageVersion[], id: string) =>
    versionsWithText(history, id).map((v) => v.id);

  const live = [version('1', null), version('2', '1'), version('3', '2'), version('4', '3')];

  it('has the version and every later one before the current version', () => {
    expect(ids(live, '1')).toEqual(['1', '2', '3']);
    expect(ids(live, '3')).toEqual(['3']);
  });

  it('has nothing for the current version and for an unknown one', () => {
    expect(ids(live, '4')).toEqual([]);
    expect(ids(live, 'x')).toEqual([]);
    // Edits that are based on the current version stay too.
    expect(ids([...live, version('a', '4', 'pending', 'u-kim')], '4')).toEqual([]);
  });

  it('has the version in which an edit went live with newer changes, and the later ones', () => {
    const history = [
      ...live,
      version('a', '3', 'pending', 'u-kim'),
      { ...version('5', '4', 'published', 'u-kim'), combines: 'a' },
    ];
    // Nobody can hide the current version.
    expect(ids(history, 'a')).toEqual(['a']);
    const later = [...history, version('6', '5'), version('7', '6')];
    expect(ids(later, 'a')).toEqual(['a', '5', '6']);
    expect(ids(later, '5')).toEqual(['a', '5', '6']);
  });

  it('has the edits that started from one of them, and what their authors sent after that', () => {
    const history = [
      version('1', null),
      version('before', '1', 'rejected', 'u-kim'),
      version('2', '1'),
      version('on-1', '1', 'pending', 'u-ann'),
      version('on-2', '2', 'pending', 'u-kim'),
      version('3', '2'),
      version('on-3', '3', 'pending', 'u-bob'),
      version('moved', '3', 'pending', 'u-kim'),
    ];
    expect(ids(history, '2')).toEqual(['2', 'on-2', 'moved']);
  });

  it('has everything that the author sent and that never went live', () => {
    const history = [
      version('1', null),
      version('old', '1', 'rejected', 'u-kim'),
      version('other', '1', 'pending', 'u-ann'),
      version('2', '1'),
      version('draft', '2', 'pending', 'u-kim'),
      version('3', '2', 'published', 'u-kim'),
      version('4', '3'),
    ];
    expect(ids(history, '3')).toEqual(['old', 'draft', '3']);
  });

  it('has all edits of the same author for one that never went live', () => {
    const history = [
      version('1', null, 'published', 'u-kim'),
      version('a', '1', 'rejected', 'u-kim'),
      version('b', '1', 'pending', 'u-ann'),
      version('c', '1', 'pending', 'u-kim'),
    ];
    expect(ids(history, 'c')).toEqual(['a', 'c']);
    expect(ids(history, 'a')).toEqual(['a', 'c']);
  });
});

describe('addedLinesStillIn', () => {
  const page = (...lines: string[]) => `---\ntitle: Elm\n---\n\n${lines.join('\n')}\n`;

  it('names the added lines that the page still has, each one once', () => {
    const before = page('Green.');
    const added = page('Green.', '  Ask Kim. ', 'Gone.', '', 'Ask Kim.', 'Old.');
    expect(addedLinesStillIn(page('Green.', 'Ask Kim.', 'Old'), before, added)).toEqual([
      'Ask Kim.',
    ]);
  });

  it('takes the whole text of a first version, without the marks of the frontmatter', () => {
    const first = page('Green.');
    expect(addedLinesStillIn(first, '', first)).toEqual(['title: Elm', 'Green.']);
  });

  it('leaves out choices from the lists of the site', () => {
    const first = '---\ntitle: Elm\ntype: place\ntags:\n  - park\n---\n\ntype: a word\n';
    expect(addedLinesStillIn(first, '', first)).toEqual(['title: Elm', 'type: a word']);
  });

  it('has nothing if the version only took lines away', () => {
    expect(addedLinesStillIn(page('A'), page('A', 'B'), page('A'))).toEqual([]);
  });
});

describe('linesToFind', () => {
  const version = [
    '---',
    'title: "Elm Park"',
    'type: place',
    'tags:',
    '  - park',
    'address:',
    '  street: 12 Elm Street',
    '---',
    '',
    'Green.',
    '  Ask Kim. ',
    'Ask Kim.',
    '---',
    '| --- | --- |',
    'Älter.',
    'Here to stay.',
  ].join('\n');

  it('has what neither the version before nor the current one has, without lines that say nothing', () => {
    const texts = { version, before: 'Green.\r\n', current: 'Here to stay. ' };
    const found = ['street: 12 Elm Street', 'Ask Kim.', 'Älter.'];
    expect(linesToFind('elm-park', texts)).toEqual(found);
    expect(linesToFind('areas/elm-park', texts)).toEqual(found);
    // A title that the web address doesn't give away counts.
    expect(linesToFind('elm', texts)).toEqual(['title: "Elm Park"', ...found]);
  });

  it('takes a text without frontmatter as it is', () => {
    expect(linesToFind('elm', { version: 'tags: a\n', before: '', current: '' })).toEqual([
      'tags: a',
    ]);
  });
});

describe('checkHiding', () => {
  it('needs a version and a reason', () => {
    expect(checkHiding([], ' ').errors).toEqual([
      'Choose at least one version to hide.',
      'Give a reason so other moderators understand the change.',
    ]);
    expect(checkHiding(['1'], ' Private details ')).toEqual({
      reason: 'Private details',
      errors: [],
    });
    expect(checkHiding(['1'], 'x'.repeat(501)).errors).toHaveLength(1);
  });
});
