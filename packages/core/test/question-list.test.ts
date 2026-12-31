import { describe, expect, it } from 'vitest';
import type { ContentPage } from '../src/index.js';
import { MAX_QUESTION_LENGTH, checkQuestionList, parseQuestionList } from '../src/index.js';
import { testConfig, testVocabulary } from '../src/testing/index.js';

const PAGES: ContentPage[] = [
  {
    slug: 'elm-park',
    source:
      '---\ntitle: Elm Park\ntype: topic\n---\n\nA park.\n\n## The pond\n\n## 1926\n\n## In [[areas/old-town]]\n',
  },
  { slug: 'areas/old-town', source: '---\ntitle: Old Town\ntype: description\n---\n\nOld.\n' },
];

const check = (source: string) =>
  checkQuestionList(parseQuestionList(source), PAGES, testConfig, testVocabulary);
/** Every problem as "line: message". */
const problems = (source: string) =>
  check(source).problems.map(({ line, message }) => `${line}: ${message}`);

describe('a list of questions', () => {
  it('gives the questions in the order of the file', () => {
    expect(
      check(`# What the research didn't answer
- page: elm-park
  type: missing
  section: The pond
  text: Who dug the pond?

- text: >
    Which house is the
    oldest one?
  type: source # nobody wrote it down
  page: areas/old-town
- { page: elm-park, type: wrong, section: 1926, text: "Is it: 6 # deep?" }
- { page: elm-park, type: memories, section: In Old Town, text: No }
`),
    ).toEqual({
      problems: [],
      ready: [
        {
          pageSlug: 'elm-park',
          details: { text: 'Who dug the pond?', type: 'missing', section: 'The pond' },
        },
        {
          pageSlug: 'areas/old-town',
          details: { text: 'Which house is the oldest one?', type: 'source', section: null },
        },
        {
          pageSlug: 'elm-park',
          details: { text: 'Is it: 6 # deep?', type: 'wrong', section: '1926' },
        },
        {
          pageSlug: 'elm-park',
          details: { text: 'No', type: 'memories', section: 'In Old Town' },
        },
      ],
    });
  });

  it('names every problem with its line, and gives no question then', () => {
    const list = `- page: elm-park
  type: missing
  text: Who dug the pond?
- page: elm-prak
  type: mising
  section: The pond
  text: What is it?
- page: elm-park
  type: source
  section: The lake
  text: ${'x'.repeat(MAX_QUESTION_LENGTH + 1)}
- type: wrong
  text: "  "
- page: elm-park
  text:
  txt: Who?
- page: elm-park
  type: wrong
  text: "Who dug  the pond?"
`;
    expect(problems(list)).toEqual([
      '4: no page has the slug "elm-prak": fix the slug or add the page',
      '5: there is no type "mising": use one of missing, source, wrong, memories',
      '10: the page "elm-park" has no section "The lake": write the heading as the page shows it, or leave the section out',
      '11: the text has 501 characters, and 500 fit: shorten it',
      '12: the question names no page: add the slug of one',
      '13: the question has no text: write what you want to know',
      '14: the question has no type: use one of missing, source, wrong, memories',
      '15: the question has no text: write what you want to know',
      '16: a question has no field "txt": use page, type, section, text',
      '19: line 3 asks the same about this page: remove one of the questions',
    ]);
    expect(check(list).ready).toEqual([]);
  });

  it('takes the same words about another page', () => {
    expect(
      problems(`- { page: elm-park, type: missing, text: Who? }
- { page: areas/old-town, type: missing, text: Who? }`),
    ).toEqual([]);
  });

  it('refuses a text that YAML would shorten without an error', () => {
    const question = (text: string) => `- page: elm-park\n  type: missing\n  text: ${text}\n`;
    expect(problems(question('Is house #4 old?'))).toEqual([
      '3: the text has a "#" after a space, and YAML leaves out the rest of the line: put the text in quotes',
    ]);
    expect(problems(question('&more is odd'))).toEqual([
      '3: the text starts with "&", which YAML leaves out: put all of it in quotes',
    ]);
    expect(problems(question('!Really odd'))).toEqual([
      expect.stringMatching(/^3: this isn't valid YAML \(Unresolved tag/),
    ]);
    const taken = ['3: the text starts with "!", which YAML leaves out: put all of it in quotes'];
    expect(problems(question('! Really?'))).toEqual(taken);
    expect(problems(question('!!str Really?'))).toEqual(taken);
    expect(problems(question('#4 is old'))).toEqual([
      '3: the text starts with "#", and YAML leaves out the rest of the line: put the text in quotes',
    ]);
    expect(problems(question('Is it\n    house #4?'))).toEqual([
      expect.stringMatching(/^3: the text has a "#" after a space/),
    ]);
    expect(problems(question('"Is house #4 old?" # it has a sign'))).toEqual([]);
    expect(problems(question('Is it house#4?\n  # A comment on a line of its own'))).toEqual([]);
  });

  it('refuses a section that YAML would leave out, so the question is not about the whole page', () => {
    const question = (section: string) =>
      `- page: elm-park\n  type: missing\n  text: Who?\n  section:${section}\n`;
    for (const section of [' #4', '   # The pond'])
      expect(problems(question(section)), section).toEqual([
        '4: the section starts with "#", and YAML leaves out the rest of the line: put the section in quotes',
      ]);
    expect(problems(question(' ! The pond'))).toEqual([
      '4: the section starts with "!", which YAML leaves out: put all of it in quotes',
    ]);
    // Nothing is lost here.
    expect(problems(question('\n  # A comment on a line of its own'))).toEqual([]);
    expect(problems(question(' The pond # a comment'))).toHaveLength(1);
  });

  it('reads dates and words that mean something in YAML as text', () => {
    const text = (value: string) =>
      check(`- page: elm-park\n  type: missing\n  text: ${value}\n`).ready[0]?.details.text;
    for (const value of ['2026-12-31', 'null', '~', 'true', '1.50'])
      expect(text(value)).toBe(value);
  });

  it('finds the same question twice, also with characters that nobody sees', () => {
    expect(
      problems(
        '- { page: elm-park, type: missing, text: "Who \u200e dug?" }\n- { page: elm-park, type: missing, text: Who dug? }\n',
      ),
    ).toEqual(['2: line 1 asks the same about this page: remove one of the questions']);
  });

  it('refuses a value that is no text, and reports it once', () => {
    expect(
      problems('- page: [elm-park]\n  type: { a: b }\n  section: [x]\n  text: [Who?]\n'),
    ).toEqual([
      '1: the page must be plain text: put it in quotes',
      '2: the type must be plain text: put it in quotes',
      '3: the section must be plain text: put it in quotes',
      '4: the text must be plain text: put it in quotes',
    ]);
  });

  it('gives only the problems of the file if it isn’t valid YAML', () => {
    expect(problems('- page: nowhere\n- page: elm-park\n  text: Who dug it: Ann?\n')).toEqual([
      "3: this isn't valid YAML (Nested mappings are not allowed in compact mappings): put a text in quotes if it has a colon or starts with a symbol",
    ]);
    expect(problems('---\n- page: a\n---\n- page: b\n')).toEqual([
      expect.stringMatching(/^3: this isn't valid YAML/),
    ]);
    expect(problems('- page: elm-park\n  page: elm-park\n')).toEqual([
      expect.stringMatching(/^2: this isn't valid YAML \(Map keys must be unique/),
    ]);
  });

  it('refuses a file that holds something else', () => {
    for (const source of ['', '# Nothing yet\n', 'page: elm-park\n', 'Who dug the pond?', '[]'])
      expect(problems(source), source).toEqual([
        '1: the file must be a list of questions: start each with "- "',
      ]);
    expect(problems('- *foo\n')).toEqual([
      '1: a question needs the fields page, type, section, text',
    ]);
    expect(problems('- Who dug the pond?\n-\n')).toEqual([
      '1: a question needs the fields page, type, section, text',
      '2: a question needs the fields page, type, section, text',
    ]);
  });
});
