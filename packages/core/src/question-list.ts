import type { Node, Pair, YAMLMap } from 'yaml';
import { isMap, isScalar, isSeq, LineCounter, parseDocument, Scalar } from 'yaml';
import type { GazetteerConfig } from './config.js';
import type { ContentPage } from './content-check.js';
import { oneLine } from './one-line.js';
import { sectionsOfSource } from './page-sections.js';
import type { QuestionDetails, QuestionProblem } from './questions.js';
import { checkQuestion, MAX_QUESTION_LENGTH, QUESTION_TYPES } from './questions.js';
import type { Vocabulary } from './vocabulary.js';

/**
 * A list of questions that an instance imports (decision 0027): a YAML file, because people who
 * write pages for an instance know YAML from the frontmatter.
 *
 *     - page: elm-park
 *       type: missing
 *       section: The pond
 *       text: Who dug the pond?
 */

const FIELDS = ['page', 'type', 'section', 'text'] as const;
type Field = (typeof FIELDS)[number];

const isField = (key: string): key is Field => (FIELDS as readonly string[]).includes(key);

export interface QuestionListProblem {
  /** The line in the file, counted from 1. */
  line: number;
  /** What is wrong and how to fix it. */
  message: string;
}

/**
 * A question as the file has it. A field that is missing is empty. One that can't be read is null,
 * and `problems` of the list says why.
 */
export interface ListedQuestion extends Record<Field, string | null> {
  /** The line of each field, or of the question if the field is missing. */
  lines: Record<Field, number>;
}

export interface QuestionList {
  questions: ListedQuestion[];
  /** What is wrong with the file itself. `checkQuestionList` finds the rest. */
  problems: QuestionListProblem[];
}

/** A question that can go on the site. */
export interface ReadyQuestion {
  pageSlug: string;
  details: QuestionDetails;
}

/**
 * Reads the file. The text of each question is on one line afterwards, as the site stores it. A file
 * that isn't valid YAML gives only those problems, because the rest of it can't be trusted.
 */
export function parseQuestionList(source: string): QuestionList {
  const counter = new LineCounter();
  // With this schema every value is text, so a section can be named "1926" or "No".
  const document = parseDocument(source, {
    schema: 'failsafe',
    lineCounter: counter,
    prettyErrors: false,
  });
  const lineAt = (offset: number) => counter.linePos(offset).line;
  const failures = [...document.errors, ...document.warnings];
  if (failures.length)
    return {
      questions: [],
      problems: failures.map(({ message, pos }) => ({
        line: lineAt(pos[0]),
        message: `this isn't valid YAML (${message}): put a text in quotes if it has a colon or starts with a symbol`,
      })),
    };
  const { contents } = document;
  if (!isSeq<Node>(contents) || !contents.items.length)
    return {
      questions: [],
      problems: [
        { line: 1, message: 'the file must be a list of questions: start each with "- "' },
      ],
    };

  const problems: QuestionListProblem[] = [];
  const questions: ListedQuestion[] = [];
  for (const item of contents.items) {
    const line = lineAt(item.range?.[0] ?? 0);
    if (isMap(item)) questions.push(readQuestion(item, line, { source, lineAt, problems }));
    else problems.push({ line, message: `a question needs the fields ${FIELDS.join(', ')}` });
  }
  return { questions, problems };
}

interface Reader {
  source: string;
  lineAt: (offset: number) => number;
  problems: QuestionListProblem[];
}

function readQuestion(item: YAMLMap, itemLine: number, reader: Reader): ListedQuestion {
  const { lineAt, problems } = reader;
  const question: ListedQuestion = {
    page: '',
    type: '',
    section: '',
    text: '',
    lines: { page: itemLine, type: itemLine, section: itemLine, text: itemLine },
  };
  for (const { key, value } of item.items as Pair<Node, Node | null>[]) {
    const line = lineAt(key.range?.[0] ?? 0);
    const name = isScalar(key) ? String(key.value) : '';
    if (!isField(name)) {
      problems.push({
        line,
        message: `a question has no field "${name}": use ${FIELDS.join(', ')}`,
      });
      continue;
    }
    question.lines[name] = line;
    const problem = value && valueProblem(name, value, reader.source);
    if (problem) problems.push({ line, message: problem });
    if (problem) question[name] = null;
    else question[name] = isScalar(value) ? oneLine(String(value.value)) : '';
  }
  return question;
}

/** Why the value of a field can't be read as it was meant. */
function valueProblem(name: Field, value: Node, source: string): string | null {
  if (!isScalar(value)) return `the ${name} must be plain text: put it in quotes`;
  // YAML takes these parts of a text for something else and leaves them out without an error.
  const mark = value.anchor ? '&' : value.tag ? '!' : null;
  if (mark)
    return `the ${name} starts with "${mark}", which YAML leaves out: put all of it in quotes`;
  if (value.type !== Scalar.PLAIN) return null;
  const rest = source.slice(value.range?.[1]);
  if (value.value === '' && rest.startsWith('#'))
    return `the ${name} starts with "#", and YAML leaves out the rest of the line: put the ${name} in quotes`;
  // After a page or a type, it can only be a comment.
  const isWritten = name === 'text' || name === 'section';
  if (isWritten && /^[ \t]+#/.test(rest))
    return `the ${name} has a "#" after a space, and YAML leaves out the rest of the line: put the ${name} in quotes`;
  return null;
}

/**
 * Checks the questions of a list with the rules of the form (`checkQuestion`), against the pages
 * that they are about. `pages` can be the content folder of an instance or what the site has now.
 * Returns every problem of the list in the order of the file, and if there is none, the questions to
 * put on the site.
 */
export function checkQuestionList(
  { questions, problems: unreadable }: QuestionList,
  pages: readonly ContentPage[],
  config: GazetteerConfig,
  vocabulary: Vocabulary,
): { ready: ReadyQuestion[]; problems: QuestionListProblem[] } {
  const sources = new Map(pages.map(({ slug, source }) => [slug, source]));
  const sections = new Map<string, string[]>();
  const sectionsOf = (slug: string, source: string) => {
    const known = sections.get(slug) ?? sectionsOfSource(source, config, vocabulary);
    sections.set(slug, known);
    return known;
  };
  const problems = [...unreadable];
  const ready: ReadyQuestion[] = [];
  const firstLines = new Map<string, number>();
  for (const question of questions) {
    const { page, text, type, section, lines } = question;
    const report = (field: Field, message: string) =>
      problems.push({ line: lines[field], message });

    const source = sources.get(page ?? '');
    if (page === '') report('page', 'the question names no page: add the slug of one');
    else if (page !== null && source === undefined)
      report('page', `no page has the slug "${page}": fix the slug or add the page`);

    // The sections of a page that isn't there are unknown.
    const checked = checkQuestion(
      { text: text ?? '', type: type ?? '', section: source === undefined ? '' : (section ?? '') },
      page && source !== undefined && section ? sectionsOf(page, source) : [],
    );
    if (!checked.ok)
      for (const problem of checked.problems) {
        const field = FIELD_OF[problem];
        // Null has been reported already.
        if (question[field] !== null) report(field, inWords(problem, question));
      }

    if (page && text) {
      const key = JSON.stringify([page, text]);
      const first = firstLines.get(key);
      if (first === undefined) firstLines.set(key, lines.text);
      else
        report('text', `line ${first} asks the same about this page: remove one of the questions`);
    }
    if (page && checked.ok) ready.push({ pageSlug: page, details: checked.details });
  }
  problems.sort((a, b) => a.line - b.line);
  return { ready: problems.length ? [] : ready, problems };
}

const FIELD_OF: Record<QuestionProblem, Field> = {
  'no-text': 'text',
  'long-text': 'text',
  'unknown-type': 'type',
  'unknown-section': 'section',
};

function inWords(problem: QuestionProblem, { page, text, type, section }: ListedQuestion): string {
  const types = QUESTION_TYPES.join(', ');
  switch (problem) {
    case 'no-text':
      return 'the question has no text: write what you want to know';
    case 'long-text':
      return `the text has ${text?.length} characters, and ${MAX_QUESTION_LENGTH} fit: shorten it`;
    case 'unknown-type':
      return type
        ? `there is no type "${type}": use one of ${types}`
        : `the question has no type: use one of ${types}`;
    case 'unknown-section':
      return `the page "${page}" has no section "${section}": write the heading as the page shows it, or leave the section out`;
  }
}
