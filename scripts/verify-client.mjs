// Tiny API client used by scripts/verify-compose.sh. It talks to a running stack exactly like the web app does (REST + WebSocket) but
// sends OPAQUE envelopes: the server is blind to message content, so this is enough to prove that rows and blobs survive redeploys.
//
//   node scripts/verify-client.mjs seed   <baseUrl> <setupToken> <stateFile>   register the admin, create a chat, send N messages, upload a blob
//   node scripts/verify-client.mjs verify <baseUrl> <stateFile>                log in again with the saved key and check everything is still there
//
// Needs Node >= 20 and the `ws` package from web-ui (cd web-ui && npm ci).
import { createRequire } from 'node:module';
import { createHash, createPrivateKey, generateKeyPairSync, randomBytes, randomUUID, sign } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const WebSocket = createRequire(join(here, '..', 'web-ui', 'package.json'))('ws');
const MESSAGES = 25;
const BLOB_BYTES = 150_000;

const b64u = (b) => Buffer.from(b).toString('base64url');
const unb64u = (s) => Buffer.from(s, 'base64url');
const fail = (m) => {
  console.error(`verify-client: ${m}`);
  process.exit(1);
};

class Session {
  constructor(base, clientIp) {
    this.base = base.replace(/\/$/, '');
    // Origin must match the Host the proxy forwards (VERIFY_ORIGIN: the public https origin in tunnel mode)
    this.origin = process.env.VERIFY_ORIGIN ?? new URL(this.base).origin;
    this.cookie = '';
    this.setCookie = '';
    this.extra = {}; // tunnel mode: X-Test-Client-IP (the "real" client IP the stand-in proxy puts into the forwarding headers), X-Forwarded-For spoof
    if (clientIp) this.extra['X-Test-Client-IP'] = clientIp;
  }
  async req(method, path, body, raw) {
    const headers = { Origin: this.origin, ...this.extra };
    if (this.cookie) headers.Cookie = this.cookie;
    if (body !== undefined && !raw) headers['Content-Type'] = 'application/json';
    const r = await fetch(this.base + path, { method, headers, body: raw ? body : body === undefined ? undefined : JSON.stringify(body) });
    const sc = r.headers.get('set-cookie');
    if (sc) {
      this.cookie = sc.split(';')[0];
      this.setCookie = sc;
    }
    return r;
  }
  async json(method, path, body, okStatus = [200, 201]) {
    const r = await this.req(method, path, body);
    const t = await r.text();
    if (!okStatus.includes(r.status)) fail(`${method} ${path} -> ${r.status} ${t.slice(0, 200)}`);
    return t ? JSON.parse(t) : {};
  }
  /** Opens the WebSocket, sends hello, collects frames until `pong` (end of the hello burst). */
  async hello(cursors = []) {
    const ws = new WebSocket(this.base.replace(/^http/, 'ws') + '/ws', { headers: { Origin: this.origin, Cookie: this.cookie, ...this.extra } });
    const frames = [];
    const waiters = [];
    ws.on('message', (d) => {
      const f = JSON.parse(String(d));
      frames.push(f);
      for (const w of [...waiters]) w(f);
    });
    await new Promise((res, rej) => {
      ws.once('open', res);
      ws.once('error', rej);
    });
    const until = (pred, what, ms = 15000) =>
      new Promise((res, rej) => {
        const hit = frames.find(pred);
        if (hit) return res(hit);
        const t = setTimeout(() => rej(new Error(`timeout waiting for ${what}`)), ms);
        const w = (f) => {
          if (pred(f)) {
            clearTimeout(t);
            waiters.splice(waiters.indexOf(w), 1);
            res(f);
          }
        };
        waiters.push(w);
      });
    ws.send(JSON.stringify({ t: 'hello', cursors }));
    ws.send(JSON.stringify({ t: 'ping' }));
    await until((f) => f.t === 'pong', 'hello burst');
    return { ws, frames, until };
  }
}

async function login(s, st) {
  const ch = await s.json('POST', '/api/auth/challenge', { deviceId: st.deviceId });
  const key = createPrivateKey({ key: Buffer.from(st.privateKey, 'base64'), format: 'der', type: 'pkcs8' });
  const msg = Buffer.concat([Buffer.from('auth-v1'), Buffer.from(s.origin), unb64u(ch.nonce)]);
  const sig = sign('sha256', msg, { key, dsaEncoding: 'ieee-p1363' });
  await s.json('POST', '/api/auth/login', { deviceId: st.deviceId, nonce: ch.nonce, sig: b64u(sig) });
}

function newIdentity() {
  const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  const raw = (pub) => {
    const jwk = pub.export({ format: 'jwk' });
    return Buffer.concat([Buffer.from([4]), unb64u(jwk.x), unb64u(jwk.y)]);
  };
  return { privateKey, ik: raw(publicKey), spkPub: raw(generateKeyPairSync('ec', { namedCurve: 'prime256v1' }).publicKey) };
}

async function seed(base, setupToken, stateFile) {
  const s = new Session(base);
  const id = newIdentity();
  const deviceId = randomUUID();
  const keyId = 1;
  const kid = Buffer.alloc(4);
  kid.writeUInt32BE(keyId);
  const spkMsg = Buffer.concat([Buffer.from('spk-v1'), Buffer.from(deviceId.replace(/-/g, ''), 'hex'), kid, id.spkPub]);
  const spkSig = sign('sha256', spkMsg, { key: id.privateKey, dsaEncoding: 'ieee-p1363' });
  const reg = await s.json('POST', '/api/register', { deviceId, identityPub: b64u(id.ik), spk: { keyId, pub: b64u(id.spkPub), sig: b64u(spkSig) }, setupToken });
  if (reg.role !== 'admin') fail(`first registration is not admin: ${JSON.stringify(reg)}`);
  const chat = await s.json('POST', '/api/chats', { kind: 'group' });

  const { ws, until } = await s.hello();
  for (let i = 0; i < MESSAGES; i++) {
    const clientMsgId = randomUUID();
    // opaque envelope: version byte 1 + random bytes (the server never parses it)
    ws.send(JSON.stringify({ t: 'send', chatId: chat.chatId, clientMsgId, envelope: b64u(Buffer.concat([Buffer.from([1]), randomBytes(120)])) }));
    await until((f) => f.t === 'sent' && f.clientMsgId === clientMsgId, `ack ${i}`);
  }
  ws.close();

  const mediaId = randomUUID();
  const blob = randomBytes(BLOB_BYTES);
  const up = await s.req('POST', `/api/media?id=${mediaId}&chat=${chat.chatId}&total=${blob.length}&offset=0`, blob, true);
  if (up.status !== 200) fail(`media upload -> ${up.status} ${await up.text()}`);

  writeFileSync(
    stateFile,
    JSON.stringify({ deviceId, userId: reg.userId, chatId: chat.chatId, messages: MESSAGES, mediaId, mediaSha256: createHash('sha256').update(blob).digest('hex'), mediaBytes: blob.length, privateKey: id.privateKey.export({ format: 'der', type: 'pkcs8' }).toString('base64') }),
    { mode: 0o600 },
  );
  console.log(JSON.stringify({ userId: reg.userId, chatId: chat.chatId, messages: MESSAGES, mediaId }));
}

async function verify(base, stateFile) {
  const st = JSON.parse(readFileSync(stateFile, 'utf8'));
  const s = new Session(base);
  await login(s, st);
  const me = await s.json('GET', '/api/me');
  if (me.userId !== st.userId || me.role !== 'admin') fail(`/api/me mismatch: ${JSON.stringify(me)}`);
  const { ws, frames, until } = await s.hello();
  // the chat state arrives in the hello burst; cursor 0 means "send me everything" and the server pages it
  const cs = frames.find((f) => f.t === 'chat_state' && f.chatId === st.chatId);
  if (!cs) fail('chat missing after redeploy');
  if (cs.lastSeq !== st.messages) fail(`lastSeq ${cs.lastSeq}, expected ${st.messages}`);
  let got = frames.filter((f) => f.t === 'msgs' && f.chatId === st.chatId).reduce((n, f) => n + f.items.length, 0);
  if (got < st.messages) {
    ws.send(JSON.stringify({ t: 'sync_more', chatId: st.chatId, afterSeq: got, ref: 'v' }));
    await until((f) => f.t === 'msgs' && f.chatId === st.chatId && f.items.length > 0 && f.items.at(-1).seq === st.messages, 'remaining messages');
    got = st.messages;
  }
  ws.close();
  const dl = await s.req('GET', `/api/media/${st.mediaId}`);
  if (dl.status !== 200) fail(`media download -> ${dl.status}`);
  const buf = Buffer.from(await dl.arrayBuffer());
  if (buf.length !== st.mediaBytes || createHash('sha256').update(buf).digest('hex') !== st.mediaSha256) fail('media blob changed');
  console.log(JSON.stringify({ ok: true, userId: me.userId, lastSeq: cs.lastSeq, mediaBytes: buf.length }));
}

/** Tunnel mode (docs/SECURITY.md): registration, login, WebSocket, cookie flags and per-client-IP rate limits behind a proxy that forwards like Cloudflare. */
async function tunnel(base, setupToken) {
  const check = (ok, msg) => ok || fail(`tunnel: ${msg}`);
  const bad = (s, i) => s.req('POST', '/api/register', { deviceId: randomUUID(), identityPub: 'AA', spk: { keyId: 1, pub: 'AA', sig: 'AA' }, invite: `bogus-${i}` });
  // 1. admin registration + login + cookie flags + WebSocket, all from client IP 198.51.100.10
  const s = new Session(base, '198.51.100.10');
  const id = newIdentity();
  const deviceId = randomUUID();
  const kid = Buffer.alloc(4);
  kid.writeUInt32BE(1);
  const spkSig = sign('sha256', Buffer.concat([Buffer.from('spk-v1'), Buffer.from(deviceId.replace(/-/g, ''), 'hex'), kid, id.spkPub]), { key: id.privateKey, dsaEncoding: 'ieee-p1363' });
  const reg = await s.json('POST', '/api/register', { deviceId, identityPub: b64u(id.ik), spk: { keyId: 1, pub: b64u(id.spkPub), sig: b64u(spkSig) }, setupToken });
  check(reg.role === 'admin', 'first registration is not admin');
  const st = { deviceId, privateKey: id.privateKey.export({ format: 'der', type: 'pkcs8' }).toString('base64') };
  s.setCookie = '';
  await login(s, st);
  const flags = s.setCookie;
  check(/;\s*Secure/i.test(flags) && /;\s*HttpOnly/i.test(flags) && /;\s*SameSite=Strict/i.test(flags), `session cookie flags wrong (INSECURE_COOKIES must not be needed): ${flags.replace(/=[^;]+/, '=<token>')}`);
  const me = await s.json('GET', '/api/me');
  check(me.userId === reg.userId, '/api/me mismatch');
  const { ws } = await s.hello();
  ws.close();
  const home = await s.req('GET', '/');
  check((home.headers.get('strict-transport-security') ?? '').includes('max-age='), 'app sends no HSTS');
  check((home.headers.get('content-security-policy') ?? '').includes("default-src"), 'app sends no CSP');
  // wrong Origin (e.g. someone using the plain upstream host) is refused
  const o = new Session(base, '198.51.100.10');
  o.origin = 'https://evil.example';
  check((await o.req('POST', '/api/auth/challenge', { deviceId })).status === 403, 'foreign Origin accepted');
  console.log('ok: register + login + /api/me + WebSocket through the proxy; cookie Secure/HttpOnly/SameSite=Strict; HSTS + CSP from the app; foreign Origin 403');

  // 2. per-client-IP rate limits: 5 registrations/hour/IP. IP A spams (each time with a fresh spoofed X-Forwarded-For prefix).
  const a = new Session(base, '198.51.100.20');
  const codes = [];
  for (let i = 0; i < 7; i++) {
    a.extra['X-Forwarded-For'] = `10.9.${i}.${i + 1}`; // spoof attempt: must not buy a fresh bucket
    codes.push((await bad(a, i)).status);
  }
  check(codes.slice(0, 5).every((c) => c !== 429) && codes[5] === 429 && codes[6] === 429, `IP A: expected 429 from the 6th attempt, got ${codes}`);
  // a different real client IP is NOT affected (the bucket is not shared by everyone behind the tunnel)
  const b = new Session(base, '198.51.100.21');
  const bc = (await bad(b, 99)).status;
  check(bc !== 429, `IP B was rate limited by IP A's attempts (shared bucket): ${bc}`);
  // the admin (IP .10) also still works
  await login(new Session(base, '198.51.100.10'), st);
  console.log(`ok: per-IP rate limit: IP A ${codes.join(',')} (429 from the 6th, spoofed X-Forwarded-For does not help), IP B ${bc} (own bucket), admin IP unaffected`);
}

const [cmd, ...args] = process.argv.slice(2);
try {
  if (cmd === 'seed' && args.length === 3) await seed(...args);
  else if (cmd === 'verify' && args.length === 2) await verify(...args);
  else if (cmd === 'tunnel' && args.length === 2) await tunnel(...args);
  else fail('usage: seed <baseUrl> <setupToken> <stateFile> | verify <baseUrl> <stateFile> | tunnel <baseUrl> <setupToken>');
} catch (e) {
  if (process.env.VERIFY_DEBUG && e instanceof Error) console.error(e.stack);
  fail(e instanceof Error ? e.message : String(e));
}
process.exit(0);
