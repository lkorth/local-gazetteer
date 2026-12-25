import type { RelyingParty } from '@local-gazetteer/core';
import { MAX_PASSKEYS, PASSKEY_CHALLENGE_TTL_MS } from '@local-gazetteer/core';
import type {
  AuthenticationResponseJSON,
  AuthenticatorTransport,
  PublicKeyCredentialCreationOptionsJSON,
  PublicKeyCredentialRequestOptionsJSON,
  RegistrationResponseJSON,
} from '@simplewebauthn/server';

/**
 * What passkeys need from the WebAuthn specification (decision 0019). The library reads the CBOR
 * and checks the signatures. Nothing here touches the database.
 */

/**
 * Loads the library with the first request that needs it. It takes about a tenth of a second,
 * and most isolates only serve pages.
 */
const loadLibrary = () => import('@simplewebauthn/server');
const loadHelpers = () => import('@simplewebauthn/server/helpers');

/** EdDSA, ES256 and RS256. Every authenticator supports one of them. */
const ALGORITHMS = [-8, -7, -257];

/**
 * The longest answer of a browser. One with no certificates has about a thousand characters, and
 * nothing longer should reach the CBOR parser.
 */
const MAX_ANSWER_LENGTH = 16 * 1024;

/** What the library makes as a challenge: 32 random bytes, base64url. */
const CHALLENGE = /^[\w-]{43}$/;

/** The longest credential id of the specification, 1023 bytes, in base64url. */
const MAX_CREDENTIAL_ID_LENGTH = 1364;

/** How a browser reaches an authenticator. A value from a newer specification is left out. */
const TRANSPORTS = ['ble', 'hybrid', 'internal', 'nfc', 'smart-card', 'usb'];

/** What the browser needs to sign in with any passkey that it has for this site. */
export async function signInOptions(
  party: RelyingParty,
): Promise<PublicKeyCredentialRequestOptionsJSON> {
  const { generateAuthenticationOptions } = await loadLibrary();
  return generateAuthenticationOptions({
    rpID: party.id,
    userVerification: 'required',
    timeout: PASSKEY_CHALLENGE_TTL_MS,
  });
}

export interface PasskeyOwner {
  /** Random bytes, base64url. The passkey keeps them, and they say nothing about the person. */
  handle: string;
  /** What the browser shows when it asks which passkey to use. Only the device keeps it. */
  email: string;
  displayName: string;
  /** The passkeys that the account has here, so that one device does not get two. */
  passkeys: readonly { credentialId: string; transports: readonly string[] }[];
}

/** What the browser needs to make a passkey. */
export async function addOptions(
  party: RelyingParty,
  siteName: string,
  owner: PasskeyOwner,
): Promise<PublicKeyCredentialCreationOptionsJSON> {
  const [{ generateRegistrationOptions }, { isoBase64URL }] = await Promise.all([
    loadLibrary(),
    loadHelpers(),
  ]);
  return generateRegistrationOptions({
    rpName: siteName,
    rpID: party.id,
    userID: isoBase64URL.toBuffer(owner.handle),
    userName: owner.email,
    userDisplayName: owner.displayName,
    // Nobody here decides by the maker of a device, so the browser need not tell.
    attestationType: 'none',
    authenticatorSelection: { residentKey: 'required', userVerification: 'required' },
    excludeCredentials: owner.passkeys.slice(0, MAX_PASSKEYS).map((p) => ({
      id: p.credentialId,
      transports: p.transports as AuthenticatorTransport[],
    })),
    supportedAlgorithmIDs: ALGORITHMS,
    timeout: PASSKEY_CHALLENGE_TTL_MS,
  });
}

/** An answer whose signature nobody checked yet. */
export interface Answer<T> {
  /** The challenge that the browser says it answers. */
  challenge: string;
  response: T;
}

/** Reads the answer to `signInOptions`. Null if it is not one. */
export function readSignInAnswer(text: string): Promise<Answer<AuthenticationResponseJSON> | null> {
  return readAnswer(text, ['clientDataJSON', 'authenticatorData', 'signature', 'userHandle']);
}

/** Reads the answer to `addOptions`. Null if it is not one. */
export function readAddAnswer(text: string): Promise<Answer<RegistrationResponseJSON> | null> {
  return readAnswer(text, ['clientDataJSON', 'attestationObject']);
}

async function readAnswer<T extends AuthenticationResponseJSON | RegistrationResponseJSON>(
  text: string,
  fields: readonly string[],
): Promise<Answer<T> | null> {
  if (text.length > MAX_ANSWER_LENGTH) return null;
  const { decodeClientDataJSON } = await loadHelpers();
  try {
    const answer = JSON.parse(text);
    const parts = [answer.id, answer.rawId, answer.type, ...fields.map((f) => answer.response[f])];
    if (!parts.every((part) => typeof part === 'string' && part !== '')) return null;
    const { challenge, crossOrigin } = decodeClientDataJSON(answer.response.clientDataJSON);
    // No page of ours is in a frame. The library lets this pass if the browser does not say which
    // site is around the frame.
    if (crossOrigin) return null;
    return typeof challenge === 'string' && CHALLENGE.test(challenge)
      ? { challenge, response: answer }
      : null;
  } catch {
    return null;
  }
}

/** A new passkey that belongs to the person at the browser. */
export interface VerifiedPasskey {
  credentialId: string;
  publicKey: Uint8Array;
  signCount: number;
  transports: string[];
}

/**
 * Checks the answer to `addOptions`: the challenge, the origin, the relying party, the type, that
 * a person was there and proved who they are, and the key. Null if anything is wrong.
 */
export async function verifyAdded(
  party: RelyingParty,
  { challenge, response }: Answer<RegistrationResponseJSON>,
): Promise<VerifiedPasskey | null> {
  const [{ verifyRegistrationResponse }, { decodeAttestationObject, isoBase64URL }] =
    await Promise.all([loadLibrary(), loadHelpers()]);
  try {
    // We asked for no certificates, and browsers then remove them. An answer that has some is
    // refused, because checking them can make the library open an address that they name.
    const attestation = decodeAttestationObject(
      isoBase64URL.toBuffer(response.response.attestationObject),
    );
    const format = attestation.get('fmt');
    const signedByItself = format === 'packed' && !attestation.get('attStmt').get('x5c');
    if (format !== 'none' && !signedByItself) return null;

    const result = await verifyRegistrationResponse({
      response,
      expectedChallenge: challenge,
      expectedOrigin: party.origin,
      expectedRPID: party.id,
      requireUserVerification: true,
      supportedAlgorithmIDs: ALGORITHMS,
    });
    if (!result.verified) return null;
    const { id, publicKey, counter } = result.registrationInfo.credential;
    if (!id || id.length > MAX_CREDENTIAL_ID_LENGTH) return null;
    const { transports } = response.response as { transports?: unknown };
    return {
      credentialId: id,
      publicKey,
      signCount: counter,
      transports: Array.isArray(transports) ? TRANSPORTS.filter((t) => transports.includes(t)) : [],
    };
  } catch {
    // The library throws for everything that it refuses, malformed CBOR too.
    return null;
  }
}

/**
 * Checks the answer to `signInOptions` with the key of the passkey that it names, in the same way
 * as `verifyAdded`. Returns the new signature counter, or null if anything is wrong. The counter
 * itself is up to the caller, because the library would refuse one that does not rise.
 */
export async function verifySignIn(
  party: RelyingParty,
  { challenge, response }: Answer<AuthenticationResponseJSON>,
  passkey: { credentialId: string; publicKey: Uint8Array<ArrayBuffer> },
): Promise<{ signCount: number } | null> {
  const { verifyAuthenticationResponse } = await loadLibrary();
  try {
    const { verified, authenticationInfo } = await verifyAuthenticationResponse({
      response,
      expectedChallenge: challenge,
      expectedOrigin: party.origin,
      expectedRPID: party.id,
      requireUserVerification: true,
      credential: { id: passkey.credentialId, publicKey: passkey.publicKey, counter: 0 },
    });
    return verified ? { signCount: authenticationInfo.newCounter } : null;
  } catch {
    return null;
  }
}
