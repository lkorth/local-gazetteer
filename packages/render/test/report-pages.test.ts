import type { Reporters } from '@local-gazetteer/core';
import { describe, expect, it } from 'vitest';
import type { AppContext, RevisionView } from '../src/index.js';
import {
  renderAccount,
  renderClosedReports,
  renderPage,
  renderPhotoPage,
  renderQuestion,
  renderReportForm,
  renderReportSent,
  renderReviewQueue,
  renderRevision,
} from '../src/index.js';
import {
  answer,
  ctx,
  diner,
  moderation,
  ownAccount,
  photo,
  question,
  reportGroups,
} from './fixtures.js';

const reader: AppContext = { ...ctx, account: null, csrfToken: null };
const moderator: AppContext = {
  ...ctx,
  account: { displayName: 'Dot', canReview: true },
  csrfToken: 'token-1',
  moderation,
};
const [onPage, onPhoto, onVersion] = reportGroups;
const onQuestion = {
  ...onPhoto!,
  kind: 'question',
  title: question.text,
  hasAnswers: true,
} as const;

/** The same site with another setting. */
const withReports = <T extends AppContext>(use: T, reports: Reporters): T => ({
  ...use,
  config: { ...use.config, moderation: { ...use.config.moderation, reports } },
});

describe('the link to report something', () => {
  const view = { page: diner, bodyHtml: '<p>Hi.</p>', hasText: true, backlinks: [] };
  const revision: RevisionView = {
    slug: 'luckys-diner',
    title: 'Lucky’s Diner',
    pagePath: '/luckys-diner',
    revision: {
      id: 'rev-1',
      slug: 'luckys-diner',
      parentRevisionId: null,
      summary: null,
      authorId: 'u-1',
      authorName: 'Sam',
      status: 'published',
      createdAt: '2026-03-15T01:00:00.000Z',
      publishedAt: '2026-03-15T01:00:00.000Z',
    },
    hunks: [],
    photos: { main: undefined, inText: '' },
    isCurrent: false,
    currentRevisionId: null,
    canRestore: false,
  };
  const pages = (use: AppContext) => ({
    page: renderPage({ ...ctx, ...use }, view),
    photo: renderPhotoPage({ ...ctx, ...use }, photo, []),
    question: renderQuestion({ ...ctx, ...use }, question, { answers: [], edits: [] }),
    version: renderRevision(use, revision),
  });

  it('is on a page, a photo, a question and a version, and says which one it reports', () => {
    const found = pages(reader);
    expect(found.page).toContain('<a href="/report?page=luckys-diner">Report this page</a>');
    expect(found.photo).toContain(`<a href="/report?photo=${photo.id}">Report this photo</a>`);
    expect(found.question).toContain(
      `<a href="/report?question=${question.id}">Report this question</a>`,
    );
    expect(found.version).toContain('<a href="/report?version=rev-1">Report this version</a>');
    expect(renderQuestion(ctx, question, { answers: [answer], edits: [] })).toContain(
      '>Report this question and its answers</a>',
    );
  });

  it('is missing on a site without reports, and there with reports only from accounts', () => {
    for (const html of Object.values(pages(withReports(reader, 'off'))))
      expect(html).not.toContain('/report');
    for (const html of Object.values(pages(withReports(reader, 'accounts'))))
      expect(html).toContain('/report?');
  });

  it('is missing on a version whose text the visitor can’t read', () => {
    expect(renderRevision(reader, { ...revision, hunks: null, photos: null })).not.toContain(
      '/report',
    );
  });
});

describe('the form', () => {
  it('tells someone without an account that there is no answer', () => {
    const html = renderReportForm(reader, { subject: onPage! });
    expect(html).toContain('Only moderators and admins read your report.');
    expect(html).toContain('so you won’t get an answer.');
    expect(html).toContain('<input type="hidden" name="page" value="luckys-diner">');
    expect(html).toContain('<a href="/edit/luckys-diner">edit the page</a>');
    expect(html).not.toContain('mailto:');
  });

  it('tells someone with an account that moderators see their name', () => {
    expect(renderReportForm(moderator, { subject: onPage! })).toContain('They see your name, Dot.');
  });

  it('shows the contact address of the site, if it has one', () => {
    const config = {
      ...ctx.config,
      site: { ...ctx.config.site, contactEmail: 'hello@anytown.example' },
    };
    expect(renderReportForm({ ...reader, config }, { subject: onPage! })).toContain(
      'write to <a href="mailto:hello@anytown.example">hello@anytown.example</a>.',
    );
  });

  it('says what it is about, and leads back to it', () => {
    const words = [onPhoto!, onVersion!, onQuestion].map((subject) => [
      renderReportForm(reader, { subject }),
      renderReportSent(reader, subject),
    ]);
    const paths = [
      `/media/${'a1'.repeat(16)}`,
      '/edit/elm-park/revisions/rev-1',
      `/questions/${'a1'.repeat(16)}`,
    ];
    words.forEach((pages, i) => {
      for (const html of pages) expect(html).toContain(`<a href="${paths[i]}">`);
      // Only the text of a page is for everyone to change.
      expect(pages[0]).not.toContain('edit the page');
    });
    expect(words[1]?.[0]).toContain('of the page “elm park”');
    expect(words[2]?.[0]).toContain('</a> and its answers.');
    const unanswered = { ...onQuestion, hasAnswers: false };
    expect(renderReportForm(reader, { subject: unanswered })).not.toContain('answers.');
  });

  it('is not kept by the browser for the next person', () => {
    expect(renderReportForm(reader, { subject: onPage! })).toContain(
      'action="/report" autocomplete="off">',
    );
  });

  it('thanks without a way back if the thing is gone', () => {
    const html = renderReportSent(reader, null);
    expect(html).toContain('Thank you for your report');
    expect(html).not.toContain('Back to');
  });
});

describe('the reports in the queue', () => {
  const html = renderReviewQueue(moderator, [], [], [], [], [], reportGroups);

  it('stand together for each thing, as plain text, each with its own buttons', () => {
    expect(html.match(/<li class="review-item">/g)).toHaveLength(3);
    expect(html).toContain('<p>It’s &lt;closed&gt;.</p><p>https://diner.example</p>');
    expect(html).not.toContain('href="https://diner.example"');
    for (const id of ['r-1', 'r-2', 'r-3', 'r-4'])
      expect(html).toContain(
        `<input type="hidden" name="report" value="${id}">\n<button class="button-primary" type="submit" name="action" value="fixed">`,
      );
    for (const words of ['Close as fixed', 'Dismiss this report'])
      for (const number of [1, 2])
        expect(html).toContain(
          `${words}<span class="visually-hidden"> (report ${number} about Lucky’s Diner)</span>`,
        );
  });

  it('say who sent them, with a way to the account only for who manages accounts', () => {
    expect(html).toContain('Sent without an account, <time');
    expect(html).toContain('Sent by <a href="/admin/accounts/u-1">Sam</a>, <time');
    const other = { ...moderator, moderation: { ...moderation, managesAccounts: false } };
    expect(renderReviewQueue(other, [], [], [], [], [], reportGroups)).toContain(
      'Sent by Sam, <time',
    );
  });

  it('lead to the tools for each kind', () => {
    for (const path of [
      '/edit/luckys-diner',
      '/edit/luckys-diner/history',
      `/admin/photos/${'a1'.repeat(16)}`,
      '/admin/versions/rev-1',
      '/edit/elm-park/revisions/rev-1',
    ])
      expect(html).toContain(`<a href="${path}">`);
    expect(renderReviewQueue(moderator, [], [], [], [], [], [onQuestion])).toContain(
      `<a href="/admin/questions/${'a1'.repeat(16)}">Moderate this question</a>`,
    );
  });

  it('say what is left without a title', () => {
    expect(html).toContain('>A deleted photo</a>');
    expect(html).toContain('>elm park</a>');
  });

  it('have a way to the closed ones, only for who reads reports', () => {
    const reviewer = { ...moderation, openReports: undefined };
    expect(renderReviewQueue(moderator, [], [])).toContain('<a href="/admin/reports">');
    expect(renderReviewQueue(moderator, [], [])).toContain('Reports from readers are here too.');
    expect(renderReviewQueue({ ...moderator, moderation: reviewer }, [], [])).not.toContain(
      'eports',
    );
  });
});

it('lists closed reports with the decision, and with the text as long as it is there', () => {
  const closed = { reason: 'spam', actorName: 'Dot', at: '2026-03-18T01:00:00.000Z' } as const;
  const [report] = onPage!.reports;
  const html = renderClosedReports(moderator, {
    reports: [
      { ...onPage!, ...closed, action: 'fixed', report: report! },
      { ...onPhoto!, ...closed, action: 'dismissed', report: null },
      { ...onVersion!, ...closed, action: 'reopen', report: null },
    ],
    page: 2,
    hasNext: true,
  });
  expect(html).toContain('<p class="recent-meta">Page</p>');
  expect(html).toContain('<strong>It’s spam or advertising</strong>');
  expect(html).toContain('Dot closed this report as fixed');
  expect(html).toContain('Dot dismissed this report');
  expect(html).toContain('Dot reopened this report');
  expect(html).toContain('<p class="recent-meta">Old version of a page, from Mar 14, 2026');
  expect(html).toContain('<p>It’s &lt;closed&gt;.</p>');
  expect(html).toContain('Sent without an account');
  expect(html.match(/<button[^>]*value="reopen"/g)).toHaveLength(1);
  expect(html).toContain(
    'Reopen this report<span class="visually-hidden"> (about Lucky’s Diner, closed ',
  );
  expect(html).toContain('<a href="/admin/reports">Newer reports</a>');
  expect(html).toContain('<a href="/admin/reports?page=3">Older reports</a>');
  // The page belongs to the queue in the menu.
  expect(html).toMatch(/href="\/admin\/review" aria-current="true"/);
});

it('counts reports on the account page', () => {
  const words = (openReports: number | null) =>
    renderAccount(moderator, { ...ownAccount, moderation: { ...moderation, openReports } });
  expect(words(1)).toContain('2 edits, one tag and one report are waiting for review.');
  expect(words(null)).not.toContain('waiting for review.');
});
