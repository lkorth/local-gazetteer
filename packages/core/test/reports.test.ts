import { describe, expect, it } from 'vitest';
import {
  MAX_REPORT_LENGTH,
  canReadReports,
  checkReport,
  reportPath,
  reportTarget,
  reportersOf,
  validateConfig,
} from '../src/index.js';
import type { GazetteerConfig, Reporters } from '../src/index.js';
import { testConfig } from '../src/testing/index.js';

const ID = 'a1'.repeat(16);

/** Reads the target from the query of an address, as the form does. */
const targetOf = (query: string) => {
  const params = new URLSearchParams(query);
  return reportTarget((kind) => params.get(kind));
};

describe('reportTarget', () => {
  it.each([
    { kind: 'page', target: 'elm-park' },
    { kind: 'page', target: 'areas/old-town' },
    { kind: 'photo', target: ID },
    { kind: 'question', target: ID },
    { kind: 'version', target: 'rev-1' },
  ] as const)('reads back the address of the form for %o', (target) => {
    expect(targetOf(reportPath(target).split('?')[1] ?? '')).toEqual(target);
  });

  it.each([
    '',
    'page=',
    'page=Elm Park',
    'page=admin',
    'photo=x',
    'question=elm-park',
    `version=${'x'.repeat(101)}`,
    // The first one decides, also if it's wrong.
    `page=Elm Park&photo=${ID}`,
  ])('finds nothing in "%s"', (query) => {
    expect(targetOf(query)).toBeNull();
  });

  it('ignores a field that is no text, such as a file', () => {
    expect(reportTarget(() => ({ name: 'elm-park' }))).toBeNull();
  });
});

describe('checkReport', () => {
  it('keeps the paragraphs, and drops what turns the text around', () => {
    expect(checkReport({ reason: 'spam', text: ' One.\r\n\r\n\r\nTwo\u202e. ' })).toEqual({
      ok: true,
      reason: 'spam',
      text: 'One.\n\nTwo.',
    });
  });

  it('wants a reason and a text', () => {
    expect(checkReport({ reason: 'rude', text: ' \n ' })).toEqual({
      ok: false,
      errors: ['Choose what the problem is.', 'Say what’s wrong and where it is.'],
    });
  });

  it('has a longest text', () => {
    const text = 'x'.repeat(MAX_REPORT_LENGTH);
    expect(checkReport({ reason: 'other', text }).ok).toBe(true);
    expect(checkReport({ reason: 'other', text: `${text}x` })).toEqual({
      ok: false,
      errors: ['Your report is too long. It has 1001 characters, and 1000 fit.'],
    });
  });
});

it('lets only moderators and admins read reports', () => {
  expect((['new', 'trusted', 'moderator', 'admin'] as const).filter(canReadReports)).toEqual([
    'moderator',
    'admin',
  ]);
});

describe('the configuration', () => {
  const problems = (
    site: Partial<GazetteerConfig['site']>,
    moderation: Partial<GazetteerConfig['moderation']> = {},
  ) =>
    validateConfig({
      ...testConfig,
      site: { ...testConfig.site, ...site },
      moderation: { ...testConfig.moderation, ...moderation },
    });

  it('lets everyone report without the key', () => {
    expect(reportersOf(testConfig)).toBe('everyone');
    expect(reportersOf({ moderation: { editsUntilTrusted: 1, reports: 'off' } })).toBe('off');
  });

  it('takes only the three values', () => {
    for (const reports of ['everyone', 'accounts', 'off'] as const)
      expect(problems({}, { reports })).toEqual([]);
    expect(problems({}, { reports: 'nobody' as Reporters })).toEqual([
      'moderation.reports must be one of everyone, accounts, off',
    ]);
  });

  it('takes a contact address that is an email address', () => {
    expect(problems({ contactEmail: 'Hello@anytown.example' })).toEqual([]);
    for (const contactEmail of ['', 'anytown.example', ' hello@anytown.example'])
      expect(problems({ contactEmail })).toEqual([
        `site.contactEmail is not an email address: "${contactEmail}"`,
      ]);
  });
});
