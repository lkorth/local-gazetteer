import { isoBase64URL, isoCBOR } from '@simplewebauthn/server/helpers';

/** What a test breaks in an answer. The rest is right. */
export interface AnswerOptions {
  /** The page that asked. */
  origin?: string;
  /** The host name that the authenticator signs for. */
  rpId?: string;
  type?: string;
  userPresent?: boolean;
  userVerified?: boolean;
  /** Without it, the counter rises by `step`. */
  counter?: number;
  crossOrigin?: boolean;
  /** The page around the frame. Safari leaves it out. */
  topOrigin?: string;
  /** Extension data of the authenticator, in CBOR. */
  extensions?: Uint8Array;
}

export interface AddAnswerOptions extends AnswerOptions {
  /** The attestation statement. Browsers send none, because we ask for none. */
  attestation?: { fmt: string; attStmt: Map<string, unknown> };
  /** The id outside the signed data. */
  outerId?: string;
}

const FLAG = { userPresent: 1, userVerified: 4, hasKey: 64, hasExtensions: 128 };

const encode = (text: string) => new TextEncoder().encode(text);
const base64url = (bytes: Uint8Array) => isoBase64URL.fromBuffer(new Uint8Array(bytes));

function concat(...parts: Uint8Array[]): Uint8Array<ArrayBuffer> {
  return new Uint8Array(parts.flatMap((part) => [...part]));
}

const sha256 = async (bytes: Uint8Array<ArrayBuffer>) =>
  new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));

/** WebCrypto writes a signature as two numbers of 32 bytes, and WebAuthn as DER. */
function toDer(signature: Uint8Array): Uint8Array {
  const integer = (bytes: Uint8Array) => {
    const start = bytes.findIndex((byte) => byte !== 0);
    const digits = [...bytes.slice(start)];
    if ((digits[0] ?? 0) > 127) digits.unshift(0);
    return [2, digits.length, ...digits];
  };
  const body = [...integer(signature.slice(0, 32)), ...integer(signature.slice(32))];
  return new Uint8Array([48, body.length, ...body]);
}

/** An authenticator and its browser, for the tests of passkeys. */
export class Authenticator {
  readonly credentialId: string;
  counter = 0;
  handle = '';

  private constructor(
    private readonly keys: CryptoKeyPair,
    private readonly id: Uint8Array,
    /** 0 for a passkey that syncs between devices. */
    private readonly step: number,
  ) {
    this.credentialId = base64url(id);
  }

  static async create(options: { step?: number; id?: Uint8Array } = {}): Promise<Authenticator> {
    const keys = (await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, [
      'sign',
      'verify',
    ])) as CryptoKeyPair;
    const id = options.id ?? crypto.getRandomValues(new Uint8Array(32));
    return new Authenticator(keys, id, options.step ?? 0);
  }

  /** Answers the options to add a passkey, as the text that the form sends. */
  async add(
    options: { challenge: string; rp: { id: string }; user: { id: string } },
    broken: AddAnswerOptions = {},
  ): Promise<string> {
    this.handle = options.user.id;
    const jwk = (await crypto.subtle.exportKey('jwk', this.keys.publicKey)) as JsonWebKey;
    const key = isoCBOR.encode(
      new Map<number, number | Uint8Array>([
        [1, 2],
        [3, -7],
        [-1, 1],
        [-2, isoBase64URL.toBuffer(jwk.x ?? '')],
        [-3, isoBase64URL.toBuffer(jwk.y ?? '')],
      ]) as never,
    );
    const authData = concat(
      await this.authenticatorData(options.rp.id, broken, FLAG.hasKey),
      new Uint8Array(16),
      new Uint8Array([this.id.length >> 8, this.id.length & 255]),
      this.id,
      key,
    );
    const { fmt, attStmt } = broken.attestation ?? { fmt: 'none', attStmt: new Map() };
    const attestationObject = isoCBOR.encode(
      new Map<string, unknown>([
        ['fmt', fmt],
        ['attStmt', attStmt],
        ['authData', authData],
      ]) as never,
    );
    return this.answer(
      {
        clientDataJSON: base64url(this.clientData('webauthn.create', options.challenge, broken)),
        attestationObject: base64url(attestationObject),
        transports: ['internal', 'hybrid', 'telepathy'],
      },
      broken.outerId,
    );
  }

  /** Answers the options to sign in. */
  async signIn(
    options: { challenge: string; rpId: string },
    broken: AnswerOptions = {},
  ): Promise<string> {
    const clientData = this.clientData('webauthn.get', options.challenge, broken);
    const authData = concat(
      await this.authenticatorData(
        options.rpId,
        broken,
        broken.extensions ? FLAG.hasExtensions : 0,
      ),
      broken.extensions ?? new Uint8Array(),
    );
    const signature = await crypto.subtle.sign(
      { name: 'ECDSA', hash: 'SHA-256' },
      this.keys.privateKey,
      concat(authData, await sha256(clientData)),
    );
    return this.answer({
      clientDataJSON: base64url(clientData),
      authenticatorData: base64url(authData),
      signature: base64url(toDer(new Uint8Array(signature))),
      userHandle: this.handle,
    });
  }

  private answer(response: Record<string, unknown>, id = this.credentialId): string {
    return JSON.stringify({
      id,
      rawId: id,
      type: 'public-key',
      response,
      clientExtensionResults: {},
    });
  }

  private clientData(type: string, challenge: string, broken: AnswerOptions) {
    return encode(
      JSON.stringify({
        type: broken.type ?? type,
        challenge,
        origin: broken.origin ?? 'https://anytown.example',
        crossOrigin: broken.crossOrigin ?? false,
        ...(broken.topOrigin ? { topOrigin: broken.topOrigin } : {}),
      }),
    );
  }

  private async authenticatorData(rpId: string, broken: AnswerOptions, flags: number) {
    this.counter = broken.counter ?? this.counter + this.step;
    const counter = new Uint8Array(4);
    new DataView(counter.buffer).setUint32(0, this.counter);
    return concat(
      await sha256(encode(broken.rpId ?? rpId)),
      new Uint8Array([
        flags |
          (broken.userPresent === false ? 0 : FLAG.userPresent) |
          (broken.userVerified === false ? 0 : FLAG.userVerified),
      ]),
      counter,
    );
  }
}
