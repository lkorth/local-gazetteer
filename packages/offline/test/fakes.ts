import type { Browser } from '../src/keeper.js';

export const ORIGIN = 'https://gazetteer.anytown.example';

/** A `Cache` in memory, with the parts that the keeper uses. */
class FakeCache {
  readonly entries = new Map<string, Response>();
  full = false;
  /** Waits before each change, so that a test can let two of them overlap. */
  delay = async (): Promise<void> => undefined;

  async match(key: string | Request): Promise<Response | undefined> {
    return this.entries.get(urlOf(key))?.clone();
  }
  async put(key: string | Request, response: Response): Promise<void> {
    if (this.full) throw new DOMException('No room', 'QuotaExceededError');
    if (response.status === 206) throw new TypeError('A cache takes no partial answer');
    await this.delay();
    this.entries.set(urlOf(key), response);
  }
  async delete(key: string | Request): Promise<boolean> {
    return this.entries.delete(urlOf(key));
  }
  async keys(): Promise<Request[]> {
    // The keeper reads only the address. A real `Request` for each one makes the tests slow.
    return [...this.entries.keys()].map((url) => ({ url }) as Request);
  }
}

const urlOf = (key: string | Request) => (typeof key === 'string' ? key : key.url);

/** A browser with a site behind it. Set `online` to false to cut the connection. */
export class FakeBrowser implements Browser {
  readonly origin = ORIGIN;
  readonly stores = new Map<string, FakeCache>();
  readonly requested: string[] = [];
  /** What the server answers, by path. Anything else is a 404. */
  readonly site = new Map<string, () => Response | Promise<Response>>();
  online = true;
  clock = Date.parse('2026-12-20T12:00:00.000Z');

  readonly caches = { open: async (name: string) => this.store(name) as unknown as Cache };

  store(name: string): FakeCache {
    let store = this.stores.get(name);
    if (!store) this.stores.set(name, (store = new FakeCache()));
    return store;
  }

  /** The paths in a cache, with the query. */
  paths(name: string): string[] {
    return [...this.store(name).entries.keys()].map((url) => url.slice(ORIGIN.length));
  }

  readonly fetch = async (input: string | Request): Promise<Response> => {
    const path = urlOf(input).slice(ORIGIN.length);
    this.requested.push(path);
    if (!this.online) throw new TypeError('Failed to fetch');
    return this.site.get(path)?.() ?? new Response('Not found', { status: 404 });
  };

  readonly now = () => new Date((this.clock += 1000));
}

export const picture = (body = 'picture') =>
  new Response(body, { headers: { 'content-type': 'image/jpeg' } });

export function htmlPage(body: string, headers: Record<string, string> = {}): Response {
  return new Response(body, {
    headers: { 'content-type': 'text/html; charset=utf-8', ...headers },
  });
}
