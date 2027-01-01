import { describe, expect, it } from 'vitest';
import type { LinkHealth, LinkResult } from '../src/index.js';
import {
  CHECK_AGAIN_AFTER,
  CONFIRM_AFTER,
  FAILURES_UNTIL_BROKEN,
  RECHECK_BROKEN_AFTER,
  afterCheck,
  checkableAddress,
  hostToSpare,
  isPublicAddress,
  renderMarkdown,
} from '../src/index.js';

const SITE = 'https://anytown.example';
const check = (address: string) => checkableAddress(address, SITE);

describe('checkableAddress', () => {
  it.each([
    ['https://history.example/mill', 'https://history.example/mill'],
    ['http://history.example', 'http://history.example/'],
    ['https://history.example:443/a?b=c#part', 'https://history.example/a?b=c'],
    ['http://history.example:80/', 'http://history.example/'],
    ['HTTPS://History.Example/A', 'https://history.example/A'],
    ['https://münchen.example/ä', 'https://xn--mnchen-3ya.example/%C3%A4'],
    // Another site, although it ends like this one.
    ['https://library.anytown.example/', 'https://library.anytown.example/'],
    ['https://notanytown.example/', 'https://notanytown.example/'],
    // A dot at the end names the same host.
    ['https://history.example./mill', 'https://history.example/mill'],
    ['https://my_site.history.example/', 'https://my_site.history.example/'],
    // Names that look a little like numbers.
    ['https://127.0.0.1.history.example/', 'https://127.0.0.1.history.example/'],
    ['https://1871.example/', 'https://1871.example/'],
  ])('allows %s', (address, expected) => {
    expect(check(address)).toBe(expected);
  });

  it.each([
    ['another scheme', 'ftp://history.example/'],
    ['a script', 'javascript:alert(1)'],
    ['a file', 'file:///etc/passwd'],
    ['no address', 'history.example'],
    ['another port', 'https://history.example:8443/'],
    ['the port of the other scheme', 'http://history.example:443/'],
    ['a port of a database', 'http://history.example:5432/'],
    ['a user name', 'https://dot@history.example/'],
    ['a password', 'https://dot:secret@history.example/'],
    ['only a password', 'https://:secret@history.example/'],
    ['the site itself', 'https://anytown.example/admin'],
    ['the site without encryption', 'http://anytown.example/'],
    ['the site with www', 'https://www.anytown.example/'],
    ['the site with a dot', 'https://anytown.example./'],
    ['the site in capitals', 'https://ANYTOWN.example/'],
    ['IPv4', 'http://127.0.0.1/'],
    ['a public IPv4 address', 'http://8.8.8.8/'],
    ['IPv4 as one number', 'http://2130706433/'],
    ['IPv4 in hexadecimal', 'http://0x7f000001/'],
    ['IPv4 in octal', 'http://0177.0.0.1/'],
    ['IPv4 in mixed parts', 'http://0x7f.0.1/'],
    ['short IPv4', 'http://127.1/'],
    ['IPv4 with a dot', 'http://127.0.0.1./'],
    ['IPv4 in wide digits', 'http://１２７.０.０.１/'],
    ['IPv4 in percent signs', 'http://%31%32%37.0.0.1/'],
    ['the address of cloud metadata', 'http://169.254.169.254/latest/meta-data/'],
    ['IPv6', 'http://[::1]/'],
    ['IPv4 in IPv6', 'http://[::ffff:127.0.0.1]/'],
    ['a name without a dot', 'http://intranet/'],
    ['localhost', 'http://localhost/'],
    ['localhost with a dot', 'http://localhost./'],
    ['a name below localhost', 'http://x.localhost/'],
    ['a name of a local network', 'http://printer.local/'],
    ['an internal name', 'http://metadata.google.internal/'],
    ['a name of a router', 'http://router.home.arpa/'],
    ['an empty part', 'http://history..example/'],
    ['two dots at the end', 'https://history.example../'],
    ['IPv4 behind two dots at the end', 'http://0x7f.0.0.0x1../'],
    ['an apostrophe in the name', "https://a'b.example/"],
    ['an exclamation mark in the name', 'https://a!b.example/'],
    ['a hyphen at the start of a part', 'https://-a.example/'],
    ['a hyphen at the end of a part', 'https://a-.example/'],
    ['a part that is too long', `https://${'a'.repeat(64)}.example/`],
    ['a name that is too long', `https://${'abcdefg.'.repeat(32)}example/`],
    ['a number in the last part', 'https://history.e1/'],
    ['a very long address', `https://history.example/${'x'.repeat(2000)}`],
  ])('refuses %s', (_, address) => {
    expect(check(address)).toBeNull();
  });
});

describe('hostToSpare', () => {
  it('is the same for all addresses of a host', () => {
    for (const address of ['https://a.example/x', 'http://www.a.example/y', 'https://a.example./'])
      expect(hostToSpare(address)).toBe('a.example');
    expect(hostToSpare('https://b.a.example/')).toBe('b.a.example');
  });
});

describe('isPublicAddress', () => {
  it.each(['93.184.216.34', '8.8.8.8', '172.32.0.1', '2606:4700::1111', '2a00:1450:4001::1'])(
    'is true for %s',
    (ip) => {
      expect(isPublicAddress(ip)).toBe(true);
    },
  );

  it.each([
    '0.0.0.0',
    '10.1.2.3',
    '100.64.0.1',
    '127.0.0.1',
    '169.254.169.254',
    '172.16.0.1',
    '172.31.255.255',
    '192.168.1.1',
    '198.18.0.1',
    '224.0.0.1',
    '255.255.255.255',
    '::',
    '::1',
    '::ffff:127.0.0.1',
    '::ffff:8.8.8.8',
    '64:ff9b::7f00:1',
    'fc00::1',
    'fd12:3456::1',
    'fe80::1',
    'ff02::1',
    '2001:0:7f00::1',
    '2001:db8::1',
    '2002:7f00:1::',
    'history.example',
    '',
  ])('is false for %s', (ip) => {
    expect(isPublicAddress(ip)).toBe(false);
  });
});

describe('afterCheck', () => {
  const NEW: LinkHealth = { failures: 0, problem: null, failingSince: null };
  /** The state after these results, each at the time that the one before asked for. */
  function after(...results: LinkResult[]) {
    let now = 1_000;
    let state: LinkHealth = NEW;
    const times: number[] = [];
    for (const result of results) {
      const { nextCheckAt, ...rest } = afterCheck(state, result, now);
      times.push(nextCheckAt - now);
      state = rest;
      now = nextCheckAt;
    }
    return { ...state, isBroken: state.failures >= FAILURES_UNTIL_BROKEN, times };
  }

  it('calls a link broken after three failures on different days', () => {
    expect(after('not-found').isBroken).toBe(false);
    expect(after('not-found', 'not-found').isBroken).toBe(false);
    expect(after('not-found', 'no-host', 'not-found')).toEqual({
      failures: 3,
      problem: 'not-found',
      failingSince: 1_000,
      isBroken: true,
      times: [CONFIRM_AFTER, CONFIRM_AFTER, RECHECK_BROKEN_AFTER],
    });
    expect(CONFIRM_AFTER).toBeGreaterThan(24 * 60 * 60 * 1000);
  });

  it('starts again after the link worked once', () => {
    expect(after('not-found', 'not-found', 'works')).toMatchObject(NEW);
    expect(after('not-found', 'not-found', 'works', 'not-found').failures).toBe(1);
    expect(after('works').times).toEqual([CHECK_AGAIN_AFTER]);
  });

  it('never takes an unclear answer for a failure, or for a link that works', () => {
    expect(after('unclear', 'unclear', 'unclear', 'unclear')).toMatchObject(NEW);
    expect(after('not-found', 'unclear', 'not-found')).toMatchObject({
      failures: 2,
      times: [CONFIRM_AFTER, RECHECK_BROKEN_AFTER, CONFIRM_AFTER],
    });
    expect(after('no-host', 'no-host', 'no-host', 'unclear')).toMatchObject({
      isBroken: true,
      problem: 'no-host',
    });
  });
});

describe('renderMarkdown', () => {
  it('lists the links to other sites, in every form', () => {
    const { externalLinks } = renderMarkdown(
      [
        '[a](https://a.example/1) and [again](https://a.example/1), <https://b.example/>,',
        'https://c.example/x and [d][d], [own](/elm-park), [full](https://anytown.example/x),',
        '[mail](mailto:dot@a.example) `https://code.example/`[^1]',
        '',
        '[^1]: [Source](https://e.example/book "Book")',
        '',
        '[d]: https://d.example/',
      ].join('\n'),
      { siteOrigin: SITE },
    );
    expect(externalLinks).toEqual([
      'https://a.example/1',
      'https://b.example/',
      'https://c.example/x',
      'https://d.example/',
      'https://e.example/book',
    ]);
  });
});
