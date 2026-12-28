import { describe, expect, it } from 'vitest';
import { MAX_REASON_LENGTH, checkProtectionEdit } from '../src/index.js';

const open = { needsApproval: false };
const protectedPage = { needsApproval: true };

describe('checkProtectionEdit', () => {
  it('takes the opposite of what the page has, with a reason', () => {
    expect(checkProtectionEdit(open, 'true', ' The rules\r\nfor everyone ')).toEqual({
      ok: true,
      needsApproval: true,
      reason: 'The rules\nfor everyone',
    });
    expect(checkProtectionEdit(protectedPage, 'false', 'Calm again')).toEqual({
      ok: true,
      needsApproval: false,
      reason: 'Calm again',
    });
  });

  it.each([
    [open, 'false', /is not protected now/],
    [protectedPage, 'true', /is protected already/],
    [open, '', /choose whether/],
    [open, 'on', /choose whether/],
  ])('refuses %j with "%s"', (page, input, problem) => {
    const result = checkProtectionEdit(page, input, 'Because');
    expect(result).toEqual({ ok: false, errors: [expect.stringMatching(problem)] });
  });

  it('needs a reason of limited length, and lists every problem', () => {
    const errors = (reason: string, input = 'true') => {
      const result = checkProtectionEdit(open, input, reason);
      return result.ok ? [] : result.errors;
    };
    expect(errors(' \n ')).toEqual([expect.stringContaining('other moderators')]);
    expect(errors('x'.repeat(MAX_REASON_LENGTH))).toEqual([]);
    expect(errors('x'.repeat(MAX_REASON_LENGTH + 1))).toHaveLength(1);
    expect(errors('', 'maybe')).toHaveLength(2);
  });
});
