import { describe, expect, it } from 'vitest';
import { diffHunks, diffLines, hasChanges, splitLines } from '../src/index.js';

const kinds = (before: string, after: string) =>
  diffLines(before, after).map((l) => `${l.kind[0]}${l.text}`);

describe('splitLines', () => {
  it('splits on any line end and ignores a final newline', () => {
    expect(splitLines('')).toEqual([]);
    expect(splitLines('a\r\nb\rc\n')).toEqual(['a', 'b', 'c']);
    expect(splitLines('a\n\n')).toEqual(['a', '']);
  });
});

describe('diffLines', () => {
  it('marks every line of identical texts as unchanged', () => {
    expect(kinds('a\nb\n', 'a\nb\n')).toEqual(['sa', 'sb']);
    expect(hasChanges(diffLines('a', 'a'))).toBe(false);
  });

  it('finds a changed line in the middle', () => {
    expect(kinds('a\nb\nc\n', 'a\nB\nc\n')).toEqual(['sa', 'rb', 'aB', 'sc']);
  });

  it('handles additions and removals at either end', () => {
    expect(kinds('b\n', 'a\nb\nc\n')).toEqual(['aa', 'sb', 'ac']);
    expect(kinds('a\nb\nc\n', 'b\n')).toEqual(['ra', 'sb', 'rc']);
    expect(kinds('', 'a\n')).toEqual(['aa']);
    expect(kinds('a\n', '')).toEqual(['ra']);
  });

  it('keeps the longest run of common lines', () => {
    expect(kinds('x\na\nb\ny\nc\n', 'a\nz\nb\nc\nw\n')).toEqual([
      'rx',
      'sa',
      'az',
      'sb',
      'ry',
      'sc',
      'aw',
    ]);
  });

  it('treats line ends alike', () => {
    expect(hasChanges(diffLines('a\r\nb\r\n', 'a\nb\n'))).toBe(false);
  });

  it('splits a large change at lines that both texts have once', () => {
    const lines = Array.from({ length: 1501 }, (_, i) => (i % 3 ? '' : `line ${i}`));
    const after = ['new', ...lines.slice(1, 900), 'line 1200', ...lines.slice(900, -1), 'end'];
    const diff = diffLines(lines.join('\n'), after.join('\n'));
    const side = (kind: string) => diff.filter((l) => l.kind !== kind).map((l) => l.text);
    expect(side('added')).toEqual(lines);
    expect(side('removed')).toEqual(after);
    expect(diff.filter((l) => l.kind !== 'same').length).toBeLessThan(10);
  });

  it('falls back to remove-then-add for very large changes', () => {
    const a = Array.from({ length: 1001 }, (_, i) => `a${i}`).join('\n');
    const b = Array.from({ length: 1001 }, (_, i) => `b${i}`).join('\n');
    const lines = diffLines(a, b);
    expect(lines).toHaveLength(2002);
    expect(lines[0]).toEqual({ kind: 'removed', text: 'a0' });
    expect(lines[1001]).toEqual({ kind: 'added', text: 'b0' });
  });
});

describe('diffHunks', () => {
  const numbered = (n: number) => Array.from({ length: n }, (_, i) => `line ${i + 1}`);

  it('returns no hunks when nothing changed', () => {
    expect(diffHunks(diffLines('a\nb', 'a\nb'))).toEqual([]);
  });

  it('shows each change with three lines of context and its line numbers', () => {
    const before = numbered(20);
    const after = [...before];
    after[9] = 'changed';
    const [hunk, ...rest] = diffHunks(diffLines(before.join('\n'), after.join('\n')));
    expect(rest).toEqual([]);
    expect(hunk?.oldStart).toBe(7);
    expect(hunk?.newStart).toBe(7);
    expect(hunk?.lines.map((l) => l.text)).toEqual([
      'line 7',
      'line 8',
      'line 9',
      'line 10',
      'changed',
      'line 11',
      'line 12',
      'line 13',
    ]);
  });

  it('merges nearby changes and splits distant ones', () => {
    const before = numbered(40);
    const near = [...before];
    near[5] = 'x';
    near[11] = 'y';
    expect(diffHunks(diffLines(before.join('\n'), near.join('\n')))).toHaveLength(1);

    const far = [...before];
    far[5] = 'x';
    far[30] = 'y';
    const hunks = diffHunks(diffLines(before.join('\n'), far.join('\n')));
    expect(hunks).toHaveLength(2);
    expect(hunks[1]?.oldStart).toBe(28);
  });

  it('counts line numbers separately for the old and the new text', () => {
    const before = numbered(20).join('\n');
    const after = ['new 1', 'new 2', ...numbered(20)];
    after[17] = 'changed';
    const hunks = diffHunks(diffLines(before, after.join('\n')), 1);
    expect(hunks.map((h) => [h.oldStart, h.newStart])).toEqual([
      [1, 1],
      [15, 17],
    ]);
  });
});
