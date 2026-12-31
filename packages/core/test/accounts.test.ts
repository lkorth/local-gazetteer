import { describe, expect, it } from 'vitest';
import {
  MAX_REASON_LENGTH,
  assignableLevels,
  canManageAccounts,
  checkAccountEdit,
  checkNewAccount,
  normalizeReason,
} from '../src/index.js';

const active = { trustLevel: 'trusted', status: 'active' } as const;
const suspended = { trustLevel: 'trusted', status: 'suspended' } as const;

describe('canManageAccounts', () => {
  it('lets only admins change accounts', () => {
    expect((['new', 'trusted', 'moderator', 'admin'] as const).filter(canManageAccounts)).toEqual([
      'admin',
    ]);
  });
});

describe('assignableLevels', () => {
  it('offers every level for an active account, and no higher one for a suspended account', () => {
    expect(assignableLevels(active)).toEqual(['new', 'trusted', 'moderator', 'admin']);
    expect(assignableLevels(suspended)).toEqual(['new', 'trusted']);
  });
});

describe('checkAccountEdit', () => {
  it('accepts a new role or a new status with a reason', () => {
    expect(checkAccountEdit(active, { trustLevel: 'admin' }, ' Runs the site \r\n too ')).toEqual({
      ok: true,
      edit: { trustLevel: 'admin' },
      reason: 'Runs the site \n too',
    });
    expect(checkAccountEdit(active, { status: 'suspended' }, 'Spam')).toEqual({
      ok: true,
      edit: { status: 'suspended' },
      reason: 'Spam',
    });
    expect(checkAccountEdit(suspended, { status: 'active' }, 'Sorted out').ok).toBe(true);
    expect(checkAccountEdit(suspended, { trustLevel: 'new' }, 'Start again').ok).toBe(true);
  });

  it.each([
    [active, { trustLevel: 'owner' }, 'Choose a role.'],
    [active, { trustLevel: 'trusted' }, 'This account already has that role. Choose another one.'],
    [
      suspended,
      { trustLevel: 'moderator' },
      'A suspended account can’t get a higher role. Lift the suspension first.',
    ],
    [active, { status: '' }, 'Choose to suspend the account or to lift the suspension.'],
    [active, { status: 'active' }, 'This account isn’t suspended.'],
    [suspended, { status: 'suspended' }, 'This account is already suspended.'],
  ])('refuses %j with %j', (account, input, error) => {
    expect(checkAccountEdit(account, input, 'Because')).toEqual({ ok: false, errors: [error] });
  });

  it('needs a reason that is not too long', () => {
    expect(checkAccountEdit(active, { status: 'suspended' }, ' \r\n ')).toEqual({
      ok: false,
      errors: ['Give a reason so other admins understand the change.'],
    });
    const edit = (length: number) =>
      checkAccountEdit(active, { status: 'suspended' }, 'x'.repeat(length));
    expect(edit(MAX_REASON_LENGTH).ok).toBe(true);
    expect(edit(MAX_REASON_LENGTH + 1)).toEqual({
      ok: false,
      errors: ['Your reason must be 500 characters or fewer.'],
    });
  });

  it('reports every problem at once', () => {
    expect(checkAccountEdit(active, { trustLevel: '' }, '')).toMatchObject({
      errors: [expect.any(String), expect.any(String)],
    });
  });
});

describe('normalizeReason', () => {
  it('counts a line break as one character, as browsers do', () => {
    expect(normalizeReason('a\r\nb\rc')).toBe('a\nb\nc');
  });
});

describe('checkNewAccount', () => {
  it('gives the address the form that sign-in compares', () => {
    expect(checkNewAccount({ email: ' Rosa@Anytown.Example ', trustLevel: 'trusted' })).toEqual({
      ok: true,
      email: 'rosa@anytown.example',
      trustLevel: 'trusted',
    });
  });

  it('never gives a role above trusted', () => {
    for (const trustLevel of ['moderator', 'admin', 'Trusted', ''])
      expect(checkNewAccount({ email: 'rosa@anytown.example', trustLevel })).toEqual({
        ok: false,
        errors: ['Choose a role.'],
      });
  });

  it('names every problem at once', () => {
    const result = checkNewAccount({ email: 'rosa', trustLevel: '' });
    expect(result).toEqual({
      ok: false,
      errors: ['Enter a full email address, such as name@example.com.', 'Choose a role.'],
    });
  });
});
