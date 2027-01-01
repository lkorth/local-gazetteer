import { describe, expect, it } from 'vitest';
import type { AppContext } from '../src/index.js';
import {
  editNotice,
  editRefusal,
  newAccountRefusal,
  readRefusal,
  renderMessage,
  renderReadRefused,
  renderRefusedForm,
} from '../src/index.js';
import { ctx } from './fixtures.js';

const app: AppContext = { ...ctx, account: null, csrfToken: null };
const label = 'the area around Anytown';

describe('renderReadRefused', () => {
  const page = (path: string) => renderReadRefused(app, { label, path, next: path });

  it('says why, and how to sign in and come back', () => {
    const out = page('/elm-park');
    expect(out).toContain('is open to readers in the area around Anytown');
    expect(out).toContain('<a href="/login?next=%2Felm-park">Sign in</a>');
    expect(out).toContain('<meta name="robots" content="noindex">');
  });

  it('differs between two addresses only by the address', () => {
    expect(page('/elm-park').replaceAll('elm-park', 'x')).toBe(
      page('/nothing').replaceAll('nothing', 'x'),
    );
  });
});

it('names the privacy page to a reader outside, who can open it', () => {
  const site = { ...ctx.config.site, privacyPage: { slug: 'your-data', label: 'Your data' } };
  const withPage = { ...app, config: { ...ctx.config, site } };
  const out = renderReadRefused(withPage, { label, path: '/elm-park', next: '/elm-park' });
  expect(out.slice(0, out.indexOf('</main>'))).toContain('<a href="/your-data">Your data</a>');
  const without = renderReadRefused(app, { label, path: '/elm-park', next: '/elm-park' });
  expect(without).not.toContain('keeps about people');
});

describe('renderRefusedForm', () => {
  it('keeps what the person sent, and escapes it', () => {
    const out = renderRefusedForm(app, {
      path: '/edit/elm/revisions/1/restore',
      reason: 'No.',
      sent: [['note', '"><script>x</script>']],
    });
    expect(out).toContain('value="&quot;&gt;&lt;script&gt;x&lt;/script&gt;"');
    expect(out).toContain('action="/edit/elm/revisions/1/restore"');
    expect(out).not.toContain('Sign in');
  });

  it('has no form without fields', () => {
    const out = renderRefusedForm(app, {
      path: '/x',
      reason: 'No.',
      sent: [],
      signInNext: '/account',
    });
    expect(out).not.toContain('Send the form again');
    expect(out).toContain('href="/login?next=%2Faccount" target="_blank"');
  });
});

describe('the notice of a page', () => {
  it('stands above the heading, escaped, and only if there is one', () => {
    const input = { title: 'Sorry', path: '/x', paragraphs: [] };
    expect(renderMessage(app, input)).not.toContain('class="notice"');
    const out = renderMessage({ ...app, notice: 'Only from <here>.' }, input);
    expect(out).toContain(
      '<div class="notice"><p>Only from &lt;here&gt;.</p></div>\n<h1>Sorry</h1>',
    );
  });
});

it('never claims to know where someone is', () => {
  for (const text of [
    editRefusal(label),
    readRefusal(label),
    editNotice(label, true),
    editNotice(label, false),
    newAccountRefusal(label),
  ])
    expect(text).toContain('your connection seems to come from somewhere else');
});
