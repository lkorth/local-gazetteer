import { describe, expect, it } from 'vitest';
import { footnotesIn } from '../src/footnotes.js';
import { splitLines } from '../src/diff.js';
import type { MergeChoice, TextMerge } from '../src/text-merge.js';
import { conflictsOf, mergeText, referenceDoubts, textOf } from '../src/text-merge.js';

/** Paragraphs with an empty line between them. */
const text = (...paragraphs: string[]) => paragraphs.join('\n\n');

/** The merged text. Fails the test if there is a conflict. */
function clean(base: string, theirs: string, mine: string): string {
  const merge = mergeText(base, theirs, mine);
  expect(conflictsOf(merge)).toEqual([]);
  return textOf(merge, {}) ?? '';
}

/** The only conflict. */
function conflict(base: string, theirs: string, mine: string) {
  const merge = mergeText(base, theirs, mine);
  const conflicts = conflictsOf(merge);
  expect(conflicts).toHaveLength(1);
  const [one] = conflicts;
  if (!one) throw new Error('no conflict');
  return { ...one, take: (choice: MergeChoice) => textOf(merge, { [one.id]: choice }) };
}

describe('mergeText', () => {
  it('takes the changes of both sides in different parts', () => {
    expect(
      clean(
        text('One.', 'Two.', 'Three.'),
        text('One!', 'Two.', 'Three.'),
        text('One.', 'Two.', 'Three!'),
      ),
    ).toBe(text('One!', 'Two.', 'Three!'));
    expect(clean('a\nb\nc\nd', 'a\nc\nd', 'a\nb\nc\nd\ne')).toBe('a\nc\nd\ne');
  });

  it('needs one line between two changes that nobody changed', () => {
    expect(clean('a\nb\nc', 'A\nb\nc', 'a\nb\nC')).toBe('A\nb\nC');
    const { before, theirs, mine, both, take } = conflict('a\nb\nc', 'A\nb\nc', 'a\nB\nc');
    expect({ before, theirs, mine, both }).toEqual({
      before: ['a', 'b'],
      theirs: ['A', 'b'],
      mine: ['a', 'B'],
      both: ['A', 'B'],
    });
    expect([take('theirs'), take('mine'), take('both')]).toEqual(['A\nb\nc', 'a\nB\nc', 'A\nB\nc']);
  });

  it('asks about a line that both changed, and keeps both as two paragraphs', () => {
    const { take, section, isReference } = conflict(
      text('# Trees', 'Old.', 'End.'),
      text('# Trees', 'Theirs.', 'End.'),
      text('# Trees', 'Mine.', 'End.'),
    );
    expect(take('both')).toBe(text('# Trees', 'Theirs.', 'Mine.', 'End.'));
    expect([section, isReference]).toEqual(['Trees', false]);
  });

  it('asks if one side removed what the other one changed', () => {
    const { theirs, both, take } = conflict('a\n\nb\n\nc', 'a\n\nc', 'a\n\nB\n\nc');
    expect(theirs.join('')).toBe('');
    // To keep both is to keep the change.
    expect(both).toBeNull();
    expect(take('both')).toBeNull();
    expect(take('mine')).toBe('a\n\nB\n\nc');
  });

  it('asks about two paragraphs in the same place, whichever empty line the diff takes', () => {
    const base = text('One.', 'Two.');
    for (const [theirs, mine] of [
      [text('One.', 'Theirs.', 'Two.'), text('One.', 'Mine.', 'Two.')],
      [text('One.', 'Two.', 'Theirs.'), text('One.', 'Two.', 'Mine.')],
      [text('Theirs.', 'One.', 'Two.'), text('Mine.', 'One.', 'Two.')],
      // One person changed a paragraph, and the other one added one after it.
      [text('Theirs.', 'Two.'), text('One.', 'Mine.', 'Two.')],
    ] as const) {
      const both = conflict(base, theirs, mine).take('both') ?? '';
      expect(both).toContain('Theirs.\n\nMine.');
      expect(both).toContain('Two.');
    }
  });

  it('keeps items of a list together', () => {
    const { take } = conflict('- a\n- b', '- a\n- b\n- theirs', '- a\n- b\n- mine');
    expect(take('both')).toBe('- a\n- b\n- theirs\n- mine');
  });

  it.each([
    ['tables', '| A | B |\n| - | - |\n| 1 | 2 |', '| C | D | E |\n| - | - | - |\n| 3 | 4 | 5 |'],
    ['quotes', '> Theirs.', '> Mine.'],
    ['a source and a list', '[^1]: Theirs.', '- mine'],
    ['lists with other bullets', '- theirs', '* mine'],
    ['a list and a deeper one', '- theirs', '  - mine'],
    ['a table and a row with more cells', '| A | B |\n| - | - |\n| 1 | 2 |', '| 3 | 4 | 5 |'],
  ])('keeps %s apart with an empty line', (_, theirs, mine) => {
    const { take } = conflict(
      text('A.', 'old', 'B.'),
      text('A.', theirs, 'B.'),
      text('A.', mine, 'B.'),
    );
    expect(take('both')).toBe(text('A.', theirs, mine, 'B.'));
  });

  it('keeps rows of a table and sources together, and a new table apart from the lines above', () => {
    const table = (...rows: string[]) => ['| A | B |', '| - | - |', ...rows].join('\n');
    const old = table('| 1 | 2 |');
    expect(conflict(old, table('| 3 | 4 |'), table('| 5 | 6 |')).take('both')).toBe(
      table('| 3 | 4 |', '| 5 | 6 |'),
    );
    expect(conflict('x[^a]', 'x[^a]\n[^a]: A', 'x[^a]\n[^b]: B').take('both')).toBe(
      'x[^a]\n[^a]: A\n[^b]: B',
    );
    expect(conflict('a\nb', `${old}\nb`, 'a\n| C | D | E |\n| - | - | - |').take('both')).toBe(
      `${old}\n\n| C | D | E |\n| - | - | - |`,
    );
  });

  // The place of an added block was outside the text or inside another change of the same person.
  it.each([
    [
      '\n\n- a\n\nx\n- a\n- b',
      '\n\n- a\n- a\nx\n\n- a\n- b\nx',
      '\nx\n\n\nx\n\n- a\n\nx\n\n- a\n- b\n',
      '\nx\n\n\nx\n\n- a\n- a\nx\n\n- a\n- b\nx\n',
    ],
    [
      '- a\n\nEnd.\nTail.',
      '\n- a\n\n- a\n\nEnd.\nTail.',
      '- a\n\nEnd.\nTail!',
      '\n- a\n\n- a\n\nEnd.\nTail!',
    ],
  ])('doesn’t repeat lines if blocks repeat', (base, theirs, mine, merged) => {
    expect(clean(base, theirs, mine)).toBe(merged);
  });

  it('gives each side its own text if it can choose everywhere', () => {
    const [theirs, mine] = ['x\n\nx\nx\n\n- a\n- b', 'x\n\n- b\n- a'];
    const merge = mergeText('\n- a', theirs, mine);
    const all = Object.fromEntries(conflictsOf(merge).map(({ id }) => [id, 'theirs' as const]));
    expect(textOf(merge, all)).toBe(theirs);
  });

  it('merges small changes at both ends of a long page', () => {
    const lines = Array.from({ length: 1200 }, (_, i) => (i % 2 ? '' : `Line ${i}.`));
    const edited = (...places: number[]) =>
      lines.map((line, i) => (places.includes(i) ? `${line} Changed.` : line)).join('\n');
    expect(clean(lines.join('\n'), edited(0, 1198), edited(600))).toBe(edited(0, 600, 1198));
  });

  it('takes no line of code for a heading', () => {
    const page = (word: string) => text('# Trees', '```sh\n# a comment\n```', word);
    expect(conflict(page('Old.'), page('A.'), page('B.')).section).toBe('Trees');
    const open = (word: string) => text('~~~\n# code\n~~~~', '## Elms ##', word);
    expect(conflict(open('Old.'), open('A.'), open('B.')).section).toBe('Elms');
  });

  it('takes the same change of both once', () => {
    expect(clean('a\nb\nc\nd', 'A\nb\nc\nd', 'A\nb\nc\nD')).toBe('A\nb\nc\nD');
  });

  it('merges the end of the text, and reads Windows line ends', () => {
    expect(clean('a\nb\nc', 'a\nb\nc\n', 'A\nb\nc')).toBe('A\nb\nc\n');
    expect(clean('a\nb\nc\n', 'A\nb\nc\n', 'a\nb\nc')).toBe('A\nb\nc');
    expect(clean('a\r\nb\r\nc', 'A\nb\nc', 'a\nb\r\nC')).toBe('A\nb\nC');
    expect(clean('a', '', 'a')).toBe('');
  });

  it('asks about everything if both wrote a page from nothing', () => {
    const { before, take } = conflict('', 'Theirs.', 'Mine.');
    expect(before).toEqual([]);
    expect(take('both')).toBe('Theirs.\n\nMine.');
  });

  it('gives two conflicts with the same lines an id each, and needs an answer to both', () => {
    const page = (word: string) => text(word, 'Between.', word);
    const merge = mergeText(page('Old.'), page('Theirs.'), page('Mine.'));
    const [first, second] = conflictsOf(merge);
    expect(first?.id).not.toBe(second?.id);
    expect(textOf(merge, { [first!.id]: 'mine' })).toBeNull();
    expect(textOf(merge, { [first!.id]: 'mine', [second!.id]: 'theirs' })).toBe(
      text('Mine.', 'Between.', 'Theirs.'),
    );
    // An answer doesn't fit a question with other words.
    const later = mergeText(page('Old.'), page('Newer.'), page('Mine.'));
    expect(conflictsOf(later).map(({ id }) => id)).not.toContain(first?.id);
  });
});

describe('mergeText with references', () => {
  const base = text('One.[^1]', 'Two.', 'Three.', '[^1]: First.');

  it('gives mine a new name if both added the same one for another source', () => {
    const theirs = text('One.[^1]', 'Two.[^2]', 'Three.', '[^1]: First.', '[^2]: Theirs.');
    const mine = text('One.[^1]', 'Two.', 'Three.[^2] Again.[^2]', '[^1]: First.', '[^2]: Mine.');
    const merge = mergeText(base, theirs, mine);
    expect(merge.renamed).toEqual([{ from: '2', to: '3' }]);
    const [both] = conflictsOf(merge);
    expect(textOf(merge, { [both!.id]: 'both' })).toBe(
      text(
        'One.[^1]',
        'Two.[^2]',
        'Three.[^3] Again.[^3]',
        '[^1]: First.',
        '[^2]: Theirs.',
        '[^3]: Mine.',
      ),
    );
  });

  it('keeps the name if both added the same source, and never touches code', () => {
    const theirs = text('One.[^1]', 'Two.[^book]', 'Three.', '[^1]: First.', '[^book]: A book.');
    const mine = text('One.[^1] And[^book]', 'Two.', 'Three.', '[^1]: First.', '[^book]: A book.');
    expect(clean(base, theirs, mine)).toBe(theirs.replace('One.[^1]', 'One.[^1] And[^book]'));

    const other = mine.replace('A book.', 'Another book.').replace('Three.', 'Three. `[^book]`');
    const merge = mergeText(base, theirs, other);
    expect(merge.renamed).toEqual([{ from: 'book', to: 'book-2' }]);
    const words = JSON.stringify(merge.parts);
    expect(words).toContain('And[^book-2]');
    expect(words).toContain('`[^book]`');
  });

  it('keeps my reference apart if only their text defines its name', () => {
    const theirs = text('One.[^1]', 'Two.[^2]', 'Three.', '[^1]: First.', '[^2]: Theirs.');
    const mine = base.replace('One.', 'One more.[^2]');
    expect(mergeText(base, theirs, mine).renamed).toEqual([{ from: '2', to: '3' }]);
  });

  it.each([
    ['changed', base.replace('First.', 'Another source.')],
    ['removed', text('One.', 'Two.', 'Three.')],
  ])('asks if one side %s the source that new text of the other one uses', (_, changed) => {
    const uses = base.replace('Two.', 'Two.[^1]');
    for (const [theirs, mine] of [
      [changed, uses],
      [uses, changed],
    ] as const) {
      const { isReference, before, both } = conflict(base, theirs, mine);
      expect([isReference, both]).toEqual([true, null]);
      expect(before.join()).toContain('[^1]: First.');
    }
    // Without a new use there is nothing to ask.
    const typo = base.replace('First.', 'First one.');
    expect(clean(base, typo, base.replace('Two.', 'Two!'))).toContain('First one.');
  });

  it('asks about the whole text if a source would hide behind another one', () => {
    // The text refers to a source that nobody named. Each side adds one, in another place.
    const open = text('One.[^1]', 'Two.', 'Three.', 'Four.');
    const { before, both } = conflict(
      open,
      text('One.[^1]', '[^1]: Theirs.', 'Two.', 'Three.', 'Four.'),
      text('One.[^1]', 'Two.', 'Three.', '[^1]: Mine.', 'Four.'),
    );
    expect(before).toEqual(splitLines(open));
    expect(both).toBeNull();
  });

  it('names the references that lose their source with a choice', () => {
    const theirs = text('One.[^1][^2]', 'Two.', 'Three.', '[^1]: First.', '[^2]: Theirs.');
    const mine = text('One.[^1]', 'Two.', 'Three.[^3]', '[^1]: First.', '[^3]: Mine.');
    const merge = mergeText(base, theirs, mine);
    const [one] = conflictsOf(merge);
    const doubts = (choice: MergeChoice) => referenceDoubts(merge, { [one!.id]: choice });
    expect(doubts('mine')).toEqual({ lost: ['2'], unclear: [] });
    expect(doubts('theirs')).toEqual({ lost: ['3'], unclear: [] });
    expect(doubts('both')).toEqual({ lost: [], unclear: [] });
    // Nobody named a source for this one.
    const open = mergeText('a\n\nb', 'A[^9]\n\nb', 'a!\n\nb');
    const [other] = conflictsOf(open);
    expect(referenceDoubts(open, { [other!.id]: 'theirs' })).toEqual({ lost: [], unclear: [] });
  });

  it('names a reference in a changed line whose source a choice leaves out', () => {
    const merge = mergeText(
      text('Old claim.[^3]', 'Two.', 'Three.'),
      text('Old claim.[^3]', 'Two.', 'Three!'),
      text('New claim.[^3]', 'Two.', 'Three?', '[^3]: Mine.'),
    );
    const [one] = conflictsOf(merge);
    expect(referenceDoubts(merge, { [one!.id]: 'theirs' })).toEqual({ lost: ['3'], unclear: [] });
  });

  it('asks about the whole text if a source would hide, also next to another conflict', () => {
    const open = text('Intro.', 'Claim.[^1]', 'Middle.', 'End.');
    const theirs = text('Intro A.', 'Claim.[^1]', '[^1]: Source A.', 'Middle.', 'End.');
    const mine = text('Intro B.', 'Claim.[^1]', 'Middle.', 'End.', '[^1]: Source B.');
    const one = conflict(open, theirs, mine);
    expect(one.before).toEqual(splitLines(open));
    expect([one.take('theirs'), one.take('mine')]).toEqual([theirs, mine]);
  });

  it('names a reference that has two sources only with this mix of choices', () => {
    const open = text('One.[^1]', 'Two.', 'Three.', 'Four.');
    const merge = mergeText(
      open,
      text('One.[^1]', 'Two!', '[^1]: Theirs.', 'Three.', 'Four!'),
      text('One.[^1]', 'Two?', 'Three.', 'Four?', '[^1]: Mine.'),
    );
    const [first, second] = conflictsOf(merge).map(({ id }) => id) as [string, string];
    expect(conflictsOf(merge)).toHaveLength(2);
    // The form doesn't offer both versions, because that is such a mix.
    expect(conflictsOf(merge).map(({ both }) => both)).toEqual([null, null]);
    const doubts = (a: MergeChoice, b: MergeChoice) =>
      referenceDoubts(merge, { [first]: a, [second]: b });
    expect(doubts('theirs', 'mine')).toEqual({ lost: [], unclear: ['1'] });
    expect(doubts('theirs', 'theirs')).toEqual({ lost: [], unclear: [] });
    expect(doubts('mine', 'mine')).toEqual({ lost: [], unclear: [] });
  });

  it('asks if a link of one side would become a reference of the other one', () => {
    const plain = text('See [Elm](/elm).', 'Two.', 'Three.');
    const theirs = text('See [Elm](/elm).', 'Two.', 'Three.[^2]', '[^2]: Theirs.');
    const mine = text('See [^2](/elm).', 'Two.', 'Three.');
    expect(conflict(plain, theirs, mine).before).toEqual(splitLines(plain));
    expect(conflict(plain, mine, theirs).before).toEqual(splitLines(plain));
  });

  it('asks if the source of a new reference is in a block of code now', () => {
    const fenced = base.replace('[^1]: First.', '```\n[^1]: First.\n```');
    const uses = base.replace('Two.', 'Two.[^1]');
    conflict(base, fenced, uses);
    conflict(base, uses, fenced);
    // The same next to another conflict.
    const head = (one: string, words: string) => text(words, one);
    conflict(head(base, 'A'), head(fenced, 'B'), head(uses, 'C'));
  });

  it('gives a new number that nobody uses, also a long one', () => {
    const merge = mergeText(
      'One.\n\nTwo.\n\n`[^1000000]`',
      'One.[^999999]\n\nTwo.\n\n`[^1000000]`\n\n[^999999]: Theirs.',
      'One.\n\nTwo.[^999999]\n\n`[^1000000]`\n\n[^999999]: Mine.',
    );
    expect(merge.renamed).toEqual([{ from: '999999', to: '1000001' }]);
  });

  it('never offers both versions of one source', () => {
    const { both } = conflict(
      base,
      base.replace('First.', 'Theirs.'),
      base.replace('First.', 'Mine.'),
    );
    expect(both).toBeNull();
  });

  it('merges a long text with many references quickly', () => {
    const long = (word: string, source: string) =>
      Array.from({ length: 600 }, (_, i) => `${word} ${i}[^${i}]`).join('\n\n') +
      `\n\n${Array.from({ length: 600 }, (_, i) => `[^${i}]: ${source} ${i}`).join('\n')}`;
    const started = performance.now();
    const merge = mergeText('Start.', long('Theirs', 'A'), long('Mine', 'B'));
    expect(merge.renamed).toHaveLength(600);
    expect(performance.now() - started).toBeLessThan(15_000);
  }, 30_000);
});

/** Numbers from 0 to 1, always the same ones for a seed (mulberry32). */
function randomNumbers(seed: number): () => number {
  let state = seed;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// Many random texts, from few different lines, so that lines repeat and changes meet. A failure names
// the seed, and a seed always gives the same texts. To run others, from packages/core:
//   MERGE_SEEDS=5000-25000 pnpm exec vitest run test/text-merge.test.ts
const [FIRST_SEED = 0, LAST_SEED = 600] = (
  (globalThis as { process?: { env: Record<string, string | undefined> } }).process?.env
    .MERGE_SEEDS ?? '0-600'
)
  .split('-')
  .map(Number);
/** Coverage and a busy machine make these slow. */
const TIMEOUT = Math.max(60_000, (LAST_SEED - FIRST_SEED) * 100);

describe('mergeText with random texts', { timeout: TIMEOUT }, () => {
  const ALL_LINES = ['', '', 'a', 'b', 'c', '- item', '# Head'];

  function texts(seed: number, { references = false, repeats = false } = {}) {
    const random = randomNumbers(seed);
    const LINES = repeats ? ['', 'a', 'a', '- b'] : ALL_LINES;
    const pick = <T>(list: readonly T[]) => list[Math.floor(random() * list.length)] as T;
    const some = () => Array.from({ length: Math.floor(random() * 12) }, () => pick(LINES));
    let n = 0;
    const edited = (base: readonly string[], who: string) => {
      const lines = [...base];
      const sources: string[] = [];
      for (let i = Math.floor(random() * 4); i > 0; i--) {
        const at = Math.floor(random() * (lines.length + 1));
        const added = Array.from({ length: Math.floor(random() * 3) }, () => {
          if (repeats) return pick(LINES);
          if (!references || random() < 0.5) return random() < 0.5 ? pick(LINES) : `${who}${++n}`;
          // Things that look like a reference in one text and are one in another.
          if (random() < 0.1) return pick(['[^2](/elm)', '```', '[^1]', '`[^3]`']);
          // Each claim has a source with the same number, and both sides choose from the same names.
          const label = pick(['1', '2', '3', 'book']);
          if ([...lines, ...sources].some((line) => line.includes(`[^${label}]`))) return '';
          sources.push(`[^${label}]: source ${++n}.`);
          return `claim ${n}[^${label}]`;
        });
        lines.splice(at, Math.floor(random() * 3), ...added);
        lines.push(...sources.splice(0).flatMap((source) => ['', source]));
      }
      return lines.join('\n') + (random() < 0.2 ? '\n' : '');
    };
    // With references, some are in the text that both start from.
    const base = references ? edited(some(), 'B').split('\n') : some();
    return { base: base.join('\n'), theirs: edited(base, 'T'), mine: edited(base, 'M') };
  }

  const everyLine = (merge: TextMerge) =>
    merge.parts.flatMap(({ lines, conflict }) => lines ?? [...conflict.theirs, ...conflict.mine]);
  const count = (lines: readonly string[], line: string) => lines.filter((l) => l === line).length;

  const SEEDS = Array.from({ length: LAST_SEED - FIRST_SEED }, (_, i) => FIRST_SEED + i);

  it('returns the other side if one side changed nothing, and the text that both have', () => {
    for (const seed of SEEDS) {
      const { base, theirs, mine } = texts(seed);
      expect(clean(base, theirs, base), `seed ${seed}`).toBe(theirs);
      expect(clean(base, base, mine), `seed ${seed}`).toBe(mine);
      expect(clean(base, mine, mine), `seed ${seed}`).toBe(mine);
    }
  });

  it('gives the same result or the same conflicts if the sides swap', () => {
    for (const seed of SEEDS) {
      const { base, theirs, mine } = texts(seed);
      const one = mergeText(base, theirs, mine);
      const other = mergeText(base, mine, theirs);
      // Only the new names depend on the side.
      if (one.renamed.length || other.renamed.length) {
        expect(one.renamed.map(({ from }) => from)).toEqual(
          expect.arrayContaining(other.renamed.map(({ from }) => from)),
        );
        continue;
      }
      const swapped = other.parts.map(({ lines, conflict }) =>
        lines ? lines : { before: conflict.before, theirs: conflict.mine, mine: conflict.theirs },
      );
      const plain = one.parts.map(({ lines, conflict }) =>
        lines ? lines : { before: conflict.before, theirs: conflict.theirs, mine: conflict.mine },
      );
      expect(plain, `seed ${seed}`).toEqual(swapped);
      expect(one.endsWithNewline).toBe(other.endsWithNewline);
    }
  });

  it('has each line of the three texts in one part, and takes each change once', () => {
    let changed = 0;
    for (const seed of SEEDS)
      for (const { base, theirs, mine } of [texts(seed), texts(seed, { repeats: true })]) {
        const { parts } = mergeText(base, theirs, mine);
        const versions = parts.map((part) => part.conflict ?? part);
        const all = (version: 'before' | 'theirs' | 'mine') => versions.flatMap((v) => v[version]);
        // So no part is outside the text, and none has a line of another one.
        expect(all('before'), `seed ${seed}`).toEqual(splitLines(base));
        expect(all('theirs'), `seed ${seed}`).toEqual(splitLines(theirs));
        expect(all('mine'), `seed ${seed}`).toEqual(splitLines(mine));
        for (const { lines, conflict, ...versions } of parts) {
          if (conflict) continue;
          const { before, theirs, mine } = versions as Record<string, readonly string[]>;
          const isUnchanged = (side?: readonly string[]) =>
            JSON.stringify(side) === JSON.stringify(before);
          if (!isUnchanged(lines)) changed++;
          // Changes of both sides in one part are the same change.
          if (!isUnchanged(theirs) && !isUnchanged(mine)) expect(theirs).toEqual(mine);
          expect(lines, `seed ${seed}`).toEqual(isUnchanged(theirs) ? mine : theirs);
        }
      }
    expect(changed).toBeGreaterThan(SEEDS.length / 2);
  });

  it('has every line that someone added in the result or in a conflict', () => {
    let conflicts = 0;
    for (const seed of SEEDS) {
      const { base, theirs, mine } = texts(seed);
      const merge = mergeText(base, theirs, mine);
      conflicts += conflictsOf(merge).length ? 1 : 0;
      const all = everyLine(merge);
      for (const line of [...splitLines(theirs), ...splitLines(mine)]) {
        if (!/^[TM]\d/.test(line)) continue;
        expect(all, `seed ${seed}`).toContain(line);
      }
      // So is a line that nobody removed.
      const kept = (line: string) => [theirs, mine].every((t) => splitLines(t).includes(line));
      for (const line of splitLines(base))
        if (count(splitLines(base), line) === 1 && kept(line))
          expect(all, `seed ${seed}`).toContain(line);
    }
    // Otherwise the test says little about one of the two cases.
    expect(conflicts).toBeGreaterThan(SEEDS.length / 4);
    expect(conflicts).toBeLessThan((SEEDS.length * 3) / 4);
  });

  it('gives each side what it wrote for its choice, and both for both', () => {
    for (const seed of SEEDS) {
      const { base, theirs, mine } = texts(seed);
      const merge = mergeText(base, theirs, mine);
      const all = (choice: MergeChoice) =>
        Object.fromEntries(
          conflictsOf(merge).map((c) => [c.id, c[choice] ? choice : ('mine' as const)]),
        );
      const added = (side: string) => splitLines(side).filter((line) => /^[TM]\d/.test(line));
      expect(splitLines(textOf(merge, all('theirs')) ?? '')).toEqual(
        expect.arrayContaining(added(theirs)),
      );
      expect(splitLines(textOf(merge, all('mine')) ?? '')).toEqual(
        expect.arrayContaining(added(mine)),
      );
      if (conflictsOf(merge).every((c) => c.both))
        expect(splitLines(textOf(merge, all('both')) ?? ''), `seed ${seed}`).toEqual(
          expect.arrayContaining([...added(theirs), ...added(mine)]),
        );
    }
  });

  it('gives the same result with and without the parser', () => {
    // A backslash anywhere means that the references have to be read with the parser.
    const read = (one: string) => `\\*Start.\n\n${one}`;
    for (const seed of SEEDS) {
      const { base, theirs, mine } = texts(seed, { references: true });
      const merge = mergeText(base, theirs, mine);
      const slow = mergeText(read(base), read(theirs), read(mine));
      expect(conflictsOf(merge).length, `seed ${seed}`).toBe(conflictsOf(slow).length);
      for (const pick of ['theirs', 'mine'] as const) {
        const choose = (one: TextMerge) =>
          textOf(one, Object.fromEntries(conflictsOf(one).map((c) => [c.id, pick])))?.trimEnd();
        // The line above an empty text ends with a line break, so those at the end don't count.
        expect(read(choose(merge) ?? '').trimEnd(), `seed ${seed} ${pick}`).toBe(choose(slow));
      }
    }
  });

  it('keeps each claim with its own source, or says that it doesn’t', () => {
    let merged = 0;
    let named = 0;
    for (const seed of SEEDS) {
      const { base, theirs, mine } = texts(seed, { references: true });
      const merge = mergeText(base, theirs, mine);
      const random = randomNumbers(seed);
      for (const pick of ['both', 'mine', 'theirs', 'any'] as const) {
        const choices = Object.fromEntries(
          conflictsOf(merge).map((c) => {
            const wanted = pick === 'any' ? (random() < 0.5 ? 'mine' : 'theirs') : pick;
            return [c.id, c[wanted] ? wanted : ('mine' as const)];
          }),
        );
        const result = textOf(merge, choices) ?? '';
        const { lost, unclear } = referenceDoubts(merge, choices);
        // Without a choice, there is never a doubt.
        if (!conflictsOf(merge).length) expect([lost, unclear], `seed ${seed}`).toEqual([[], []]);
        named += lost.length + unclear.length;
        const { references, definitions } = footnotesIn(result);
        for (const { id, label, start, end } of references) {
          const claim = /claim (\d+)$/.exec(result.slice(0, start))?.[1];
          if (claim === undefined || [...lost, ...unclear].includes(label)) continue;
          const definition = definitions.find((d) => d.id === id);
          const words = definition && result.slice(definition.start, definition.end);
          if (words?.includes(`source ${claim}.`)) {
            merged++;
            continue;
          }
          // Then it had another source or none in one of the two texts already.
          const isWrongIn = (own: string) => {
            const before = footnotesIn(own);
            const mark = before.references.find((r) =>
              own.slice(0, r.start).endsWith(`claim ${claim}`),
            );
            const source = before.definitions.find((d) => d.id === mark?.id);
            return !source || !own.slice(source.start, source.end).includes(`source ${claim}.`);
          };
          expect(
            [theirs, mine].filter((side) => side.includes(`claim ${claim}[`)).some(isWrongIn),
            `seed ${seed} ${pick}: ${result.slice(start, end)}`,
          ).toBe(true);
        }
      }
    }
    expect(merged).toBeGreaterThan(SEEDS.length / 4);
    // Otherwise the test doesn't say if the names are right.
    expect(named).toBeGreaterThan(0);
  });
});
