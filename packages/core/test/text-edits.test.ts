import { describe, expect, it } from 'vitest';
import { applyEdits, linkTargetProblem, listLineBreak, pageTarget } from '../src/text-edits.js';

/** The text after a line break at `|`, or null if it's a normal one. */
function enter(marked: string): string | null {
  const caret = marked.indexOf('|');
  const text = marked.slice(0, caret) + marked.slice(caret + 1);
  const edit = listLineBreak(text, caret);
  if (!edit) return null;
  const result = applyEdits(text, [edit]);
  const at = edit.start + edit.text.length;
  return `${result.slice(0, at)}|${result.slice(at)}`;
}

describe('a line break in a list', () => {
  it.each<[string, string | null]>([
    ['- one|', '- one\n- |'],
    ['* one|\n* three', '* one\n* |\n* three'],
    ['  + one|', '  + one\n  + |'],
    ['9. one|', '9. one\n10. |'],
    ['1) one|', '1) one\n2) |'],
    ['- [x] done|', '- [x] done\n- [ ] |'],
    ['- one| two', '- one\n- | two'],
    ['- one\r\n- two|', '- one\r\n- two\r\n- |'],
    ['- one\n- |', '- one\n\n|'],
    ['1. one\n2. |\n\nAfter', '1. one\n\n|\n\nAfter'],
    ['- |', '|'],
    ['words|', null],
    ['-|', null],
    ['|- one', null],
    ['- - -|', null],
    ['* * *|', null],
    ['```\n- one|\n```', null],
    ['-40 degrees|', null],
    ['The flood happened in\n1951. It reached the bridge.|', null],
    ['999999999. one|', '999999999. one\n999999999. |'],
  ])('in %j', (before, after) => expect(enter(before)).toBe(after));
});

describe('the page that a link names', () => {
  it.each([
    'Elm Park',
    'Nobody wrote this',
    'areas/old-town',
    'Types/Park',
    'Elm Park#History',
    'areas/old-town#Bars/Pubs',
    '#History',
  ])('can be “%s”', (target) => expect(linkTargetProblem(target)).toBeNull());

  it.each<[string, string]>([
    ['  ', 'which page'],
    ['[]|', 'which page'],
    ['https://anytown.example/elm-park', 'web address'],
    ['Search', 'No page can have this name'],
    ['?!', 'No page can have this name'],
    ['tags/', 'No page can have this name'],
    ['Search#History', 'No page can have this name'],
  ])('can’t be “%s”', (target, words) => expect(linkTargetProblem(target)).toContain(words));

  it('is the title, or the slug if the title leads elsewhere', () => {
    expect(pageTarget('Lucky’s Diner', 'luckys-diner')).toEqual({
      target: 'Lucky’s Diner',
      words: '',
    });
    expect(pageTarget('The Bijou', 'bijou')).toEqual({ target: 'bijou', words: 'The Bijou' });
    expect(pageTarget('A [sic] page', 'a-sic-page')).toEqual({
      target: 'a-sic-page',
      words: 'A [sic] page',
    });
    expect(pageTarget('#1 Diner', '1-diner')).toEqual({ target: '1-diner', words: '#1 Diner' });
    // This title would name a section of another page.
    expect(pageTarget('Trail#A', 'trail-a')).toEqual({ target: 'trail-a', words: 'Trail#A' });
  });
});
