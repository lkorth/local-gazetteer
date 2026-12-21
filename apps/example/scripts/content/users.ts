import type { TrustLevel } from '@local-gazetteer/core';

export interface SeedUser {
  id: string;
  displayName: string;
  trustLevel: TrustLevel;
}

/** Fictional editors. The `new` account's edits land in the review queue. */
export const SEED_USERS: readonly SeedUser[] = [
  { id: 'u-dot', displayName: 'Dot at the Library', trustLevel: 'moderator' },
  { id: 'u-millrat', displayName: 'mill_rat', trustLevel: 'trusted' },
  { id: 'u-alum88', displayName: 'millers_alum_88', trustLevel: 'trusted' },
  { id: 'u-ferris', displayName: 'Coach Ferris', trustLevel: 'trusted' },
  { id: 'u-ron', displayName: 'riverside_ron', trustLevel: 'trusted' },
  { id: 'u-liars', displayName: 'Liars Club Secretary', trustLevel: 'trusted' },
  { id: 'u-extension', displayName: 'County Extension Office', trustLevel: 'admin' },
  { id: 'u-newbie', displayName: 'newbie_neighbor', trustLevel: 'new' },
];

export const ACTIVE_EDITORS = SEED_USERS.filter((u) => u.trustLevel !== 'new');
export const NEW_EDITOR = SEED_USERS.find((u) => u.trustLevel === 'new') as SeedUser;
