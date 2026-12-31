import type { Question } from '@local-gazetteer/core';
import {
  EMPTY_PAGE_FORM,
  QUESTION_STATUSES,
  QUESTION_TYPES,
  questionActions,
} from '@local-gazetteer/core';
import { describe, expect, it } from 'vitest';
import type { AppContext, EditorView, VocabularyContext } from '../src/index.js';
import {
  QUESTION_TYPE_LABELS,
  questionListPath,
  renderAccount,
  renderAskQuestion,
  renderEditor,
  renderHistory,
  renderHome,
  renderModeratedQuestion,
  renderModeratedQuestions,
  renderOwnQuestion,
  renderOwnQuestions,
  renderPage,
  renderQuestion,
  renderQuestions,
  renderReviewQueue,
} from '../src/index.js';
import { ctx as readingCtx, diner, ownAccount, question, summaries } from './fixtures.js';

const ctx: AppContext & VocabularyContext = {
  ...readingCtx,
  account: { displayName: 'Dot', canReview: false },
  csrfToken: 'token-1',
};
const reviewer: AppContext = { ...ctx, account: { displayName: 'Dot', canReview: true } };

/** The text as a template has to write it. */
const ESCAPED = 'Is the &lt;b&gt;clock&lt;/b&gt; *really* four minutes &amp; &quot;fast&quot;?';
const id = (n: number) => String(n).repeat(32);
const answeringEdit = { revisionId: 'rev-9', authorName: 'Sam', at: '2026-04-01T12:00:00.000Z' };
const NONE = { answers: [], edits: [] };
const view = { page: diner, bodyHtml: '', hasText: false, backlinks: [] };
const list = { questions: [question], page: 1, hasNext: false };

describe('the text of a question', () => {
  it('is escaped on every page that shows it', () => {
    const own = { ...ownAccount, questions: [question] };
    const pages = {
      page: renderPage(ctx, { ...view, questions: { questions: [question], total: 1 } }),
      list: renderQuestions(ctx, { ...list, filter: {} }),
      question: renderQuestion(ctx, question, NONE),
      account: renderAccount(ctx, own),
      own: renderOwnQuestion(ctx, question, NONE),
      ownList: renderOwnQuestions(ctx, list),
      queue: renderReviewQueue(reviewer, [], [], [question]),
      all: renderModeratedQuestions(reviewer, list),
      moderated: renderModeratedQuestion(reviewer, {
        question,
        actions: [],
        ...NONE,
        changes: [],
      }),
      editor: renderEditor(ctx, edit([question], [])),
    };
    for (const [name, html] of Object.entries(pages)) {
      expect(html, name).toContain(ESCAPED);
      expect(html, name).not.toContain('<b>clock');
      expect(html, name).not.toContain('<corner>');
      expect(html, name).not.toContain('<em>really');
    }
  });
});

describe('an imported question', () => {
  it('names no author, so nobody can choose a name that looks like it', () => {
    const imported = { ...question, authorId: 'system', authorName: 'System' };
    const view = { question: imported, actions: [], ...NONE, changes: [] };
    const forModerators = [
      renderModeratedQuestion(reviewer, view),
      renderModeratedQuestions(reviewer, { ...list, questions: [imported] }),
      renderReviewQueue(reviewer, [], [], [imported]),
    ];
    // The name of an author comes before the time.
    for (const html of forModerators) expect(html).toContain('</time>, imported from a list');
    const forReaders = renderQuestion(ctx, imported, NONE);
    expect(forReaders).toContain('<dt>Asked</dt><dd><time');
    for (const html of [forReaders, ...forModerators]) {
      expect(html).not.toContain('Asked by');
      expect(html).not.toContain('System');
    }
    expect(renderQuestion(ctx, question, NONE)).toContain('<dt>Asked by</dt><dd>Dot, <time');
    expect(renderModeratedQuestion(reviewer, { ...view, question })).not.toContain('imported');
  });
});

describe('the questions of a page', () => {
  const page = (total: number, shown = total) =>
    renderPage(ctx, {
      ...view,
      questions: {
        questions: Array.from({ length: shown }, (_, i) => ({ ...question, id: id(i) })),
        total,
      },
    });

  it('are above the edit bar, each with a link that names it', () => {
    const out = page(2);
    expect(out.indexOf('<h2>Open questions</h2>')).toBeLessThan(out.indexOf('class="page-edit"'));
    expect(out).toContain(
      `<a href="/account/answers/new?question=${id(1)}">Answer this question<span class="visually-hidden"> (${ESCAPED})</span></a>`,
    );
    expect(out).toContain('Needs a source · Section “The &lt;corner&gt; booth”');
    expect(out).not.toContain('All 2 open questions');
    // Editing is offered on the page of the question.
    expect(out).not.toContain('/edit/luckys-diner?question');
  });

  it('lead to all of them if there are more', () => {
    expect(page(8, 3)).toContain(
      '<a href="/questions?about=luckys-diner">All 8 open questions about this page</a>',
    );
  });

  it('are only a link to ask one if there are none', () => {
    const out = page(0);
    expect(out).not.toContain('Open questions');
    expect(out.match(/Ask a question about this page/g)).toHaveLength(1);
    expect(out).toContain('href="/account/questions/new?page=luckys-diner"');
  });

  it('have no name of the person who asked', () => {
    expect(page(1)).not.toContain('Dot');
  });
});

describe('the list of open questions', () => {
  it('has a link on the home page', () => {
    expect(renderHome(ctx, { recent: [], pages: summaries })).toContain(
      '<a href="/questions">All open questions</a>',
    );
  });

  it('has one address for each list', () => {
    expect(questionListPath({})).toBe('/questions');
    expect(questionListPath({ type: 'wrong', area: 'old-town' }, { page: 2 })).toBe(
      '/questions?type=wrong&area=old-town&page=2',
    );
    expect(questionListPath({ type: 'wrong' }, { about: 'areas/old-town' })).toBe(
      '/questions?about=areas%2Fold-town',
    );
  });

  it('keeps its filters in the form and in the links to other pages of it', () => {
    const out = renderQuestions(ctx, {
      ...list,
      filter: { type: 'wrong', area: 'old-town' },
      page: 2,
      hasNext: true,
    });
    expect(out).toContain('<option value="wrong" selected>Looks wrong</option>');
    expect(out).toContain('<option value="old-town" selected>');
    expect(out).toContain('href="/questions?type=wrong&amp;area=old-town">Newer questions</a>');
    expect(out).toContain(
      'href="/questions?type=wrong&amp;area=old-town&amp;page=3">Older questions</a>',
    );
  });

  it('is in search engines only without filters, and always names the same address', () => {
    const noindex = '<meta name="robots" content="noindex">';
    const canonical = '<link rel="canonical" href="https://anytown.example/questions">';
    const all = renderQuestions(ctx, { ...list, filter: {} });
    expect(all).not.toContain(noindex);
    const others = [
      renderQuestions(ctx, { ...list, filter: { type: 'wrong' } }),
      renderQuestions(ctx, { ...list, filter: {}, page: 2 }),
      renderQuestions(ctx, { ...list, filter: {}, about: diner }),
    ];
    for (const out of others) expect(out).toContain(noindex);
    for (const out of [all, ...others]) expect(out).toContain(canonical);
  });

  it('says why it is empty', () => {
    const empty = { questions: [], page: 1, hasNext: false };
    const says = (html: string) => /<p class="empty">([^<]*)</.exec(html)?.[1];
    expect(says(renderQuestions(ctx, { ...empty, filter: {} }))).toBe(
      'There are no open questions right now.',
    );
    expect(says(renderQuestions(ctx, { ...empty, filter: { type: 'wrong' } }))).toBe(
      'No open questions match what you chose.',
    );
    expect(says(renderQuestions(ctx, { ...empty, filter: {}, page: 3 }))).toBe(
      'No more questions.',
    );
  });
});

describe('the page of a question', () => {
  const page = (changed: Partial<Question>, edits = [answeringEdit]) =>
    renderQuestion(ctx, { ...question, ...changed }, { answers: [], edits });

  it('has a button for an answer only while the question is open', () => {
    expect(page({}, [])).toContain('href="/edit/luckys-diner?question=');
    expect(page({ status: 'closed', closedAs: 'answered' })).not.toContain('/edit/luckys-diner?');
  });

  it('leads to the edit that answered it', () => {
    const out = page({ status: 'closed', closedAs: 'answered' });
    expect(out).toContain('<h2>The edit that answered it</h2>');
    expect(out).toContain('href="/edit/luckys-diner/revisions/rev-9"');
  });

  it('is in search engines only if it is open or answered', () => {
    const isIndexed = (html: string) => !html.includes('content="noindex"');
    expect(isIndexed(page({}, []))).toBe(true);
    expect(isIndexed(page({ status: 'closed', closedAs: 'answered' }))).toBe(true);
    for (const closedAs of ['duplicate', 'unanswerable'] as const)
      expect(isIndexed(page({ status: 'closed', closedAs }, []))).toBe(false);
  });

  it('has the start of a long question as its title', () => {
    const title = (text: string) => /<title>([^<]*?) ·/.exec(page({ text }))?.[1];
    expect(title('Who?')).toBe('Question: Who?');
    expect(title('word '.repeat(40).trim())).toBe(`Question: ${'word '.repeat(12).trim()}…`);
    expect(title('x'.repeat(400))).toBe(`Question: ${'x'.repeat(60)}…`);
  });

  it('has no structured data', () => {
    expect(page({}, [])).not.toContain('ld+json');
  });
});

describe('the form for a question', () => {
  it('offers every type and the sections of the page', () => {
    const out = renderAskQuestion(ctx, { page: diner, sections: ['Hours & <menu>'] });
    for (const type of QUESTION_TYPES)
      expect(out).toMatch(
        new RegExp(`value="${type}" required> <span>${QUESTION_TYPE_LABELS[type]}</span>`),
      );
    expect(out).toContain(
      '<option value="Hours &amp; &lt;menu&gt;">Hours &amp; &lt;menu&gt;</option>',
    );
    expect(out).toContain('The whole page</option>');
    expect(renderAskQuestion(ctx, { page: diner, sections: [] })).not.toContain('<select');
  });

  it('keeps what was typed after a problem, also a section that is gone', () => {
    const out = renderAskQuestion(ctx, {
      page: diner,
      sections: ['Hours'],
      fields: { text: '\nWho?</textarea>', type: 'wrong', section: 'Menu' },
      errors: ['The page has no section “Menu” anymore. Choose another part of the page.'],
    });
    expect(out).toContain('\n\nWho?&lt;/textarea&gt;</textarea>');
    expect(out).toContain('value="wrong" required checked>');
    expect(out).toContain('<option value="Menu" selected>Menu</option>');
  });
});

describe('a question for its author', () => {
  const page = (changed: Partial<Question>) =>
    renderOwnQuestion(ctx, { ...question, ...changed }, NONE);

  it('says what became of it, and can be withdrawn until it is closed', () => {
    const words = {
      waiting: 'Your question is waiting for review.',
      open: 'Everyone can see your question at the end of the page',
      closed: 'An editor closed your question because nobody could answer it.',
      rejected: 'A reviewer decided not to publish your question.',
      hidden: 'A moderator took your question off the site.',
      withdrawn: 'You withdrew this question, so readers can’t see it.',
    };
    for (const status of QUESTION_STATUSES) {
      const out = page({ status, closedAs: status === 'closed' ? 'unanswerable' : null });
      expect(out, status).toContain(words[status]);
      const canWithdraw = status === 'waiting' || status === 'open';
      expect(out.includes('/withdraw"'), status).toBe(canWithdraw);
      const isPublic = status === 'open' || status === 'closed';
      expect(out.includes(`href="/questions/${question.id}"`), status).toBe(isPublic);
    }
  });
});

describe('a question for reviewers', () => {
  it('has buttons in the queue that name the question', () => {
    const out = renderReviewQueue(reviewer, [], [], [{ ...question, status: 'waiting' }]);
    for (const verb of ['Approve', 'Reject'])
      expect(out).toContain(
        `>${verb}<span class="visually-hidden"> this question (${ESCAPED})</span></button>`,
      );
    expect(out).not.toContain('Nothing is waiting');
  });

  it('has a form for each decision that the role allows', () => {
    const actions = (level: 'trusted' | 'moderator', status: Question['status']) =>
      [
        ...renderModeratedQuestion(reviewer, {
          question: { ...question, status },
          actions: questionActions(level, { ...question, status }),
          ...NONE,
          changes: [],
        }).matchAll(/name="action" value="([\w-]+)"/g),
      ].map(([, action]) => action);
    for (const status of QUESTION_STATUSES)
      for (const level of ['trusted', 'moderator'] as const)
        expect(actions(level, status)).toEqual(questionActions(level, { ...question, status }));
  });
});

const edit = (open: Question[] | null, ticked: string[]): EditorView => ({
  slug: 'luckys-diner',
  pagePath: '/luckys-diner',
  currentTitle: "Lucky's Diner",
  vocabulary: readingCtx.vocabulary,
  fields: EMPTY_PAGE_FORM,
  baseRevisionId: 'rev-1',
  editSummary: '',
  errors: [],
  takesPhotos: false,
  questions: { open, ticked },
});

describe('the questions in the editor', () => {
  const open = [1, 2, 3, 4, 5].map((n) => ({ ...question, id: id(n) }));
  const boxes = (html: string) =>
    [...html.matchAll(/type="checkbox" name="answers_(\w)\w*" value="1"( checked)?/g)].map(
      ([, n, checked]) => `${n}${checked ? '!' : ''}`,
    );

  it('come with the ticked ones first, and the others fold away', () => {
    const out = renderEditor(ctx, edit(open, [id(4)]));
    expect(boxes(out)).toEqual(['4!', '1', '2', '3', '5']);
    expect(boxes(out.slice(out.indexOf('<details>\n<summary>2 more questions')))).toEqual([
      '3',
      '5',
    ]);
    expect(renderEditor(ctx, edit(open.slice(0, 3), []))).not.toContain('more question');
  });

  it('keep a tick that cannot show', () => {
    const kept = `<input type="hidden" name="answers_${id(9)}" value="1">`;
    const closed = renderEditor(ctx, edit(open, [id(9)]));
    expect(closed).toContain(kept);
    expect(closed).toContain('A question that you ticked isn’t open anymore.');
    // Nobody knows what became of it if the database does not answer.
    const unknown = renderEditor(ctx, edit(null, [id(9)]));
    expect(unknown).toContain(kept);
    expect(unknown).not.toContain('isn’t open anymore');
  });

  it('are left out if there are none', () => {
    expect(renderEditor(ctx, edit([], []))).not.toContain('Open questions about this page');
  });

  it('have a way to close one without an answer only for reviewers', () => {
    const link = `href="/admin/questions/${id(1)}"`;
    expect(renderEditor(ctx, edit(open, []))).not.toContain(link);
    expect(renderEditor(reviewer, edit(open, []))).toContain(link);
  });
});

describe('the questions in the history', () => {
  it('have the text from the copy, or only a note if readers may not see it anymore', () => {
    const revision = {
      id: 'rev-9',
      slug: 'luckys-diner',
      parentRevisionId: null,
      authorId: 'u1',
      authorName: 'Sam',
      summary: '',
      status: 'published',
      createdAt: '2026-03-16T01:00:00.000Z',
      publishedAt: '2026-03-16T01:00:00.000Z',
    } as const;
    const out = renderHistory(ctx, {
      slug: 'luckys-diner',
      pagePath: '/luckys-diner',
      title: "Lucky's Diner",
      currentRevisionId: 'rev-9',
      revisions: [revision],
      answered: new Map([
        [
          'rev-9',
          [
            { id: id(1), text: 'The <old> words' },
            { id: id(2), text: null },
          ],
        ],
      ]),
    });
    expect(out).toContain(`<a href="/questions/${id(1)}">The &lt;old&gt; words</a>`);
    expect(out).not.toContain(id(2));
    expect(out.match(/<ul class="history-answers">.*?<\/ul>/s)?.[0].match(/<li>/g)).toHaveLength(2);
  });
});
