// Web Push: message encryption (RFC 8291, aes128gcm) and VAPID sign-in (RFC 8292), using only Web Crypto
// and fetch, so it runs the same in Supabase (Deno) and in Node (scripts/test-webpush.mjs). No imports.

export interface PushTarget {
  endpoint: string;
  p256dh: string; // the browser's public key, base64url
  auth: string; // the browser's auth secret, base64url
}
export interface VapidKeys {
  publicKey: string; // base64url, 65-byte uncompressed P-256 point (the browser gets the same value)
  privateKey: string; // base64url, 32-byte P-256 private scalar
  subject: string; // mailto: or https: contact for the push services
}

const enc = new TextEncoder();

export function b64uDecode(s: string): Uint8Array {
  const bin = atob(s.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (s.length % 4)) % 4));
  return Uint8Array.from(bin, (c) => c.charCodeAt(0));
}
export function b64uEncode(a: ArrayBuffer | Uint8Array): string {
  let s = '';
  for (const x of new Uint8Array(a)) s += String.fromCharCode(x);
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}
function concat(...parts: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
}

export async function hkdf(
  salt: Uint8Array,
  ikm: Uint8Array,
  info: Uint8Array,
  bytes: number
): Promise<Uint8Array> {
  const key = await crypto.subtle.importKey('raw', ikm, 'HKDF', false, ['deriveBits']);
  return new Uint8Array(
    await crypto.subtle.deriveBits({ name: 'HKDF', hash: 'SHA-256', salt, info }, key, bytes * 8)
  );
}

// One aes128gcm record: salt(16) | record size(4) | key id length(1) | our public key(65) | ciphertext.
export async function encryptPayload(
  plaintext: Uint8Array,
  target: Pick<PushTarget, 'p256dh' | 'auth'>
): Promise<Uint8Array> {
  const uaPublic = b64uDecode(target.p256dh);
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const local = (await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, [
    'deriveBits',
  ])) as CryptoKeyPair;
  const asPublic = new Uint8Array(await crypto.subtle.exportKey('raw', local.publicKey));
  const uaKey = await crypto.subtle.importKey(
    'raw',
    uaPublic,
    { name: 'ECDH', namedCurve: 'P-256' },
    false,
    []
  );
  const shared = new Uint8Array(
    await crypto.subtle.deriveBits({ name: 'ECDH', public: uaKey }, local.privateKey, 256)
  );

  const ikm = await hkdf(
    b64uDecode(target.auth),
    shared,
    concat(enc.encode('WebPush: info\0'), uaPublic, asPublic),
    32
  );
  const cek = await hkdf(salt, ikm, enc.encode('Content-Encoding: aes128gcm\0'), 16);
  const nonce = await hkdf(salt, ikm, enc.encode('Content-Encoding: nonce\0'), 12);
  const key = await crypto.subtle.importKey('raw', cek, 'AES-GCM', false, ['encrypt']);
  // 0x02 marks the last (only) record.
  const cipher = new Uint8Array(
    await crypto.subtle.encrypt({ name: 'AES-GCM', iv: nonce }, key, concat(plaintext, new Uint8Array([2])))
  );

  const header = new Uint8Array(21);
  header.set(salt);
  new DataView(header.buffer).setUint32(16, 4096);
  header[20] = asPublic.length;
  return concat(header, asPublic, cipher);
}

export async function vapidAuthorization(endpoint: string, vapid: VapidKeys): Promise<string> {
  const pub = b64uDecode(vapid.publicKey);
  const jwk = {
    kty: 'EC',
    crv: 'P-256',
    x: b64uEncode(pub.slice(1, 33)),
    y: b64uEncode(pub.slice(33, 65)),
    d: vapid.privateKey,
  };
  const key = await crypto.subtle.importKey('jwk', jwk, { name: 'ECDSA', namedCurve: 'P-256' }, false, [
    'sign',
  ]);
  const part = (o: unknown) => b64uEncode(enc.encode(JSON.stringify(o)));
  const unsigned = `${part({ typ: 'JWT', alg: 'ES256' })}.${part({
    aud: new URL(endpoint).origin,
    exp: Math.floor(Date.now() / 1000) + 12 * 3600,
    sub: vapid.subject,
  })}`;
  // Web Crypto returns the raw r|s signature, which is what ES256 JWTs use.
  const sig = await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, key, enc.encode(unsigned));
  return `vapid t=${unsigned}.${b64uEncode(sig)}, k=${vapid.publicKey}`;
}

// 201 = delivered to the push service; 404/410 = the device unsubscribed (delete it).
export async function sendWebPush(target: PushTarget, payload: string, vapid: VapidKeys): Promise<Response> {
  const body = await encryptPayload(enc.encode(payload), target);
  return fetch(target.endpoint, {
    method: 'POST',
    headers: {
      Authorization: await vapidAuthorization(target.endpoint, vapid),
      'Content-Encoding': 'aes128gcm',
      'Content-Type': 'application/octet-stream',
      TTL: String(24 * 3600),
      Urgency: 'high',
    },
    body,
  });
}
