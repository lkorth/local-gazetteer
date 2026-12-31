import type { AddedLevel, TrustLevel } from '@local-gazetteer/core';

export interface SeedUser {
  id: string;
  displayName: string;
  trustLevel: TrustLevel;
  /** A fictional address under anytown.example. Sign in as this editor through the dev mailbox. */
  email: string;
}

/** Fictional editors. The `new` account's edits land in the review queue. */
export const SEED_USERS: readonly SeedUser[] = [
  {
    id: 'u-dot',
    displayName: 'Dot at the Library',
    trustLevel: 'moderator',
    email: 'dot@anytown.example',
  },
  {
    id: 'u-millrat',
    displayName: 'mill_rat',
    trustLevel: 'trusted',
    email: 'millrat@anytown.example',
  },
  {
    id: 'u-alum88',
    displayName: 'millers_alum_88',
    trustLevel: 'trusted',
    email: 'alum88@anytown.example',
  },
  {
    id: 'u-ferris',
    displayName: 'Coach Ferris',
    trustLevel: 'trusted',
    email: 'ferris@anytown.example',
  },
  {
    id: 'u-ron',
    displayName: 'riverside_ron',
    trustLevel: 'trusted',
    email: 'ron@anytown.example',
  },
  {
    id: 'u-liars',
    displayName: 'Liars Club Secretary',
    trustLevel: 'trusted',
    email: 'liars@anytown.example',
  },
  {
    id: 'u-extension',
    displayName: 'County Extension Office',
    trustLevel: 'admin',
    email: 'extension@anytown.example',
  },
  {
    id: 'u-newbie',
    displayName: 'newbie_neighbor',
    trustLevel: 'new',
    email: 'newbie@anytown.example',
  },
];

export const ACTIVE_EDITORS = SEED_USERS.filter((u) => u.trustLevel !== 'new');
export const NEW_EDITOR = SEED_USERS.find((u) => u.trustLevel === 'new') as SeedUser;
export const MODERATOR = SEED_USERS.find((u) => u.trustLevel === 'moderator') as SeedUser;
export const TRUSTED_EDITOR = SEED_USERS.find((u) => u.trustLevel === 'trusted') as SeedUser;
export const ADMIN = SEED_USERS.find((u) => u.trustLevel === 'admin') as SeedUser;

/** Someone whom the admin added and who hasn't signed in yet, so there is no account. */
export const ADDED_PERSON: { email: string; trustLevel: AddedLevel } = {
  email: 'juniper@anytown.example',
  trustLevel: 'trusted',
};
