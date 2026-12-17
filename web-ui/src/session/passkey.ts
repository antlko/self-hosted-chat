/**
 * WebAuthn PRF plumbing for the passkey unlock (docs/SECURITY.md app lock, docs/PROTOCOL.md "passkey wrap"). Local only: nothing here
 * touches the network; the PRF output never leaves this module except as the return value of `createPrf` / `getPrf`.
 */
import { type Bytes, copy } from '../crypto/bytes';
import { randomBytes } from '../crypto';
import { EngineError } from '../engine/errors';

/** Test seam. The default calls `navigator.credentials` with `{ publicKey }`. Results are the raw `PublicKeyCredential` objects. */
export interface WebAuthnApi {
  create(o: PublicKeyCredentialCreationOptions): Promise<unknown>;
  get(o: PublicKeyCredentialRequestOptions): Promise<unknown>;
}

export const browserWebAuthn = (): WebAuthnApi | undefined => {
  const c = (globalThis as { navigator?: Navigator }).navigator?.credentials;
  if (!c || typeof c.create !== 'function' || typeof c.get !== 'function') return undefined;
  return {
    create: (o) => navigator.credentials.create({ publicKey: o }),
    get: (o) => navigator.credentials.get({ publicKey: o }),
  };
};

/** The rpId a passkey made now would get (WebAuthn defaults to the page's hostname). '' when there is none (IP literals are refused by WebAuthn). */
export function currentRpId(): string {
  const h = (globalThis as { location?: { hostname?: string } }).location?.hostname ?? '';
  if (!h || /^[0-9.]+$/.test(h) || h.includes(':')) return '';
  return h;
}

interface PrfExt {
  prf?: { enabled?: boolean; results?: { first?: ArrayBuffer | ArrayBufferView } };
}
const toBytes = (v: ArrayBuffer | ArrayBufferView): Bytes => (ArrayBuffer.isView(v) ? copy(new Uint8Array(v.buffer, v.byteOffset, v.byteLength)) : copy(new Uint8Array(v)));

function ext(cred: unknown): PrfExt['prf'] {
  const c = cred as { getClientExtensionResults?: () => PrfExt } | null;
  return c?.getClientExtensionResults?.().prf;
}
function rawId(cred: unknown): Bytes {
  const id = (cred as { rawId?: ArrayBuffer } | null)?.rawId;
  if (!id) throw new EngineError('PASSKEY_FAILED', 'no credential id');
  return toBytes(id);
}
/** authenticatorData flags byte (offset 32): BS (backed up) is bit 4. */
function backedUp(cred: unknown): boolean {
  try {
    const r = (cred as { response?: { getAuthenticatorData?: () => ArrayBuffer; authenticatorData?: ArrayBuffer } }).response;
    const ad = r?.getAuthenticatorData?.() ?? r?.authenticatorData;
    return !!ad && new Uint8Array(ad).length > 32 && (new Uint8Array(ad)[32]! & 0x10) !== 0;
  } catch {
    return false;
  }
}

/** Where the credential lives (internal = this device, hybrid = a phone, usb / nfc / ble = a key): shown next to "no PRF" so a report says which authenticator answered. */
function transportsOf(cred: unknown): string {
  try {
    const t = (cred as { response?: { getTransports?: () => string[] } }).response?.getTransports?.();
    return t && t.length > 0 ? t.join('+') : 'unknown';
  } catch {
    return 'unknown';
  }
}

/** Maps a WebAuthn rejection: dismissed prompt = CANCELLED (never counted), anything else = FAILED. */
export function mapWebAuthnError(e: unknown): EngineError {
  if (e instanceof EngineError) return e;
  const n = (e as { name?: string } | null)?.name;
  if (n === 'NotAllowedError' || n === 'AbortError') return new EngineError('PASSKEY_CANCELLED');
  if (n === 'NotSupportedError' || n === 'SecurityError') return new EngineError('PASSKEY_UNSUPPORTED');
  return new EngineError('PASSKEY_FAILED', n === 'InvalidStateError' ? 'invalid state' : 'passkey error');
}

const evalOf = (salt: Uint8Array) => ({ prf: { eval: { first: salt } } });

export interface Created {
  credId: Bytes;
  prf: Bytes;
  backedUp: boolean;
}

/** Creates the credential. A missing PRF result with `enabled: true` (some Safari) triggers one `get()`; `enabled` not true = PASSKEY_UNSUPPORTED. */
export async function createPrf(api: WebAuthnApi, rpName: string, rpId: string, salt: Bytes): Promise<Created> {
  let cred: unknown;
  try {
    cred = await api.create({
      rp: { name: rpName },
      user: { id: randomBytes(16), name: rpName, displayName: rpName },
      challenge: randomBytes(32),
      pubKeyCredParams: [
        { type: 'public-key', alg: -7 },
        { type: 'public-key', alg: -257 },
      ],
      attestation: 'none',
      authenticatorSelection: { residentKey: 'preferred', userVerification: 'required' },
      extensions: evalOf(salt),
      timeout: 120_000,
    } as PublicKeyCredentialCreationOptions);
  } catch (e) {
    throw mapWebAuthnError(e);
  }
  if (!cred) throw new EngineError('PASSKEY_CANCELLED');
  const credId = rawId(cred);
  const bs = backedUp(cred);
  const p = ext(cred);
  if (p?.enabled !== true && !p?.results?.first) {
    await forget(rpId, credId);
    throw new EngineError('PASSKEY_UNSUPPORTED', `no PRF from the authenticator (prf: ${p === undefined ? 'absent' : JSON.stringify(p)}, transports: ${transportsOf(cred)})`);
  }
  if (p?.results?.first) return { credId, prf: toBytes(p.results.first), backedUp: bs };
  let prf: Bytes;
  try {
    prf = await getPrf(api, credId, salt); // second tap
  } catch (e) {
    if (e instanceof EngineError && e.code === 'PASSKEY_UNSUPPORTED') await forget(rpId, credId);
    throw e;
  }
  return { credId, prf, backedUp: bs };
}

export async function getPrf(api: WebAuthnApi, credId: Bytes, salt: Bytes): Promise<Bytes> {
  let cred: unknown;
  try {
    cred = await api.get({
      challenge: randomBytes(32),
      allowCredentials: [{ type: 'public-key', id: credId }],
      userVerification: 'required',
      extensions: evalOf(salt),
      timeout: 120_000,
    } as PublicKeyCredentialRequestOptions);
  } catch (e) {
    throw mapWebAuthnError(e);
  }
  if (!cred) throw new EngineError('PASSKEY_CANCELLED');
  const first = ext(cred)?.results?.first;
  if (!first) throw new EngineError('PASSKEY_UNSUPPORTED', 'no PRF result');
  return toBytes(first);
}

/** Best effort: tell the credential manager the passkey is gone (hides an orphan). Never throws. */
export async function forget(rpId: string, credId: Uint8Array): Promise<void> {
  try {
    const pk = (globalThis as { PublicKeyCredential?: { signalUnknownCredential?: (o: { rpId: string; credentialId: string }) => Promise<void> } }).PublicKeyCredential;
    if (typeof pk?.signalUnknownCredential !== 'function') return;
    let s = '';
    for (const b of credId) s += String.fromCharCode(b);
    await pk.signalUnknownCredential({ rpId, credentialId: btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '') });
  } catch {
    /* best effort */
  }
}

/** Why the last probe said what it said (shown next to the disabled row, so a report names the reason without a console). */
let probeWhy = '';
export const probeReason = (): string => probeWhy;

/** 'yes' = platform authenticator + PRF reported; 'no' = certainly not; 'unknown' = UV authenticator exists, PRF cannot be probed (try it). */
export async function probeSupport(api: WebAuthnApi | undefined): Promise<'yes' | 'no' | 'unknown'> {
  probeWhy = '';
  if (!api) return (probeWhy = 'no WebAuthn'), 'no';
  if (!currentRpId()) return (probeWhy = 'no secure origin'), 'no';
  const PKC = (globalThis as { PublicKeyCredential?: { isUserVerifyingPlatformAuthenticatorAvailable?: () => Promise<boolean>; getClientCapabilities?: () => Promise<Record<string, boolean>> } }).PublicKeyCredential;
  if (!PKC) return (probeWhy = 'no PublicKeyCredential'), 'no';
  try {
    if (typeof PKC.isUserVerifyingPlatformAuthenticatorAvailable === 'function' && !(await PKC.isUserVerifyingPlatformAuthenticatorAvailable())) return (probeWhy = 'no platform authenticator with user verification'), 'no';
    if (typeof PKC.getClientCapabilities === 'function') {
      const prf = (await PKC.getClientCapabilities())['extension:prf'];
      if (prf === true) return 'yes';
      if (prf === false) return (probeWhy = 'the browser reports no PRF support'), 'no';
    }
  } catch {
    /* fall through */
  }
  return 'unknown';
}
