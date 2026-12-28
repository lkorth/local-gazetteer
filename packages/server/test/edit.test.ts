import { env } from 'cloudflare:workers';
import { describe, expect, it } from 'vitest';
import { D1PageRepository, submitRevision } from '../src/index.js';
import { contentSecurityPolicy } from '../src/security-headers.js';
import { makeDeps, ORIGIN, revision, source } from './helpers.js';
import type { Visitor } from './http.js';
import { call, get, postForm, signedIn } from './http.js';

const park = source({ title: 'Elm Park', type: 'place', place_type: 'park' }, 'Green.\n');

const parkForm = {
  title: 'Elm Park',
  type: 'place',
  place_type: 'park',
  area: '',
  address_street: '',
  address_locality: '',
  address_postal_code: '',
  lat: '',
  lng: '',
  tags: '',
  summary: '',
  body: 'Green.\n',
  edit_summary: '',
};

async function seedPark(): Promise<string> {
  const result = await submitRevision(
    makeDeps({ newId: () => 'rev-park-1' }),
    revision('elm-park', park),
  );
  if (!result.ok) throw new Error(result.errors.join());
  return result.revisionId;
}

function publish(visitor: Visitor | null, form: Record<string, string>, slug = 'elm-park') {
  return postForm(`/edit/${slug}`, { ...parkForm, action: 'publish', ...form }, { visitor });
}

async function currentSource(slug: string): Promise<string | undefined> {
  const repo = new D1PageRepository(env.DB);
  const page = await repo.getPage(slug);
  return page ? (await repo.getRevision(page.currentRevisionId))?.source : undefined;
}

describe('the editor page', () => {
  it('sends signed-out visitors to sign in and back', async () => {
    const response = await get('/edit/elm-park?x=1');
    expect(response.status).toBe(303);
    expect(response.headers.get('location')).toBe('/login?next=%2Fedit%2Felm-park');
  });

  it('reads no database for a signed-out visitor of an ordinary page', async () => {
    const fail = () => {
      throw new Error('D1 was read');
    };
    const bindings = { ...env, DB: { prepare: fail, batch: fail } as unknown as D1Database };
    expect((await get('/edit/elm-park', { bindings })).status).toBe(303);
  });

  it('tells a signed-out visitor that an entry does not exist', async () => {
    expect((await get('/edit/areas/nowhere')).status).toBe(404);
    expect((await get('/edit/areas/old-town')).status).toBe(303);
  });

  it('answers 404 for a slug no page can take', async () => {
    const visitor = await signedIn();
    for (const slug of ['api', 'Bad_Slug', 'areas', 'areas/nowhere', 'tags/farm', 'areas/a/b']) {
      const response = await get(`/edit/${slug}`, { visitor });
      expect(response.status).toBe(404);
      expect(await response.text()).toContain('Page not found');
    }
  });

  it('offers a new page with the words of the slug as its title, with no invented capitals', async () => {
    const visitor = await signedIn();
    const response = await get('/edit/willow-creek-bridge', { visitor });
    expect(response.status).toBe(200);
    expect(response.headers.get('content-security-policy')).toBe(contentSecurityPolicy(ORIGIN));
    expect(response.headers.get('cache-control')).toBe('no-store');
    const html = await response.text();
    expect(html).toContain('<h1>Create “willow creek bridge”</h1>');
    expect(html).toContain('name="title" required maxlength="200" value="willow creek bridge"');
    expect(html).toContain('name="base_revision_id" value=""');
    expect(html).toContain(`name="csrf" value="${visitor.csrf}"`);
  });

  it('takes the title of a new page from the query when given', async () => {
    const visitor = await signedIn();
    const html = await (await get('/edit/x?title=The%20X', { visitor })).text();
    expect(html).toContain('<h1>Create “The X”</h1>');
    expect(html).toContain('value="The X"');
    const blank = await (await get('/edit/elm-x?title=%20', { visitor })).text();
    expect(blank).toContain('value="elm x"');
  });

  it('escapes and shortens a title from the query', async () => {
    const visitor = await signedIn();
    const title = `"><script>alert(1)</script>${'x'.repeat(5000)}`;
    const html = await (
      await get(`/edit/x?title=${encodeURIComponent(title)}`, { visitor })
    ).text();
    expect(html).not.toContain('<script>alert');
    expect(html).toContain('value="&quot;&gt;&lt;script&gt;');
    expect(html).not.toContain('x'.repeat(200));
  });

  it('prefers the title of an existing page and of a sent form to the one in the query', async () => {
    await seedPark();
    const visitor = await signedIn();
    const existing = await (await get('/edit/elm-park?title=Elsewhere', { visitor })).text();
    expect(existing).toContain('Edit “Elm Park”');
    expect(existing).not.toContain('Elsewhere');
    const failed = await postForm(
      '/edit/oak-park?title=Elsewhere',
      { title: 'Oak Park', type: 'nonsense', body: '', action: 'publish' },
      { visitor },
    );
    expect(failed.status).toBe(422);
    const html = await failed.text();
    expect(html).toContain('<h1>Create “Oak Park”</h1>');
    expect(html).not.toContain('Elsewhere');
  });

  it('fills the form from the current revision', async () => {
    const base = await seedPark();
    const visitor = await signedIn();
    const html = await (await get('/edit/elm-park', { visitor })).text();
    expect(html).toContain('Edit “Elm Park”');
    expect(html).toContain(`name="base_revision_id" value="${base}"`);
    expect(html).toContain('<option value="park" selected>Park</option>');
    expect(html).toContain(
      '<textarea id="f-body" name="body" rows="20" aria-describedby="f-body-hint">\nGreen.\n</textarea>',
    );
  });

  it('fixes the title and type of a description page', async () => {
    const visitor = await signedIn();
    for (const [slug, name] of [
      ['areas/old-town', 'Old Town'],
      ['types/park', 'Park'],
      ['types/food-and-drink', 'Food and drink'],
    ]) {
      const html = await (await get(`/edit/${slug}`, { visitor })).text();
      expect(html).toContain(`name="title" readonly value="${name}"`);
      expect(html).toContain(
        '<select id="f-type" name="type"><option value="description" selected>Description</option></select>',
      );
      expect(html).toContain(`action="/edit/${slug}"`);
      expect(html).not.toContain('name="place_type"');
      expect(html).not.toContain('name="other_place_type_1"');
    }
  });

  it('offers an ordinary page at the slug of an area', async () => {
    const visitor = await signedIn();
    const html = await (await get('/edit/old-town', { visitor })).text();
    expect(html).toContain('name="title" required maxlength="200" value="old town"');
  });
});

describe('previewing an edit', () => {
  it('refuses a preview whose slug and kind of page do not fit, and keeps the text', async () => {
    const visitor = await signedIn();
    const cases: [string, Record<string, string>, string][] = [
      ['areas/nowhere', { type: 'topic', place_type: '' }, 'names no area'],
      ['elm-park', { type: 'description', place_type: '' }, 'only for the page of an area'],
    ];
    for (const [slug, form, message] of cases) {
      const response = await postForm(
        `/edit/${slug}`,
        { ...parkForm, ...form, body: 'Kept words.', action: 'preview' },
        { visitor },
      );
      expect(response.status, slug).toBe(422);
      const html = await response.text();
      expect(html).toContain(message);
      expect(html).toContain('Kept words.');
      expect(html).not.toContain('id="preview-heading"');
    }
  });

  it('renders the body as readers will see it and lists missing pages, storing nothing', async () => {
    await seedPark();
    const visitor = await signedIn();
    const response = await postForm(
      '/edit/luckys-diner',
      {
        ...parkForm,
        title: "Lucky's Diner",
        place_type: 'restaurant',
        body: 'Near [[Elm Park]], [[areas/old-town]] and [[Nowhere Yet]].\n\n<script>alert(1)</script>',
        action: 'preview',
      },
      { visitor },
    );
    expect(response.status).toBe(200);
    const html = await response.text();
    expect(html).toContain('<h2 id="preview-heading">Preview</h2>');
    expect(html).toContain('<a href="/elm-park" class="wikilink">Elm Park</a>');
    expect(html).toContain(
      '<a href="/nowhere-yet" class="wikilink wikilink-missing">Nowhere Yet</a>',
    );
    expect(html).toContain('<a href="/areas/old-town" class="wikilink">Old Town</a>');
    expect(html).toContain('<li><code>nowhere-yet</code></li>');
    expect(html).not.toContain('<li><code>areas/old-town</code></li>');
    expect(html).not.toContain('<script>alert');
    expect(await new D1PageRepository(env.DB).getPage('luckys-diner')).toBeNull();
  });

  it('shows the summary while there is no text, as the published page does', async () => {
    const visitor = await signedIn('trusted');
    const lead = '<p class="page-summary">Swings and shade.</p>';
    const cases: [string, boolean][] = [
      ['', true],
      ['<!-- Later. -->', true],
      ['Green.', false],
    ];
    for (const [body, shows] of cases) {
      const form = { summary: 'Swings and shade.', body };
      const previewed = await publish(visitor, { ...form, action: 'preview' });
      expect((await previewed.text()).includes(lead), `the preview of "${body}"`).toBe(shows);
      const slug = `elm-park-${cases.findIndex(([b]) => b === body)}`;
      expect((await publish(visitor, form, slug)).status).toBe(303);
      const published = await get(`/${slug}`);
      expect((await published.text()).includes(lead), `the page with "${body}"`).toBe(shows);
    }
  });
});

describe('publishing an edit', () => {
  it('publishes, renders and shows the page to a trusted editor', async () => {
    const base = await seedPark();
    const visitor = await signedIn('trusted');
    const response = await publish(visitor, {
      base_revision_id: base,
      body: 'Green and shady.\r\n',
      edit_summary: 'More detail',
    });
    expect(response.status).toBe(303);
    expect(response.headers.get('location')).toBe('/elm-park');
    expect(await currentSource('elm-park')).toBe(park.replace('Green.', 'Green and shady.'));
    expect(await (await env.CONTENT.get('html/elm-park.html'))?.text()).toContain(
      'Green and shady.',
    );
    const page = await get('/elm-park');
    expect(await page.text()).toContain('Green and shady.');
  });

  it('creates a page', async () => {
    const visitor = await signedIn('trusted');
    const response = await publish(
      visitor,
      { title: 'Willow Bridge', place_type: '', type: 'topic', body: 'Old.' },
      'willow-bridge',
    );
    expect(response.status).toBe(303);
    expect(await currentSource('willow-bridge')).toBe(
      '---\ntitle: Willow Bridge\ntype: topic\n---\n\nOld.',
    );
  });

  it('holds a new account’s edit for review', async () => {
    const base = await seedPark();
    const visitor = await signedIn('new');
    const response = await publish(visitor, { base_revision_id: base, body: 'Spam?\n' });
    expect(response.status).toBe(200);
    expect(await response.text()).toContain('Your edit waits for review');
    expect(await currentSource('elm-park')).toBe(park);
    const pending = await env.DB.prepare(
      "SELECT author_id FROM revisions WHERE status = 'pending'",
    ).all();
    expect(pending.results).toEqual([{ author_id: visitor.id }]);
  });

  it('promotes a new account after enough published edits', async () => {
    // The test configuration trusts an account after 3 published edits.
    await env.DB.prepare(
      `INSERT INTO users (id, display_name, trust_level, created_at) VALUES ('u-new', 'N', 'new', '2026-01-01')`,
    ).run();
    const deps = makeDeps();
    for (const slug of ['a', 'b'])
      await submitRevision(
        deps,
        revision(slug, source({ title: slug, type: 'topic' }), {
          author: { id: 'u-new', trustLevel: 'admin', publishedEditCount: 0, status: 'active' },
        }),
      );
    await env.DB.prepare("INSERT INTO sessions VALUES ('h', 'u-new', 'c', ?, ?)")
      .bind(new Date().toISOString(), new Date(Date.now() + 60_000).toISOString())
      .run();
    const { sha256Hex } = await import('../src/accounts.js');
    await env.DB.prepare('UPDATE sessions SET id_hash = ?')
      .bind(await sha256Hex('tok'))
      .run();
    // Two published edits so far: the third waits for review. Approving it promotes the account.
    const visitor = { id: 'u-new', cookie: '__Host-session=tok', csrf: 'c' };
    const third = await publish(visitor, { title: 'C', type: 'topic', place_type: '' }, 'c');
    expect(await third.text()).toContain('waits for review');
    const moderator = await signedIn('moderator');
    const id = await env.DB.prepare(
      "SELECT id FROM revisions WHERE status = 'pending'",
    ).first<string>('id');
    await postForm(`/admin/review/${id}`, { action: 'approve' }, { visitor: moderator });
    expect(
      await env.DB.prepare("SELECT trust_level FROM users WHERE id = 'u-new'").first('trust_level'),
    ).toBe('trusted');
  });

  it('keeps the text when the visitor was signed out meanwhile', async () => {
    const response = await publish(null, { body: 'My careful words.' });
    expect(response.status).toBe(401);
    const html = await response.text();
    expect(html).toContain('You are signed out');
    expect(html).toContain('My careful words.</textarea>');
  });

  it('keeps the text when the form token does not match', async () => {
    const visitor = await signedIn();
    const response = await publish({ ...visitor, csrf: 'stale' }, { body: 'My careful words.' });
    expect(response.status).toBe(403);
    const html = await response.text();
    expect(html).toContain('Your session changed');
    expect(html).toContain(`name="csrf" value="${visitor.csrf}"`);
    expect(html).toContain('My careful words.</textarea>');
  });

  it('refuses a form from another site', async () => {
    const visitor = await signedIn();
    const response = await postForm(
      '/edit/elm-park',
      { ...parkForm, action: 'publish' },
      { visitor, originHeader: 'https://evil.example' },
    );
    expect(response.status).toBe(403);
  });

  it('shows every problem with the fields and keeps the text', async () => {
    const visitor = await signedIn();
    const response = await publish(visitor, { title: '', lat: 'north', body: 'Kept.' });
    expect(response.status).toBe(422);
    const html = await response.text();
    expect(html).toContain(
      '<li id="problem-1"><a href="#f-lat">Fill in both “Latitude” and “Longitude”, as numbers</a></li>',
    );
    expect(html).toContain('<li id="problem-2"><a href="#f-title">“Title” is required</a></li>');
    expect(html).toContain('Kept.</textarea>');
  });

  it('ties a description of the change that is too long to its field', async () => {
    const visitor = await signedIn();
    const response = await publish(visitor, { edit_summary: 'x'.repeat(201) });
    expect(response.status).toBe(422);
    const html = await response.text();
    expect(html).toContain(
      '<li id="problem-1"><a href="#f-edit-summary">“Describe your change” must be',
    );
    expect(html).toMatch(/<input id="f-edit-summary"[^>]* aria-describedby="problem-1"/);
  });

  it('stores the address of a place, and keeps every part after a problem', async () => {
    const visitor = await signedIn();
    const parts = { address_locality: 'Otherville', address_postal_code: '01234' };
    const refused = await publish(visitor, parts);
    expect(refused.status).toBe(422);
    const html = await refused.text();
    expect(html).toContain(
      '<li id="problem-1"><a href="#f-address-street">An address needs “Street address”',
    );
    expect(html).toMatch(/name="address_locality"[^>]* value="Otherville"/);
    expect(html).toMatch(/name="address_postal_code"[^>]* value="01234"/);

    const address = { street: '5 Elm Street', locality: 'Otherville', postalCode: '01234' };
    const complete = { ...parts, address_street: address.street };
    expect((await publish(visitor, complete)).status).toBe(303);
    const repo = new D1PageRepository(env.DB);
    const stored = await repo.getPage('elm-park');
    expect(stored?.address).toEqual(address);
    expect(await (await get('/elm-park')).text()).toContain('5 Elm Street<br>Otherville, 01234');

    const base = { base_revision_id: stored?.currentRevisionId ?? '' };
    expect((await publish(visitor, { ...base, address_street: '7 Elm Street' })).status).toBe(303);
    expect((await repo.getPage('elm-park'))?.address).toEqual({ street: '7 Elm Street' });
    const again = { base_revision_id: (await repo.getPage('elm-park'))?.currentRevisionId ?? '' };
    expect((await publish(visitor, again)).status).toBe(303);
    expect(await repo.getPage('elm-park')).not.toHaveProperty('address');
  });

  it('stores that a place has closed, shows it everywhere, and takes it back with a restore', async () => {
    const located = { area: 'old-town', tags: 'dogs', lat: '40.001', lng: '-100.002' };
    const visitor = await signedIn();
    expect((await publish(visitor, located)).status).toBe(303);
    const repo = new D1PageRepository(env.DB);
    const open = await repo.getPage('elm-park');
    expect(open).not.toHaveProperty('former');
    const base = { ...located, base_revision_id: open?.currentRevisionId ?? '' };
    const page = async (path: string) => (await get(path)).text();
    const kindOnMap = async () =>
      (
        (await (await get('/map/places.geojson')).json()) as {
          features: { properties: { kind?: string } }[];
        }
      ).features[0]?.properties.kind;
    const listings = [
      '/areas/old-town',
      '/types/park',
      '/types/parks-and-outdoors',
      '/tags/dogs',
    ] as const;

    // A preview and a problem keep the checkbox as it was sent.
    const attempts: Record<string, string>[] = [{ action: 'preview' }, { lat: 'north' }];
    for (const extra of attempts) {
      const html = await (await publish(visitor, { ...base, former: 'true', ...extra })).text();
      expect(html).toMatch(/name="former" value="true" checked/);
    }
    expect((await publish(visitor, { ...base, former: 'true' })).status).toBe(303);
    const closed = await repo.getPage('elm-park');
    expect(closed?.former).toBe(true);
    expect(await currentSource('elm-park')).toContain('place_type: park\nformer: true\n');
    expect(await page('/elm-park')).toContain('<span class="badge">Former</span>');
    expect(await page('/')).toContain('data-history="1"');
    expect(await kindOnMap()).toBe('former');
    for (const path of listings) expect(await page(path), path).toContain('No longer here');
    const form = await (await get('/edit/elm-park', { visitor })).text();
    expect(form).toMatch(/name="former" value="true" checked/);
    const id = closed?.currentRevisionId ?? '';
    expect(await page(`/edit/elm-park/revisions/${id}`)).toContain('former: true');

    const restored = await postForm(
      `/edit/elm-park/revisions/${open?.currentRevisionId ?? ''}/restore`,
      {},
      { visitor },
    );
    expect(restored.status).toBe(303);
    expect(await repo.getPage('elm-park')).not.toHaveProperty('former');
    expect(await page('/elm-park')).not.toContain('Former');
    expect(await page('/')).not.toContain('data-history');
    expect(await kindOnMap()).toBeUndefined();
    for (const path of listings) expect(await page(path), path).not.toContain('No longer here');
  });

  it('stores that an event series has ended, and keeps the mark if the page becomes a place', async () => {
    const visitor = await signedIn();
    const repo = new D1PageRepository(env.DB);
    const series = {
      type: 'event-series',
      place_type: '',
      event_category_1: 'festival',
      area: 'old-town',
      lat: '40.001',
      lng: '-100.002',
    };
    const save = async (fields: Record<string, string>) => {
      const base = (await repo.getPage('elm-park'))?.currentRevisionId ?? '';
      const answer = await publish(visitor, { ...series, base_revision_id: base, ...fields });
      expect(answer.status).toBe(303);
    };
    const page = async (path: string) => (await get(path)).text();
    const listings = ['/areas/old-town', '/events/festival'] as const;

    await save({});
    expect(await page('/')).not.toContain('data-history');
    expect(await page('/map/places.geojson')).not.toContain('"kind"');

    await save({ former: 'true' });
    expect((await repo.getPage('elm-park'))?.former).toBe(true);
    expect(await currentSource('elm-park')).toContain('former: true\n');
    expect(await page('/')).toContain('data-history="1"');
    expect(await page('/map/places.geojson')).toContain('"kind":"ended"');
    expect(await page('/elm-park')).toContain('<span class="badge">Ended</span>');
    for (const path of listings)
      expect(await page(path), path).toContain('<h3>No longer taking place</h3>');

    await save({ type: 'place', former: 'true' });
    expect(await page('/map/places.geojson')).toContain('"kind":"former"');
    expect(await page('/elm-park')).toContain('<span class="badge">Former</span>');
    expect(await page('/areas/old-town')).toContain('<h3>No longer here</h3>');
    expect(await page('/events/festival')).not.toContain('<h3>');

    await save({});
    expect(await page('/')).not.toContain('data-history');
    for (const path of listings) expect(await page(path), path).not.toContain('No longer');
  });

  it('stores the other place types, and keeps each choice after a problem', async () => {
    const visitor = await signedIn();
    const chosen = { other_place_type_1: '', other_place_type_2: 'restaurant' };
    const refused = await publish(visitor, { ...chosen, place_type: '' });
    expect(refused.status).toBe(422);
    const html = await refused.text();
    expect(html).toContain(
      '<li id="problem-1"><a href="#f-other-place-type-1">“Also listed as” needs a “Place type”</a></li>',
    );
    const menu = (n: number) =>
      html.split(`name="other_place_type_${n}"`)[1]?.split('</select>')[0];
    expect(menu(1)).toContain('<option value="" selected>');
    expect(menu(2)).toContain('<option value="restaurant" selected>');

    expect((await publish(visitor, chosen)).status).toBe(303);
    expect(await currentSource('elm-park')).toContain('other_place_types:\n  - restaurant\n');
    const editor = await (await get('/edit/elm-park', { visitor })).text();
    expect(editor.split('name="other_place_type_1"')[1]?.split('</select>')[0]).toContain(
      '<option value="restaurant" selected>',
    );
  });

  it('stores the event categories, and keeps each choice after a problem', async () => {
    const visitor = await signedIn();
    const chosen = { event_category_1: '', event_category_2: 'festival' };
    const event = { ...chosen, type: 'event', place_type: '' };
    const refused = await publish(visitor, { ...event, event_category_1: 'castle' });
    expect(refused.status).toBe(422);
    const html = await refused.text();
    expect(html).toContain(
      '<li id="problem-1"><a href="#f-event-category-1">“Event categories” has &quot;castle&quot;, which is not',
    );
    expect(html).toContain('<option value="festival" selected>');
    expect((await publish(visitor, event)).status).toBe(303);
    expect(await currentSource('elm-park')).toContain('event_categories:\n  - festival\n');
  });

  it('keeps the values of another kind of page in the form, and stores none of them', async () => {
    const base = await seedPark();
    const visitor = await signedIn();
    const switched = {
      base_revision_id: base,
      type: 'event',
      place_type: 'park',
      other_place_type_1: 'restaurant',
      event_category_1: 'festival',
      address_street: '1 Hill Street',
      former: 'true',
    };
    const preview = await publish(visitor, { ...switched, action: 'preview' });
    expect(preview.status).toBe(200);
    const failed = await publish(visitor, { ...switched, lat: 'north' });
    expect(failed.status).toBe(422);
    for (const html of [await preview.text(), await failed.text()]) {
      expect(html).toContain('<option value="event" selected>');
      expect(html).toContain('<option value="park" selected>');
      expect(html).toContain('value="1 Hill Street"');
      // The note is about the published page, which has none of the new values.
      expect(html).toContain('removes them: Place type. The history');
      expect(html).not.toContain('f-type-note-2');
    }
    expect((await publish(visitor, switched)).status).toBe(303);
    const stored = await currentSource('elm-park');
    expect(stored).toContain('type: event\nevent_categories:\n  - festival\n');
    expect(stored).not.toMatch(/place_type|former|address/);
    // The version before still has them.
    expect((await new D1PageRepository(env.DB).getRevision(base))?.source).toContain('place_type');
  });

  it('names what the version has that someone else published meanwhile', async () => {
    const base = await seedPark();
    const visitor = await signedIn();
    const edit = { base_revision_id: base, address_street: '1 Hill Street' };
    expect((await publish(visitor, edit)).status).toBe(303);
    for (const [form, status] of [
      [{ body: 'Mine.' }, 409],
      [{ action: 'preview' }, 200],
    ] as const) {
      const response = await publish(visitor, { base_revision_id: base, ...form });
      expect(response.status).toBe(status);
      expect(await response.text()).toContain('removes them: Place type, Street address. The');
    }
  });

  it('has no note about what gets lost on a page that is not published', async () => {
    const visitor = await signedIn();
    const response = await publish(visitor, { action: 'preview', address_street: '1 Hill Street' });
    expect(response.status).toBe(200);
    expect(await response.text()).not.toContain('f-type-note');
  });

  it('refuses an edit that changes nothing', async () => {
    const base = await seedPark();
    const response = await publish(await signedIn(), { base_revision_id: base });
    expect(response.status).toBe(422);
    expect(await response.text()).toContain('This edit changes nothing on the page');
  });

  it('treats a suspended account as signed out, and keeps the text', async () => {
    const response = await publish(await signedIn('trusted', { status: 'suspended' }), {
      body: 'Kept text.',
    });
    expect(response.status).toBe(401);
    expect(await response.text()).toContain('Kept text.');
  });

  it('shows what changed when someone else published first, and keeps the text', async () => {
    const base = await seedPark();
    await submitRevision(
      makeDeps({ newId: () => 'rev-park-2' }),
      revision('elm-park', park.replace('Green.', 'Green, with a pond.')),
    );
    const visitor = await signedIn();
    const response = await publish(visitor, {
      base_revision_id: base,
      body: 'Green. Has benches.\n',
    });
    expect(response.status).toBe(409);
    const html = await response.text();
    expect(html).toContain('Someone else changed this page');
    expect(html).toContain(
      '<li class="diff-removed"><del>Green.</del></li><li class="diff-added"><ins>Green, with a pond.</ins></li>',
    );
    expect(html).toContain('name="base_revision_id" value="rev-park-2"');
    expect(html).toContain('Green. Has benches.\n</textarea>');

    // Publishing again from the form, now based on the newer revision, works.
    const again = await publish(visitor, {
      base_revision_id: 'rev-park-2',
      body: 'Green, with a pond. Has benches.\n',
    });
    expect(again.status).toBe(303);
  });

  it('keeps a description page’s title even if the form changes it', async () => {
    const visitor = await signedIn();
    const response = await publish(
      visitor,
      {
        title: 'Renamed',
        type: 'place',
        place_type: 'park',
        area: 'riverside',
        body: 'The old streets.',
      },
      'areas/old-town',
    );
    expect(response.status).toBe(303);
    expect(response.headers.get('location')).toBe('/areas/old-town');
    expect(await currentSource('areas/old-town')).toBe(
      '---\ntitle: Old Town\ntype: description\n---\n\nThe old streets.',
    );
    const history = await get('/edit/areas/old-town/history');
    expect(history.status).toBe(200);
    expect(await history.text()).toContain('<a href="/areas/old-town">');
  });
});

describe('history and restore', () => {
  async function twoVersions() {
    const first = await seedPark();
    await submitRevision(
      makeDeps({ newId: () => 'rev-park-2' }),
      revision('elm-park', park.replace('Green.', 'Vandalized!'), { summary: 'oops' }),
    );
    return first;
  }

  it('lists every revision, newest first, for anyone', async () => {
    await twoVersions();
    const response = await get('/edit/elm-park/history');
    expect(response.status).toBe(200);
    const html = await response.text();
    expect(html).toContain('History of “Elm Park”');
    expect(html.indexOf('/edit/elm-park/revisions/rev-park-2')).toBeLessThan(
      html.indexOf('/edit/elm-park/revisions/rev-park-1'),
    );
    expect(html).toContain('<span class="badge">Current</span>');
    expect(html).toContain('<p>oops</p>');
  });

  it('answers 404 for the history of a page with no revisions or a bad slug', async () => {
    expect((await get('/edit/nowhere/history')).status).toBe(404);
    expect((await get('/edit/api/history')).status).toBe(404);
  });

  it('shows one revision as a diff, with restore only for signed-in visitors', async () => {
    await twoVersions();
    const anonymous = await (await get('/edit/elm-park/revisions/rev-park-2')).text();
    expect(anonymous).toContain('<li class="diff-removed"><del>Green.</del></li>');
    expect(anonymous).not.toContain('Restore this version');

    const visitor = await signedIn();
    const current = await (await get('/edit/elm-park/revisions/rev-park-2', { visitor })).text();
    expect(current).toContain('the current version');
    expect(current).not.toContain('Restore this version');
    const old = await (await get('/edit/elm-park/revisions/rev-park-1', { visitor })).text();
    expect(old).toContain('The first version');
    expect(old).toContain('Restore this version');
  });

  it('answers 404 for a revision of another page', async () => {
    await twoVersions();
    expect((await get('/edit/other/revisions/rev-park-1')).status).toBe(404);
    expect((await get('/edit/elm-park/revisions/nope')).status).toBe(404);
  });

  it('restores an old version as a new revision', async () => {
    await twoVersions();
    const visitor = await signedIn();
    const response = await postForm('/edit/elm-park/revisions/rev-park-1/restore', {}, { visitor });
    expect(response.status).toBe(303);
    expect(await currentSource('elm-park')).toBe(park);
    const summary = await env.DB.prepare(
      "SELECT summary FROM revisions WHERE author_id = 'u-trusted'",
    ).first<string>('summary');
    expect(summary).toMatch(/^Restored the version of .+ by System$/);
    expect(await env.DB.prepare('SELECT COUNT(*) AS n FROM revisions').first('n')).toBe(3);
  });

  it('restores an old version of a description page under the current name', async () => {
    const text = (body: string) => source({ title: 'Old Town', type: 'description' }, body);
    await submitRevision(
      makeDeps({ newId: () => 'rev-ot-1' }),
      revision('areas/old-town', text('First.')),
    );
    await submitRevision(
      makeDeps({ newId: () => 'rev-ot-2' }),
      revision('areas/old-town', text('Second.')),
    );
    await env.DB.prepare(
      "UPDATE vocabulary SET name = 'Historic Old Town' WHERE kind = 'area' AND slug = 'old-town'",
    ).run();
    const response = await postForm(
      '/edit/areas/old-town/revisions/rev-ot-1/restore',
      {},
      { visitor: await signedIn() },
    );
    expect(response.status).toBe(303);
    expect(await currentSource('areas/old-town')).toBe(
      '---\ntitle: Historic Old Town\ntype: description\n---\n\nFirst.',
    );
  });

  it('explains why a restore failed', async () => {
    await seedPark();
    await submitRevision(
      makeDeps({ newId: () => 'rev-park-2' }),
      revision('elm-park', park.replace('Green.', 'Blue.')),
    );
    await submitRevision(makeDeps({ newId: () => 'rev-park-3' }), revision('elm-park', park));
    const response = await postForm(
      '/edit/elm-park/revisions/rev-park-1/restore',
      {},
      { visitor: await signedIn() },
    );
    expect(response.status).toBe(422);
    expect(await response.text()).toContain('This edit changes nothing on the page');
  });

  it('explains a failed restore or approval in the words of the editor', async () => {
    await seedPark();
    const visitor = await signedIn();
    // Versions from before the site got its vocabulary.
    const old = source({ title: 'Elm Park', type: 'place', place_type: 'castle' });
    await env.DB.batch(
      ['published', 'pending'].map((status) =>
        env.DB.prepare(
          `INSERT INTO revisions (id, page_slug, author_id, source, status, created_at)
           VALUES (?, 'elm-park', ?, ?, ?, '2020-01-01T00:00:00.000Z')`,
        ).bind(`rev-${status}`, visitor.id, old, status),
      ),
    );
    const restored = await postForm(
      '/edit/elm-park/revisions/rev-published/restore',
      {},
      { visitor },
    );
    expect(restored.status).toBe(422);
    const approved = await postForm(
      '/admin/review/rev-pending',
      { action: 'approve' },
      { visitor },
    );
    expect(approved.status).toBe(409);
    for (const response of [restored, approved])
      expect(await response.text()).toContain(
        '<p>“Place type” has &quot;castle&quot;, which is not in this site&#39;s place types</p>',
      );
  });

  it('sends a signed-out visitor to sign in before a restore', async () => {
    await twoVersions();
    const response = await postForm('/edit/elm-park/revisions/rev-park-1/restore', {});
    expect(response.status).toBe(303);
    expect(response.headers.get('location')).toBe(
      '/login?next=%2Fedit%2Felm-park%2Frevisions%2Frev-park-1',
    );
  });

  it('refuses to restore a revision that never went live', async () => {
    await seedPark();
    await submitRevision(
      makeDeps({ newId: () => 'rev-pending' }),
      revision('elm-park', park.replace('Green.', 'Spam'), {
        author: { id: 'system', trustLevel: 'new', publishedEditCount: 0, status: 'active' },
      }),
    );
    const response = await postForm(
      '/edit/elm-park/revisions/rev-pending/restore',
      {},
      { visitor: await signedIn() },
    );
    expect(response.status).toBe(404);
  });
});

describe('the review queue', () => {
  async function pendingEdit(): Promise<void> {
    await seedPark();
    await submitRevision(
      makeDeps({ newId: () => 'rev-pending' }),
      revision('elm-park', park.replace('Green.', 'Green, by a newcomer.'), {
        author: { id: 'system', trustLevel: 'new', publishedEditCount: 0, status: 'active' },
        summary: 'my first edit',
      }),
    );
  }

  it('is only for trusted editors', async () => {
    expect((await get('/admin/review')).status).toBe(303);
    const response = await get('/admin/review', { visitor: await signedIn('new') });
    expect(response.status).toBe(403);
    const post = await postForm(
      '/admin/review/x',
      { action: 'approve' },
      { visitor: await signedIn('new', { id: 'n2' }) },
    );
    expect(post.status).toBe(403);
  });

  it('lists pending edits with their changes', async () => {
    await pendingEdit();
    const html = await (
      await get('/admin/review', { visitor: await signedIn('moderator') })
    ).text();
    expect(html).toContain('<a href="/elm-park">Elm Park</a>');
    expect(html).toContain('<p>my first edit</p>');
    expect(html).toContain('<ins>Green, by a newcomer.</ins>');
    expect(html).toContain('value="approve"');
  });

  it('shows the review link to trusted editors only', async () => {
    const trusted = await (await get('/account', { visitor: await signedIn('trusted') })).text();
    expect(trusted).toContain('<a href="/admin/review">No edits wait for review</a>');
    const newcomer = await (await get('/account', { visitor: await signedIn('new') })).text();
    expect(newcomer).not.toContain('/admin/review');
  });

  it('approves an edit: publishes, renders and records it', async () => {
    await pendingEdit();
    const moderator = await signedIn('moderator');
    const response = await postForm(
      '/admin/review/rev-pending',
      { action: 'approve' },
      { visitor: moderator },
    );
    expect(response.status).toBe(303);
    expect(await currentSource('elm-park')).toContain('Green, by a newcomer.');
    expect(await (await env.CONTENT.get('html/elm-park.html'))?.text()).toContain(
      'Green, by a newcomer.',
    );
    const audit = await env.DB.prepare('SELECT actor_id, action, target FROM audit_log').all();
    expect(audit.results).toEqual([
      { actor_id: moderator.id, action: 'revision.approve', target: 'rev-pending' },
    ]);
    const empty = await (await get('/admin/review', { visitor: moderator })).text();
    expect(empty).toContain('Nothing is waiting for review.');
  });

  it('rejects an edit', async () => {
    await pendingEdit();
    const moderator = await signedIn('moderator');
    await postForm('/admin/review/rev-pending', { action: 'reject' }, { visitor: moderator });
    expect(
      await env.DB.prepare("SELECT status FROM revisions WHERE id = 'rev-pending'").first('status'),
    ).toBe('rejected');
    expect(await currentSource('elm-park')).toBe(park);
  });

  it('cannot approve an edit whose page changed since', async () => {
    await pendingEdit();
    await submitRevision(
      makeDeps({ newId: () => 'rev-park-2' }),
      revision('elm-park', park.replace('Green.', 'Blue.')),
    );
    const moderator = await signedIn('moderator');
    const html = await (await get('/admin/review', { visitor: moderator })).text();
    expect(html).toContain('cannot be approved as it is');
    expect(html).not.toContain('value="approve"');
    const response = await postForm(
      '/admin/review/rev-pending',
      { action: 'approve' },
      { visitor: moderator },
    );
    expect(response.status).toBe(409);
    expect(await response.text()).toContain('approving it would undo the newer edit');
  });

  it('ignores unknown actions and unknown revisions', async () => {
    await pendingEdit();
    const moderator = await signedIn('moderator');
    expect(
      (await postForm('/admin/review/rev-pending', { action: 'shrug' }, { visitor: moderator }))
        .status,
    ).toBe(303);
    expect(
      await env.DB.prepare("SELECT status FROM revisions WHERE id = 'rev-pending'").first('status'),
    ).toBe('pending');
    expect(
      (await postForm('/admin/review/nope', { action: 'approve' }, { visitor: moderator })).status,
    ).toBe(404);
    expect(
      (
        await postForm(
          '/admin/review/rev-pending',
          { action: 'approve', csrf: 'x' },
          { visitor: moderator },
        )
      ).status,
    ).toBe(303);
  });
});

describe('the JSON write API', () => {
  function postJson(
    body: string,
    visitor: Visitor | null,
    contentType = 'application/json',
    slug = 'elm-park',
  ) {
    const headers = new Headers({ origin: ORIGIN, 'content-type': contentType });
    if (visitor) headers.set('cookie', visitor.cookie);
    return call(
      new Request(`${ORIGIN}/api/pages/${slug}/revisions`, { method: 'POST', headers, body }),
    );
  }

  it('publishes a description page under its storage slug', async () => {
    const visitor = await signedIn();
    const text = '---\ntitle: Park\ntype: description\n---\n\nGreen spaces.';
    const body = JSON.stringify({ source: text, baseRevisionId: null });
    const response = await postJson(body, visitor, 'application/json', 'types/park');
    expect(await response.json()).toMatchObject({ ok: true, status: 'published' });
    expect(await currentSource('types/park')).toBe(text);
  });

  it('needs a signed-in visitor, JSON and a well-formed body', async () => {
    expect((await postJson('{}', null)).status).toBe(401);
    const visitor = await signedIn();
    expect((await postJson('{}', visitor, 'text/plain')).status).toBe(415);
    expect((await postJson('not json', visitor)).status).toBe(400);
    expect((await postJson(JSON.stringify({ source: park }), visitor)).status).toBe(400);
    expect(
      (await postJson(JSON.stringify({ source: park, baseRevisionId: null, summary: 5 }), visitor))
        .status,
    ).toBe(400);
  });

  it('publishes, holds for review and reports conflicts', async () => {
    const trusted = await signedIn();
    const created = await postJson(JSON.stringify({ source: park, baseRevisionId: null }), trusted);
    expect(created.status).toBe(200);
    expect(await created.json()).toMatchObject({ ok: true, status: 'published' });

    const stale = await postJson(
      JSON.stringify({ source: park.replace('Green', 'Blue'), baseRevisionId: null }),
      trusted,
    );
    expect(stale.status).toBe(409);

    const invalid = await postJson(
      JSON.stringify({ source: 'no frontmatter', baseRevisionId: null, summary: 'x' }),
      trusted,
    );
    expect(invalid.status).toBe(422);

    // Only the form drops what the kind of page cannot have. A source must be right.
    for (const key of [
      'place_type: park',
      'other_place_types: [park]',
      'address: { street: 1 Hill Street }',
      'event_categories: [festival]',
    ]) {
      const source = `---\ntitle: Elm Park\ntype: topic\n${key}\n---\n\nText.`;
      const wrong = await postJson(JSON.stringify({ source, baseRevisionId: null }), trusted);
      expect(wrong.status, key).toBe(422);
      expect(JSON.stringify(await wrong.json())).toContain('is only allowed on');
    }

    const page = await new D1PageRepository(env.DB).getPage('elm-park');
    const pending = await postJson(
      JSON.stringify({
        source: park.replace('Green', 'Blue'),
        baseRevisionId: page?.currentRevisionId,
      }),
      await signedIn('new'),
    );
    expect(pending.status).toBe(202);
  });
});

describe('pages and links that lead to the editor', () => {
  it('offers to create a missing page from its 404 page', async () => {
    const html = await (await get('/willow-bridge')).text();
    expect(html).toContain(
      '<a class="button" href="/edit?title=willow%20bridge">Create this page</a>',
    );
    const listing = await (await get('/tags/none')).text();
    expect(listing).not.toContain('Create this page');
  });

  it('links each page to its editor and history', async () => {
    await seedPark();
    const html = await (await get('/elm-park')).text();
    expect(html).toMatch(/href="\/edit\/elm-park">.*Edit this page<\/a>/);
  });
});
