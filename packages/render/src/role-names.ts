import type { TrustLevel } from '@local-gazetteer/core';

/** The roles in the words of the site. */
export const ROLE_NAMES: Readonly<Record<TrustLevel, string>> = {
  new: 'New',
  trusted: 'Trusted editor',
  moderator: 'Moderator',
  admin: 'Admin',
};
