// Self-test for supabase/functions/send-push/webpush.ts: plays the browser's side (decrypts the message
// with the device keys, RFC 8291) and checks the VAPID signature with the public key. No network.
// Run: node scripts/test-webpush.mjs
import assert from 'node:assert/strict';
import {
  b64uDecode,
  b64uEncode,
  encryptPayload,
  hkdf,
  vapidAuthorization,
} from '../supabase/functions/send-push/webpush.ts';

const enc = new TextEncoder();
const subtle = crypto.subtle;

// A "browser": its ECDH key pair and auth secret, as PushManager.subscribe() would make them.
const ua = await subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits']);
const uaPublic = new Uint8Array(await subtle.exportKey('raw', ua.publicKey));
const auth = crypto.getRandomValues(new Uint8Array(16));

const message = JSON.stringify({
  id: 'n1',
  title: 'Priyansh asked for your help',
  body: 'Logo · Divyang – ₹ test',
  link: '/requests',
});
const body = await encryptPayload(enc.encode(message), {
  p256dh: b64uEncode(uaPublic),
  auth: b64uEncode(auth),
});

// Receiver side.
const salt = body.slice(0, 16);
const rs = new DataView(body.buffer, body.byteOffset).getUint32(16);
const idlen = body[20];
const asPublic = body.slice(21, 21 + idlen);
assert.equal(rs, 4096);
assert.equal(idlen, 65);
const asKey = await subtle.importKey('raw', asPublic, { name: 'ECDH', namedCurve: 'P-256' }, false, []);
const shared = new Uint8Array(await subtle.deriveBits({ name: 'ECDH', public: asKey }, ua.privateKey, 256));
const info = new Uint8Array([...enc.encode('WebPush: info\0'), ...uaPublic, ...asPublic]);
const ikm = await hkdf(auth, shared, info, 32);
const cek = await hkdf(salt, ikm, enc.encode('Content-Encoding: aes128gcm\0'), 16);
const nonce = await hkdf(salt, ikm, enc.encode('Content-Encoding: nonce\0'), 12);
const key = await subtle.importKey('raw', cek, 'AES-GCM', false, ['decrypt']);
const plain = new Uint8Array(
  await subtle.decrypt({ name: 'AES-GCM', iv: nonce }, key, body.slice(21 + idlen))
);
assert.equal(plain.at(-1), 2, 'last-record delimiter');
assert.equal(new TextDecoder().decode(plain.slice(0, -1)), message);
assert.ok(body.length < 4096, 'fits one push message');

// VAPID: a fresh key pair in the same format as the stored secrets.
const pair = await subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
const vapid = {
  publicKey: b64uEncode(await subtle.exportKey('raw', pair.publicKey)),
  privateKey: (await subtle.exportKey('jwk', pair.privateKey)).d,
  subject: 'https://example.test/',
};
const header = await vapidAuthorization('https://fcm.googleapis.com/fcm/send/abc', vapid);
const [, jwt, k] = header.match(/^vapid t=([^,]+), k=(.+)$/);
assert.equal(k, vapid.publicKey);
const [h, p, s] = jwt.split('.');
const claims = JSON.parse(new TextDecoder().decode(b64uDecode(p)));
assert.equal(claims.aud, 'https://fcm.googleapis.com');
assert.equal(claims.sub, vapid.subject);
assert.ok(
  claims.exp > Date.now() / 1000 && claims.exp <= Date.now() / 1000 + 24 * 3600,
  'expires within 24 h (Apple, Google rule)'
);
const ok = await subtle.verify(
  { name: 'ECDSA', hash: 'SHA-256' },
  pair.publicKey,
  b64uDecode(s),
  enc.encode(`${h}.${p}`)
);
assert.ok(ok, 'VAPID signature verifies with the public key');

console.log('webpush: encryption round-trip and VAPID signature ok');
