/** One email. Plain text only. */
export interface MailMessage {
  to: string;
  subject: string;
  text: string;
}

/**
 * Sends email. The engine needs it for sign-in links. An instance passes its own mailer to
 * `createWorker`, for example one that calls its email provider's API.
 */
export interface Mailer {
  /**
   * Sends one message, or rejects. The engine logs the error, so it must not contain the address,
   * the subject or the text. Many providers repeat the address in their answers.
   */
  send(message: MailMessage): Promise<void>;
}

export interface StoredMessage extends MailMessage {
  sentAt: string;
}

const DEV_MAIL_PREFIX = 'dev-mail/';
const DEV_MAILBOX_LIMIT = 50;

/**
 * Development only: keeps each message in the local R2 bucket instead of sending it, so
 * sign-in works with no mail service. `/login/dev-mailbox` shows them. The server turns this
 * on only for `LOCAL_DEV` on a local host name (see `isLocalHostname`).
 */
export class DevMailbox implements Mailer {
  constructor(
    private readonly bucket: R2Bucket,
    private readonly now: () => Date = () => new Date(),
  ) {}

  async send(message: MailMessage): Promise<void> {
    const sentAt = this.now().toISOString();
    // Keys sort by time. The random part keeps two messages in one millisecond apart.
    const key = `${DEV_MAIL_PREFIX}${sentAt}-${crypto.randomUUID()}.json`;
    const stored: StoredMessage = { ...message, sentAt };
    await this.bucket.put(key, JSON.stringify(stored), {
      httpMetadata: { contentType: 'application/json' },
    });
    console.log(`dev mailbox: "${message.subject}". Read it at /login/dev-mailbox`);
  }

  /** The newest messages first. */
  async list(): Promise<StoredMessage[]> {
    const keys: string[] = [];
    let cursor: string | undefined;
    do {
      const page = await this.bucket.list({
        prefix: DEV_MAIL_PREFIX,
        ...(cursor ? { cursor } : {}),
      });
      keys.push(...page.objects.map((o) => o.key));
      cursor = page.truncated ? page.cursor : undefined;
    } while (cursor);
    const newest = keys.sort().reverse().slice(0, DEV_MAILBOX_LIMIT);
    const messages = await Promise.all(
      newest.map(async (key) => (await this.bucket.get(key))?.json<StoredMessage>()),
    );
    return messages.filter((m): m is StoredMessage => m !== undefined);
  }
}

/**
 * True for host names that only this machine or its local network can reach. The
 * development mailbox shows sign-in links, so it must never answer on a public host, even
 * if `LOCAL_DEV` is set by mistake in production.
 */
export function isLocalHostname(hostname: string): boolean {
  const host = hostname.replace(/^\[|\]$/g, '').toLowerCase();
  if (host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local')) return true;
  if (host === '::1') return true;
  const octets = host.split('.');
  // Plain decimal octets only: Number() also reads "", "1e0" and "0x7f".
  if (octets.length !== 4 || octets.some((o) => !/^(?:0|[1-9]\d{0,2})$/.test(o))) return false;
  const parts = octets.map(Number);
  if (parts.some((p) => p > 255)) return false;
  const [a, b] = parts as [number, number, number, number];
  return a === 127 || a === 10 || (a === 192 && b === 168) || (a === 172 && b >= 16 && b <= 31);
}
