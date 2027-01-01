import type { GazetteerConfig } from '@local-gazetteer/core';
import { D1PageRepository } from './d1-repository.js';

/**
 * Whether the configuration names a privacy page that nobody has published. Every page of the site
 * then links to nothing. A page can't be deleted, so this is so only until someone writes it.
 */
export async function isPrivacyPageMissing(
  db: D1Database,
  config: GazetteerConfig,
): Promise<boolean> {
  const { privacyPage } = config.site;
  return privacyPage !== undefined && !(await new D1PageRepository(db).getPage(privacyPage.slug));
}

/** For the scheduled job. The admin page that updates all pages says the same. */
export async function warnAboutMissingPrivacyPage(
  db: D1Database,
  config: GazetteerConfig,
): Promise<void> {
  if (await isPrivacyPageMissing(db, config))
    console.warn(
      `site.privacyPage names the page "${config.site.privacyPage?.slug}", which does not exist. Every page links to it, so write it or remove the setting.`,
    );
}
