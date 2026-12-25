/** What a form does with the passkey: `data-passkey`. */
export type Ceremony = 'sign-in' | 'add';

/** A problem that the server explained, in words for the person. */
export class ServerProblem extends Error {}

/**
 * The options for the browser from an answer of the server. Throws a `ServerProblem` with the
 * server's own words if it refused, or with ours if the answer is something else.
 */
export async function readOptions<T>(response: Pick<Response, 'ok' | 'json'>): Promise<T> {
  const body: unknown = await response.json().catch(() => null);
  if (response.ok && body) return body as T;
  const { message } = (body ?? {}) as { message?: unknown };
  throw new ServerProblem(
    typeof message === 'string'
      ? message
      : 'The site cannot use passkeys right now. Try again in a few minutes.',
  );
}

/**
 * Says what went wrong. A browser reports a closed dialog, a timeout and a missing passkey with
 * the same error, on purpose, so the message has to fit all of them.
 */
export function problemMessage(error: unknown, ceremony: Ceremony): string {
  if (error instanceof ServerProblem) return error.message;
  const name = error instanceof Error ? error.name : '';
  // `fetch` throws a TypeError if there is no connection.
  if (name === 'TypeError') return 'The site did not answer. Check your connection and try again.';
  if (ceremony === 'sign-in')
    return name === 'NotAllowedError' || name === 'AbortError'
      ? 'No passkey was used. If you have none on this device, ask for a sign-in link above.'
      : 'This browser could not use a passkey. Ask for a sign-in link above.';
  if (name === 'InvalidStateError') return 'This device already has a passkey for your account.';
  if (name === 'NotAllowedError' || name === 'AbortError')
    return 'No passkey was added. Try again when you are ready.';
  if (name === 'ConstraintError' || name === 'NotSupportedError')
    return 'This device cannot keep a passkey for this site. It needs a screen lock or a PIN.';
  return 'This browser could not add a passkey.';
}
