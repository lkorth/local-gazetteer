import type { LinkNetwork } from '@local-gazetteer/server';

/** The days of the checks of links to other sites, so far apart that the third one decides. */
export const LINK_CHECKS = [8, 5, 1];

/** The pages that are gone on other sites. */
const GONE = ['https://prairie-timetables.example/1961/anytown'];
/** The sites that are gone. */
const GONE_HOSTS = ['silent-screens.example'];

/**
 * Other sites as the seed has them, so that Anytown has broken links to look at. Nothing here uses the
 * network, and `pnpm dev` checks no links.
 */
export const LINK_NETWORK: LinkNetwork = {
  addressesOf: async (host) => (GONE_HOSTS.includes(host) ? 'no-host' : ['93.184.216.34']),
  fetch: async (address) => new Response(null, { status: GONE.includes(address) ? 404 : 200 }),
};
