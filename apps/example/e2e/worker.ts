import { createWorker } from '@local-gazetteer/server';
import config from '../gazetteer.config.js';

/**
 * The Worker of the end-to-end tests: the Anytown site as it is, and the same site with limits by
 * location at `limited.localhost` (decision 0028). Both have the same pages and the same cache, so
 * nothing that one of them refuses may show on the other.
 *
 * On a local server, a cookie says where the visitor is: `local-location=CA-ON`.
 */
const open = createWorker(config);
const limited = createWorker({
  ...config,
  geoGate: {
    read: { countries: ['US'], label: 'the United States' },
    edit: { regions: ['US-XX'] },
    searchEngines: ['google', 'bing'],
  },
});

export default {
  ...open,
  fetch: (request, env, ctx) => {
    const { hostname } = new URL(request.url);
    return (hostname === 'limited.localhost' ? limited : open).fetch?.(
      request,
      env,
      ctx,
    ) as Promise<Response>;
  },
} satisfies ExportedHandler<Parameters<NonNullable<typeof open.fetch>>[1]>;
