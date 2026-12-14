<p align="center">
  <img src="web-ui/public/icon.svg" width="88" alt="">
</p>

<h1 align="center">self-hosted-chat</h1>

<p align="center">Self-hosted, end-to-end encrypted chat that installs as an app. One compose file to run it, a PWA for iOS, Android and desktop.</p>

<p align="center">
  <a href="https://github.com/antlko/self-hosted-chat/pkgs/container/self-hosted-chat"><img src="https://img.shields.io/badge/ghcr.io-antlko%2Fself--hosted--chat-2496ED?logo=docker&logoColor=white" alt="Docker image"></a>
  <img src="https://img.shields.io/badge/stack-Go%20%2B%20Preact-00ADD8?logo=go&logoColor=white" alt="Made with Go + Preact">
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-blue.svg" alt="License: MIT"></a>
</p>

---

self-hosted-chat is a private messenger you run yourself. Messages, photos, voice messages and calls are encrypted in the
browser before they leave it; your server stores ciphertext and the minimum metadata needed to deliver it.
One image, one Postgres, one Caddy. No accounts with anyone else, no e-mail, no phone number.

> **Status.** Every v1 feature is built and tested (see [Roadmap](#roadmap) for what is not). The cryptographic design has been
> reviewed internally but **not independently audited**. Read [docs/SECURITY.md](docs/SECURITY.md) before you rely on it
> where the stakes are high.

## Screenshots

<table>
  <tr>
    <td align="center"><img src="docs/screenshots/folders.png" width="230" alt="Chat list with folder tabs, a pinned chat and unread counters"><br><sub>Chats, folder tabs, pinned chat, unread counters</sub></td>
    <td align="center"><img src="docs/screenshots/chat-light.png" width="230" alt="A direct chat with read ticks"><br><sub>A chat with delivery and read ticks</sub></td>
    <td align="center"><img src="docs/screenshots/chat-dark.png" width="230" alt="The same chat in the dark theme"><br><sub>Dark theme follows your system</sub></td>
  </tr>
  <tr>
    <td align="center"><img src="docs/screenshots/drawer.png" width="230" alt="The side menu"><br><sub>Side menu: new chat, settings, night mode</sub></td>
    <td align="center"><img src="docs/screenshots/settings.png" width="230" alt="Settings: profile, appearance, chats"><br><sub>Settings, grouped like a phone</sub></td>
    <td align="center"><img src="docs/screenshots/message-menu.png" width="230" alt="Message menu with reactions and actions"><br><sub>Reactions and actions on a message</sub></td>
  </tr>
  <tr>
    <td align="center"><img src="docs/screenshots/pinned.png" width="230" alt="Chat with the pinned-message bar"><br><sub>Pinned messages, shared by both sides</sub></td>
    <td align="center"><img src="docs/screenshots/wallpaper.png" width="230" alt="A chat on the Sunset background"><br><sub>20 backgrounds, shared with the other person</sub></td>
    <td align="center"><img src="docs/screenshots/wallpaper-picker.png" width="230" alt="The chat background picker"><br><sub>Pick a background, blur it, dim it</sub></td>
  </tr>
  <tr>
    <td align="center"><img src="docs/screenshots/group-info.png" width="230" alt="Group info with verified members"><br><sub>Groups: verified members, archive, leave</sub></td>
    <td align="center"><img src="docs/screenshots/recovery.png" width="230" alt="The recovery code, shown once"><br><sub>Optional recovery code, shown once</sub></td>
    <td align="center"><img src="docs/screenshots/pin.png" width="230" alt="Lock screen with a PIN pad"><br><sub>App lock with a PIN pad</sub></td>
  </tr>
</table>

<sub>Screenshots are generated from the real app by `E2E_README_SHOTS=1 npx playwright test e2e/readme-shots.spec.ts --project=chromium` (in `web-ui/`).</sub>

## Why

- **Self-hosted.** `docker compose up -d` and you own the server, the database and the keys' only home: the phones.
- **End-to-end encrypted.** The server never sees plaintext, names, chat titles or keys. A seized or compromised server yields ciphertext.
- **Installs like an app.** A PWA: Add to Home Screen on iOS 16.4+ and Android 7+, or install from desktop Chrome/Edge/Safari. Works offline. Needs Chrome 109+, Safari 16.4+ or Firefox 115+.
- **Fast on weak phones.** Initial JavaScript is capped at 200 KB gzip (a CI check), windowed message list, search over a million messages in tens of milliseconds.
- **Built for hostile networks.** No third-party CDN, fonts or analytics; no IP logging; relay-only calls; a strict CSP. See [docs/SECURITY.md](docs/SECURITY.md) for what this does and does not buy you.
- **Your data stays yours.** All state is in named Docker volumes that survive `down`, `pull` and recreate.

## Features

**Privacy and security**
- End-to-end encryption for text, photos, files, voice messages and calls. The server stores ciphertext and the minimum metadata it needs to deliver it; it never sees text, names, chat titles, file contents or keys.
- Every message has its own key and is signed by its sender. Old keys are deleted after use (forward secrecy), and keys rotate when someone leaves or is removed.
- Contacts are verified by the invite itself (the link carries a fingerprint of the inviter's key). A changed key blocks sending until you accept it; safety numbers and QR codes let you compare keys in person.
- Optional app lock with a 6-digit PIN (phone-style number pad) or a passphrase. *Erase this device* wipes every chat and key.
- No accounts with anyone else, no e-mail, no phone number. No third-party CDN, fonts, analytics or IP logging.

**Messaging**
- Direct chats and groups (up to 50 members), invited by link, QR code or code. Group members can invite others.
- Sent / delivered / read ticks, replies, forwards, emoji, *delete for everyone*, photos, files, voice messages, profile photos.
- Archive and delete chats, last seen and an online dot (each person can switch it off).
- **Pinned messages** in any chat (shared with the other side, a bar above the list that jumps to the message) and **pinned chats** at the top of the list.
- **Chat folders** as tabs above the chat list, with unread counters; they live on your device only.
- **20 Telegram-style chat backgrounds** (animated gradients with patterns, or your own photo) that you can share with the other person in a direct chat.
- A redesigned interface: grouped settings, a side menu, a message menu with reactions and icon actions.
- Works offline: messages you write wait in an outbox and go out when the connection returns. Search over the whole history runs on the device.
- Voice and video calls (1:1) through Cloudflare's managed TURN (no open ports) or your own TURN relay, with a banner so you can keep using the app during a call.
- Interface in English, Russian and Ukrainian.

**Your account**
- Optional **recovery code**: a lost phone does not have to mean a lost account. The server never sees the code.
- **Move to another phone by QR**, with a 6-digit check on both screens so nobody can hijack the move.
- The admin can hand a one-time restore link to a person who lost everything. Contacts see a clear security notice when a contact's device changes.

**Running it**
- One Docker image, one Postgres, one `docker-compose.yml`; Caddy gets the certificate for you. Behind a Cloudflare Tunnel or your own reverse proxy too.
- Installs like an app on iOS, Android and desktop (PWA), works offline, and **updates itself**: a new version is downloaded in the background and applied when it is safe (see [Updates](#updates)).
- Invite-only registration by default, an admin screen (users, registration mode, restore links), rate limits, retention of delivered ciphertext you can tune, backups with plain `pg_dump`. Static files are served with brotli/gzip and ETag caching, so reloads and updates stay light.
- Web Push with no content in it, calls without opening any port when you cannot (STUN-only mode), TURN over 443 for hostile networks.

## Quick start

You need a Linux server with Docker (Compose v2), a domain name pointing at it, and ports 80 and 443 open. HTTPS is mandatory:
browsers only allow the crypto, service-worker and camera APIs the app needs on a secure origin.

### Option A: Docker Compose with a domain (recommended)

```bash
git clone https://github.com/antlko/self-hosted-chat.git
cd self-hosted-chat
cp .env.example .env
# edit .env: DOMAIN=chat.example.com   POSTGRES_PASSWORD=$(openssl rand -hex 24)   (COMPOSE_PROFILES=caddy is already set there)
docker compose up -d
```

No public ports, or Cloudflare in front? See [Behind a Cloudflare Tunnel](#behind-a-cloudflare-tunnel).

Compose pulls the app image from GHCR (`ghcr.io/antlko/self-hosted-chat`), starts a **separate** `postgres:17-alpine`
container and Caddy, which obtains a Let's Encrypt certificate for `DOMAIN` by itself. Open `https://<your domain>`.

> **Never run `docker compose down -v`.** It deletes the database and media volumes. Plain `docker compose down`,
> `pull`, `up -d` and `up -d --force-recreate` keep your data. The volumes have fixed names (`chat_pgdata`,
> `chat_media`, `caddy_data`, `caddy_config`), so they do not depend on the directory you started from.
> `scripts/verify-compose.sh` proves this on every release (see [Development](#development)).

Pin a release instead of `latest` for production: `APP_TAG=v1.0.1` in `.env` (`1.0.1` is published too).

### Option B: Behind your own reverse proxy

Remove `caddy` from `COMPOSE_PROFILES` (and the `caddy_*` volumes if you like), uncomment `ports:` under `app` to publish it on localhost only
(`127.0.0.1:8080:8080`) and proxy your HTTPS site to it, **including WebSocket upgrades** on `/ws`. Keep `DOMAIN` in `.env`
(it builds the setup link). Example for nginx:

```nginx
location / {
    proxy_pass http://127.0.0.1:8080;
    proxy_http_version 1.1;
    proxy_set_header Host $host;
    proxy_set_header X-Forwarded-For $remote_addr;   # the app reads it for rate limits when the peer is local/private
    proxy_set_header Upgrade $http_upgrade;
    proxy_set_header Connection "upgrade";
    proxy_read_timeout 3600s;
    client_max_body_size 16m;                         # uploads go in 8 MiB segments
}
```

Do not log client IPs on that proxy if you want the metadata promises below to hold. If the proxy runs on another host, set
`TRUST_PROXY=true` and make sure only that proxy can reach the app port.

### Option C: Build from source

```bash
git clone https://github.com/antlko/self-hosted-chat.git
cd self-hosted-chat
make docker VERSION=local                 # builds ghcr.io/antlko/self-hosted-chat:local (Node 24 + Go 1.26 inside Docker)
echo 'APP_TAG=local' >> .env              # then: cp .env.example .env first, and set DOMAIN, POSTGRES_PASSWORD
docker compose up -d
```

For a local trial with a self-signed certificate set `DOMAIN=localhost`.

## Behind a Cloudflare Tunnel

Use this when the server has no public IP or open ports 80/443 (home server, CGNAT, hosting that forbids it) or you already run your
domain on Cloudflare. `cloudflared` makes an outbound connection to Cloudflare; Cloudflare terminates HTTPS and forwards requests to the
`app` container. Caddy and Let's Encrypt are not used.

1. Cloudflare Zero Trust dashboard, *Networks, Tunnels, Create a tunnel* (type *Cloudflared*). Copy the **token**.
2. In the tunnel, *Public hostname*: `chat.example.com`, service type **HTTP**, URL **`app:8080`** (the compose service name; cloudflared
   runs on the same compose network). Nothing else (no path rules).
3. `.env`:

```bash
cp .env.example .env
COMPOSE_PROFILES=cloudflare            # instead of caddy; `cloudflare,calls` adds voice/video calls (see below)
CLOUDFLARE_TUNNEL_TOKEN=<the token>
POSTGRES_PASSWORD=$(openssl rand -hex 24)
PUBLIC_URL=https://chat.example.com    # required: it builds the setup link in the log. DOMAIN is not needed
TRUST_CF_CONNECTING_IP=true            # per-user rate limits use the real client IP (see "Client IPs" below)
```

4. `docker compose up -d`, then read the one-time setup link from `docker compose logs app` (it uses `PUBLIC_URL`) and open it.

### Minimal compose for your own `cloudflared` (copy and run)

One file, no Caddy: app and Postgres only, the app on host port `7771`. Set `POSTGRES_PASSWORD` as a variable (Portainer: the stack's
*Environment variables*; plain compose: `.env` or the shell) and change the URL. Point your tunnel at `http://<host>:7771` and firewall that port (see below).

```yaml
services:
  chat:
    container_name: chat-app
    image: ghcr.io/antlko/self-hosted-chat:v1.1.3
    ports:
      - '7771:8080'
    environment:
      DATABASE_URL: postgres://chat:${POSTGRES_PASSWORD:?set POSTGRES_PASSWORD}@postgres:5432/chat?sslmode=disable
      ADDR: ':8080'
      DATA_DIR: /data
      PUBLIC_URL: https://chat.example.com
      TRUST_CF_CONNECTING_IP: 'true'
      REGISTRATION_MODE: invite
      MAX_USERS: '0'
      STUN_URLS: stun:stun.cloudflare.com:3478 # voice/video calls with no open ports (see "No ports at all" below); remove to hide the call buttons
    volumes:
      - chat_media:/data
    depends_on:
      postgres:
        condition: service_healthy
    restart: unless-stopped

  postgres:
    container_name: chat-postgres
    image: postgres:17-alpine
    environment:
      POSTGRES_USER: chat
      POSTGRES_PASSWORD: ${POSTGRES_PASSWORD:?set POSTGRES_PASSWORD}
      POSTGRES_DB: chat
    volumes:
      - chat_pgdata:/var/lib/postgresql/data
    healthcheck:
      test: ['CMD-SHELL', 'pg_isready -U chat -d chat']
      interval: 5s
      timeout: 5s
      retries: 12
    restart: unless-stopped

volumes:
  chat_media:
    name: chat_media
  chat_pgdata:
    name: chat_pgdata
```

Use letters and digits only in the password (it sits inside a URL, e.g. `openssl rand -hex 24`). Portainer "secrets" are Docker Swarm only and the app has no `*_FILE` option, so a stack variable is the way. Start with
`docker compose up -d`, then read the one-time setup link from `docker compose logs chat`. Never run `docker compose down -v`.

### If `cloudflared` runs in its own container (another compose project)

Leave the bundled one off: `COMPOSE_PROFILES=` (empty; add `calls` if you want calls), keep `PUBLIC_URL` and `TRUST_CF_CONNECTING_IP=true`.
Your tunnel must reach `app:8080`. Pick one way; compose loads `docker-compose.override.yml` by itself, so the main file stays untouched.

**Shared network (the app stays unpublished).** Put your cloudflared container on a network, e.g. `docker network create proxy`
(or use the one it is already on), then:

```yaml
# docker-compose.override.yml
services:
  app:
    networks: [default, proxy]
networks:
  proxy:
    external: true
```

In the tunnel's public hostname use **`http://chat-app:8080`** (the container name resolves on the shared network).

**Published port (like most single-service compose files).**

```yaml
# docker-compose.override.yml
services:
  app:
    ports:
      - '8080:8080'
```

Tunnel URL: `http://<host LAN or docker gateway IP>:8080`. Firewall that port so only the cloudflared host can reach it: anyone who can
connect directly bypasses Cloudflare, and the app trusts forwarded client IPs from private peers.

What works with no further settings: the session cookie is `Secure` (the browser is on HTTPS; you do **not** need `INSECURE_COOKIES`),
the `Origin` check passes (cloudflared forwards the public `Host`), WebSockets work through the tunnel (the app pings every 25 s,
well inside Cloudflare's idle limit), uploads go in segments of at most 1 MiB (8 MiB server cap), far below Cloudflare's request body limit
(100 MB on the free plan). The app sends HSTS and the security headers itself; Cloudflare's own HSTS setting is optional.

**Client IPs.** Rate limits (5 registrations/hour/IP, login, invites, WebSocket upgrades) are per client IP. The app container sees only
cloudflared's docker address, so it must read the client address from the headers. `TRUST_CF_CONNECTING_IP=true` uses `CF-Connecting-IP`,
which Cloudflare always overwrites at its edge, and only when the direct peer is a private/loopback address (the tunnel; `app` has no
published port). Without it the right-most `X-Forwarded-For` entry is used, which is correct only if cloudflared adds nothing after
Cloudflare's own entry. Tested with a stand-in proxy (`scripts/verify-compose.sh`, step 11); the real Cloudflare was not available to test.

**Do not** put Cloudflare Access (login in front of the site), a WAF challenge, *Bot Fight Mode* or *Under Attack* mode on `/api/*` or
`/ws`: they answer API calls and the WebSocket upgrade with an HTML challenge and the app stops working. Turn them off for the hostname
(or skip those paths). Do not enable *Rocket Loader*, *Auto Minify* or other content rewriting: the app's CSP and the integrity of its
JavaScript depend on it being served unchanged. Web Application Firewall rules that only block known-bad traffic are fine.

**Calls need a relay.** A tunnel carries HTTP(S) and WebSocket only, never TURN's UDP/TCP, so coturn behind it is unreachable. Two ways:
[Cloudflare's managed TURN](#calls-through-cloudflares-turn-no-open-ports) (recommended here: nothing to open, outbound HTTPS only), or your
own coturn that is reachable directly (DNS only, no Cloudflare proxy): with this repo's compose file `COMPOSE_PROFILES=cloudflare,calls`
(`DOMAIN=turn.example.com` then names only the TURN host; certificate in `deploy/certs/`, or `TURN_TLS=off` and no `turns:` in `TURN_URLS`;
`TURN_EXTERNAL_IP` behind NAT); with your own compose file (like the one above) follow
[Calls with your own compose](#calls-with-your-own-compose--behind-a-cloudflare-tunnel).
Without any relay **calls fail while chat keeps working** (the call buttons disappear if nothing is configured at all;
if TURN is configured but unreachable the call ends with "Connection lost" after about 30 s; tested).

Honest limits: Cloudflare sees every request (who connects when, how much) and terminates TLS, but only ever holds ciphertext; Cloudflare's
addresses are blocked in some countries; the tunnel is a single point you do not control. See [docs/SECURITY.md](docs/SECURITY.md).

### Calls through Cloudflare's TURN (no open ports)

Cloudflare runs a TURN relay (`turn.cloudflare.com`). The chat server asks it for short-lived credentials over **outbound HTTPS**, so you
open no port, add no DNS record and run no coturn. Fixes calls on Wi-Fi with client isolation, CGNAT and most mobile networks.

1. **Create a TURN key** (once). Cloudflare dashboard, pick the account, left menu **Realtime** (formerly *Calls*), **TURN Server**,
   **Create** a TURN key (any name, e.g. `chat`). Copy two values: the **key ID** (older dashboards: *Turn Token ID*) and the **secret**
   (older: *API token*; shown **only once**, make a new key if you lose it). This is NOT a Cloudflare account API token.
   (By API: `POST https://api.cloudflare.com/client/v4/accounts/<ACCOUNT_ID>/calls/turn_keys` with `{"name":"chat"}` and an account token
   that has the *Realtime Admin* permission; the answer has `uid` = key ID and `secret`.)
2. **On the server**, in the `.env` next to `docker-compose.yml` (placeholders, use your values):

```bash
CLOUDFLARE_TURN_KEY_ID=<key id, 32 hex characters>
CLOUDFLARE_TURN_KEY_SECRET=<secret, shown once>
# CLOUDFLARE_TURN_TTL=3600             # optional, seconds, 300..86400
TURN_SECRET=                           # leave empty (or delete): CLOUDFLARE_TURN_* wins when both are set
STUN_URLS=                             # leave empty
# COMPOSE_PROFILES=cloudflare          # as before (tunnel); do NOT add `calls`: no coturn is needed
```

   Then `docker compose up -d` (recreates only `app`). Nothing to open on the firewall, nothing to change in the tunnel or in DNS.
3. **Check.** `docker compose logs app | grep -i cloudflare` shows `calls: Cloudflare managed TURN (relay)` (a missing or half-set key stops
   the server with a clear message instead). In the app: *Settings, Call diagnostics* after a test call shows the relay protocol
   (`udp`, `tls` or `tcp`) and *Relay found after*. Call between two phones on different networks (one on mobile data).
4. **Troubleshooting.** `GET /api/turn` answering `503 turn_unavailable` = the server could not get credentials: wrong key ID or secret, key
   deleted, or the server cannot reach `rtc.live.cloudflare.com:443` (egress firewall/DNS; `HTTPS_PROXY` in the app's environment is honoured). The log has one redacted line per minute with the
   reason (`status 401`, `timeout`, ...); the server backs off for 30 s after 3 failures. Calls connect but no sound: not a TURN issue, see
   [docs/CALLS.md](docs/CALLS.md).
5. **Privacy and cost.** Cloudflare sees both phones' IP addresses and when and how much you talk; it cannot read the media (DTLS-SRTP with the
   fingerprint pinned inside the sealed signalling). The free tier is 1,000 GB per month per Cloudflare's FAQ (their TURN overview page says
   free only together with their SFU and `$0.05/GB` otherwise: check *Billing* in your dashboard and set a billing notification). A voice call is
   roughly 15-30 MB per hour per phone (estimate, not measured), video far more. Whether your use fits Cloudflare's terms is not verified here.
6. **Go back** to your own coturn: empty the two `CLOUDFLARE_TURN_*` lines, set `TURN_SECRET` (and the `calls` profile), `docker compose up -d`.
   Self-hosted TURN on a VPS stays documented ([`docker-compose.turn.yml`](#calls-with-your-own-compose--behind-a-cloudflare-tunnel)); a list of other managed and own-VPS providers is a TODO.

Full details, the live check list and limits: [docs/CALLS.md](docs/CALLS.md#calls-through-cloudflares-turn-no-open-ports).

### Calls with your own compose / behind a Cloudflare Tunnel

Your compose file has no coturn: run it as a second, standalone project. Three files, no clone needed (the compose file and the two files it mounts):

```bash
mkdir -p turn/deploy && cd turn
RAW=https://raw.githubusercontent.com/antlko/self-hosted-chat/main
curl -fsSL -o docker-compose.turn.yml     $RAW/docker-compose.turn.yml
curl -fsSL -o deploy/turnserver.conf.tmpl $RAW/deploy/turnserver.conf.tmpl
curl -fsSL -o deploy/coturn-entrypoint.sh $RAW/deploy/coturn-entrypoint.sh
cat > .env <<ENV
TURN_SECRET=$(openssl rand -hex 32)
DOMAIN=turn.example.com
TURN_TLS=on
# TURN_EXTERNAL_IP=203.0.113.7    # behind NAT or a cloud 1:1 NAT: <public> or <public>/<private>
ENV
docker compose -f docker-compose.turn.yml up -d
```

1. **Same secret in the app.** In your `chat` service add the `TURN_SECRET` from `turn/.env` and the URLs:
   ```yaml
       TURN_SECRET: <the same value>
       TURN_URLS: turn:turn.example.com:3478?transport=udp,turns:turn.example.com:5349?transport=tcp,turn:turn.example.com:3478?transport=tcp
   ```
   then `docker compose up -d` there. Keep TLS on (`TURN_TLS=on`): many guest, hotel and corporate networks block UDP and plain TCP 3478 and only pass TLS, so a `turns:` URL is what makes calls work there. coturn then needs a certificate for the TURN host: put
   `fullchain.pem` and `privkey.pem` (from any ACME client or CA) in `turn/turn-certs/` (or set `TURN_CERT_DIR`); without them coturn refuses to start after about 60 s and says so in `docker logs chat-coturn`. Keep at most 3 URLs (Firefox warns above 2 and fails at 5 or more). Only if you cannot get a certificate: `TURN_TLS=off` and drop the `turns:` URL, accepting that calls fail on UDP/3478-blocking networks.
2. **DNS.** An `A` record `turn.example.com` -> the server's public IP, **DNS only (grey cloud, not proxied)**. Cloudflare cannot carry TURN.
3. **Firewall / port forward** to the server: `3478` tcp+udp, `5349` tcp (TLS) and `49152-49551` udp. coturn runs in host network mode, so Docker publishes nothing.
4. **Check it.** `docker logs chat-coturn` shows no errors (it refuses to start without `TURN_SECRET`; client IPs are not logged). From another network:
   `nc -vz turn.example.com 3478` (tcp), then a real call between two phones on different networks. The scripted relay checks are `sh deploy/test-coturn.sh`
   (needs a checkout) and are described in [docs/CALLS.md](docs/CALLS.md).

#### Calls on networks that only allow 443

Guest, hotel and corporate Wi-Fi often pass only 443/tcp, so `turns:` on 5349 is blocked there. Ways to serve TURN over TLS on 443 today, with no new component:

- **Cloudflare Tunnel mode** (Caddy does not own host 443): set `TURN_TLS_PORT=443` and `TURN_URLS=turn:turn.example.com:3478?transport=udp,turns:turn.example.com:443?transport=tcp,turn:turn.example.com:3478?transport=tcp`. The `turn.example.com` record must be DNS only (grey cloud) and 443/tcp on the server must reach coturn.
- **A second public IP** for the TURN host: Caddy bound to the first IP (`HTTPS_PORT=IP1:443`), coturn on the second (`TURN_LISTEN_IP=IP2`, `TURN_TLS_PORT=443`). See [docs/CALLS.md](docs/CALLS.md), "TURN over TLS on 443".
- **Single IP with Caddy on 443 (the default mode) cannot share 443 with coturn** without an SNI router in front. Such an optional service is planned and awaits the operator's decision; it does not exist yet. Until then that setup keeps `turns:` on 5349.

#### No ports at all: calls without TURN

If you cannot open any inbound port (the whole server sits behind the tunnel), skip coturn and use a public STUN server instead. In the `chat` service (or `.env` with this repo's compose file), and leave `TURN_SECRET` empty:

```
STUN_URLS=stun:stun.cloudflare.com:3478
```

The call buttons appear and calls go directly between the two phones. It works on most home Wi-Fi and many mobile networks, but not on all: when the two networks cannot reach each other (often mobile data), the call ends with a plain message that suggests Wi-Fi. The other person sees your IP address, and the STUN operator sees that you asked. Calls stay end-to-end encrypted. Setting `TURN_SECRET` later switches to relay-only automatically. Details: [docs/CALLS.md](docs/CALLS.md#calls-without-turn-stun-only).

Prefer one file? [`deploy/examples/docker-compose.tunnel-with-calls.yml`](deploy/examples/docker-compose.tunnel-with-calls.yml) is a complete compose (chat + postgres + coturn) behind a tunnel: change the two host names, add `POSTGRES_PASSWORD` and `TURN_SECRET` to `.env`, put the two `deploy/` files next to it.

If coturn is unreachable, calls end with "Connection lost" after about 30 s and chat keeps working. Sizing, NAT notes, TURN on 443 and troubleshooting: [docs/CALLS.md](docs/CALLS.md).
Stop it with `docker compose -f docker-compose.turn.yml down` (no volumes). The files come from `main`; replace `main` in `RAW` by a tag to pin them.

## Install it as an app

Open the site on your phone, then:

- **iOS (16.4 or newer), Safari:** Share, then *Add to Home Screen*. Notifications only work for the installed app.
- **Android, Chrome:** menu, then *Install app* (Settings in the app also shows an *Install app* row when the browser offers it).
- **Desktop Chrome/Edge:** the install icon in the address bar. Safari: File, *Add to Dock*.

The app shell is cached, so it opens and reloads offline; chats come from the local store, and anything you send offline goes out
when the connection returns. New versions install themselves in the background ([Updates](#updates)).

## First run

On the first start the server prints a one-time admin setup link:

```bash
docker compose logs app | grep "ADMIN SETUP"
# ... url=https://chat.example.com/setup#<token>
```

Open it, choose a language and a name and you are the admin (the passphrase app lock is optional: Settings > App lock). The token lives in the URL
fragment, which never reaches the server, and stops working with the first admin registration. A fresh link is printed at every
start while no admin exists. Lost it? `docker compose restart app` prints a new one. (Alternatively set `ADMIN_SETUP_TOKEN` in the
app's environment to a value of your own.)

**There is no password.** Your identity is a key stored on this device, and by default nobody has a copy. Create a **recovery code** (Settings) so a lost phone is not a lost account, or move to a new phone with a QR code: see [Your account](#your-account-lock-recovery-and-moving-phones).

## Inviting people

Registration is by invitation only by default (`REGISTRATION_MODE=invite`).

1. Tap **New chat**, pick *Direct* or *Group* (up to 50 members).
2. Share the QR code or the link (`https://<domain>/j#<code>`) over any channel you trust. The code stays in the URL fragment.
3. The other person opens it, types a name and is in. Invite-paired chats are marked **Verified**: the link carries a fingerprint of
   your key, so a server that swaps keys is detected.

Group invites work for several people (7 days, revocable); direct invites are single-use. The admin screen (Settings, *Admin*)
changes the registration mode at runtime (`invite`, `open`, `closed`), lists users, disables accounts and creates a registration
invite that is not tied to a chat.

## How the chat works

If you read one section, read this one. Everything below is explained in more detail in [docs/](docs/).

### The big picture

Your phone does all the cryptography. The server is a **mailbox that cannot read the letters**: it accepts sealed envelopes, puts a number on them, keeps them until everyone has collected them, and tells people when new ones arrive.

```mermaid
flowchart LR
  subgraph phones["Your devices: the web app, installed as a PWA"]
    A["Alice<br/>keys, plaintext and the local database live only here"]
    B["Bob"]
  end
  subgraph srv["Your server: docker compose"]
    C["Caddy<br/>HTTPS and certificates"]
    APP["app, written in Go<br/>REST + WebSocket + serves the web app"]
    PG[("Postgres<br/>ciphertext and minimal metadata")]
    M[("media volume<br/>encrypted files")]
    T["coturn, optional<br/>relays call media"]
  end
  PUSH["Browser vendor push service<br/>FCM, APNs or Mozilla"]
  A <-->|"HTTPS and WebSocket"| C
  B <-->|"HTTPS and WebSocket"| C
  C --> APP
  APP --- PG
  APP --- M
  A <-.->|"call media, end-to-end encrypted"| T
  T <-.-> B
  APP -.->|"empty wake-up marker, no content"| PUSH
  PUSH -.-> A
```

| The server can see | The server cannot see |
|---|---|
| Which accounts share a chat, when messages were sent, roughly how big they are (padded) | Message text, captions, names, chat titles, avatars |
| Which devices are online (in memory only) | File and photo contents, voice messages |
| Public keys | Any private key, call media, call keys |

### Joining: how two people become contacts

The invite is the trust anchor. It travels over a channel **you** choose (a messenger, in person, a printed QR), and the secret part stays in the URL fragment, which browsers never send to a server.

```mermaid
sequenceDiagram
  participant A as Alice
  participant S as Server
  participant B as Bob
  A->>S: create the chat and an invite
  A-->>B: link or QR over any channel you trust
  Note over A,B: the code holds an invite id, a secret and a fingerprint of Alice's key
  B->>B: opens the link, types a name, creates his keys on his phone
  B->>S: register with his public keys and the invite id
  B->>S: ask for Alice's public key
  S-->>B: Alice's key
  Note over B: the key must match the fingerprint from the link, so a server that swaps keys is caught
  B->>S: join with a proof computed from the invite secret
  S-->>A: Bob joined, here is his public key
  Note over A: Alice checks Bob's proof, pins his key and the chat is marked Verified
```

### Sending a message

Each person in a chat has a **sender key** for that chat. Alice gives hers to every member once (sealed so only that member can open it). After that, every message costs one small step and needs no extra round trips.

```mermaid
sequenceDiagram
  participant A as Alice's phone
  participant S as Server
  participant B as Bob's phone
  Note over A: first message in a chat, or after a rotation
  A->>A: make a new sender key
  A->>S: the sender key, sealed to Bob's prekey and signed by Alice
  S-->>B: kept until Bob's phone collects it, cannot be opened by the server
  Note over A: every message
  A->>A: pad it, encrypt with the next key of the chain, sign with the identity key
  A->>S: envelope: opaque bytes
  S->>S: give it a sequence number and store it
  S-->>A: sent, so Alice sees one tick
  S-->>B: envelope
  B->>B: check the signature, decrypt, save to the local database
  B->>S: ack, then read
  S-->>A: delivered and read, so two ticks, then accent colour
```

### Offline, reconnecting and catching up

Nothing is lost when a phone is offline for a day. The phone remembers the last number it saw in each chat and asks for everything newer.

```mermaid
sequenceDiagram
  participant U as You, offline
  participant O as Outbox on your phone
  participant S as Server
  U->>O: write a message
  Note over O: encrypted once, the same bytes are re-sent until acknowledged, the tick shows a clock
  O->>S: connection is back: hello with the last number seen in every chat
  S-->>O: sent, now the message has a number
  S-->>O: everything newer than your numbers, in batches
  O->>O: decrypt and save to the local database first
  O->>S: ack, only after it is saved
```

The server deletes a message after **everyone** in the chat has received it **and** `MESSAGE_RETENTION_DAYS` have passed. Messages nobody has collected yet are never deleted.

### Photos, files and voice messages

```mermaid
flowchart LR
  F["photo, file or voice message"] --> K["random file key"]
  F --> CH["split into 64 KiB chunks"]
  K --> ENC["encrypt each chunk with AES-256-GCM<br/>chunk number and 'last chunk' flag are authenticated"]
  CH --> ENC
  ENC --> UP["upload the ciphertext"]
  UP --> SRV[("server stores an opaque blob")]
  K --> MSG["the file key is sent inside the encrypted message"]
```

A truncated, reordered or extended download fails authentication instead of showing a broken picture.

## How encryption works

Everything uses the browser's WebCrypto on P-256 curves. A short, accurate version (full spec and test vectors: [docs/PROTOCOL.md](docs/PROTOCOL.md)).

### Keys on a device

```mermaid
flowchart TB
  subgraph dev["Created on the device, never leave it"]
    IK["Identity key<br/>ECDSA P-256<br/>signs messages, prekeys and links"]
    SPK["Signed prekey<br/>ECDH P-256<br/>receives sealed sender keys"]
    LDK["Local data key<br/>AES-256<br/>encrypts the on-device database"]
  end
  IK -->|"signs, so others can trust it"| SPK
  IK -->|"SHA-256"| FP["Fingerprint<br/>shown as a safety number or QR"]
  LOCK["Optional lock: 6-digit PIN or passphrase"] -->|"PBKDF2-SHA256 wraps"| LDK
```

Private keys are non-extractable `CryptoKey` objects: page scripts can use them but not read them out.

### One key per message: the sender-key chain

```mermaid
flowchart LR
  CK0["chain key 0"] -->|"HMAC, one way"| CK1["chain key 1"]
  CK1 -->|"HMAC, one way"| CK2["chain key 2"]
  CK0 -->|"HMAC"| MK0["message key 0"]
  CK1 -->|"HMAC"| MK1["message key 1"]
  CK2 -->|"HMAC"| MK2["message key 2"]
  MK0 -->|"HKDF"| E0["AES-256-GCM key and nonce<br/>for message 0"]
  MK1 -->|"HKDF"| E1["for message 1"]
  MK2 -->|"HKDF"| E2["for message 2"]
```

Each chain key is overwritten as soon as the next one exists, so a stolen phone cannot decrypt messages it has already used (**forward secrecy**). The receiver keeps a bounded list of skipped keys, so messages that arrive out of order still open.

- **Per message:** a fresh AES-256-GCM key from the one-way chain; the message id, chat and sender are bound as authenticated data, and every message is signed by the sender's identity key. Messages are padded to a multiple of 256 bytes.
- **Rotation:** a new sender key is created when someone leaves or is removed, after 7 days, and after 1000 messages.
- **Not implemented:** Double Ratchet (there is no post-compromise healing beyond rotation) and deniability (messages are signed).

### Who is who: trust

```mermaid
stateDiagram-v2
  [*] --> Verified: joined by an invite link, the link carried the key's fingerprint
  [*] --> Unverified: key accepted without a link
  Unverified --> Verified: you compared the safety number
  Verified --> KeyChanged: the contact's key changed
  Unverified --> KeyChanged: the contact's key changed
  KeyChanged --> Unverified: you accept the new key
  Verified --> Verified: a signed move or recovery proves it is the same person
```

Keys are pinned on first contact. A key that changes **without** a valid signed chain blocks sending until you accept it. When the person really moved to a new phone (see [Your account](#your-account-lock-recovery-and-moving-phones)), their old key signs the handover, your phone checks the chain, keeps the trust level, and shows one calm notice instead of a warning.

### On the device

- The local database is encrypted with a device key. With the app lock on, that key is wrapped by your PIN or passphrase (PBKDF2-SHA256, 600k iterations for a passphrase and 1M for a 6-digit PIN). Wrong guesses are rate-limited with growing waits.
- Search index: encrypted at rest, built on the device ([docs/SEARCH.md](docs/SEARCH.md)).
- *Erase this device* deletes every chat and key on that device.

## Your account: lock, recovery and moving phones

Your identity is a key stored on your phone. By default **nobody else has a copy, not even the server**, which is the point, and which is why a lost phone used to mean a lost account. Two optional features fix that without giving anything to the server.

### Recovery code

```mermaid
sequenceDiagram
  participant D as Your phone
  participant S as Server
  participant N as A new phone
  Note over D: Settings, Recovery code
  D->>D: make a random 32-character code, shown once, write it down
  D->>S: store: a hash of a lookup value, a public recovery key, the recovery private key encrypted with the code, a signature by your identity key
  Note over S: it cannot decrypt anything, the code never reaches it
  Note over D: the phone is lost
  N->>S: the code, turned into a lookup value
  S-->>N: the encrypted recovery key
  N->>N: decrypt it with the code, make new device keys, sign a handover link with the recovery key
  N->>S: send the link
  S->>S: the old device is retired, the new one becomes the account's device
  Note over S,N: contacts receive the new key plus the signed chain, and their phones verify it
```

History does not come back (it only ever lived on the lost phone, and the server keeps no readable copy); contacts, groups and verifications do. If you have no code, the admin can create a **restore link** that works once for 24 hours; contacts then see a security warning because the admin is not you.

### Move to another phone with a QR code

```mermaid
sequenceDiagram
  participant N as New phone
  participant S as Server, a blind relay
  participant O as Old phone
  N->>S: open a move session
  N->>N: show a QR: session id and a one-time public key
  O->>N: scan the QR with the app's own camera
  O->>S: send the old phone's one-time public key
  Note over N,O: both phones now know the same secret and show the same 6 digits
  N->>S: sealed answer with the new phone's keys
  Note over N,O: you confirm that the digits are identical on BOTH phones
  O->>S: a signed handover link and an encrypted package: contacts, groups, verifications, profile
  S->>S: retire the old phone and activate the new one in one step
  N->>S: sign in and collect the package once
  Note over O: the old phone erases itself
```

The 6-digit check is what stops a stranger who photographed your QR code from taking over: with different secrets the two screens show different digits. Message history stays on the old phone and is erased with it.

## Calls

One-to-one voice and video calls. Media is WebRTC (DTLS-SRTP); the signalling that carries the keys' fingerprints is sealed and signed
with the identity keys, so the server cannot swap them. Calls go through your own TURN relay (coturn) and hide both IP addresses by default
(*Direct connection* in Settings trades that for latency).

```mermaid
sequenceDiagram
  participant A as Caller
  participant S as Server
  participant B as Callee
  A->>S: an encrypted call message: call id and a random call key
  S-->>B: rings, or sends an empty push if the app is closed
  B->>S: accept, sealed with the call key and signed
  S-->>A: accept
  A->>S: offer with the connection details
  S-->>B: offer
  B->>S: answer
  S-->>A: answer
  Note over A,B: the signed details contain the DTLS fingerprint, so the server cannot put itself in the middle
  A-->>B: voice and video, encrypted end to end, through the TURN relay (IPs hidden) or directly
```

The caller keeps sending a small heartbeat while it rings, so a callee that was offline never rings for a call that is already over.

```bash
# .env: TURN_SECRET=<openssl rand -hex 32>   COMPOSE_PROFILES=caddy,calls
docker compose up -d      # (or: docker compose --profile calls up -d)
```

Running the published image with your own compose file (for example behind a Cloudflare Tunnel)? Use the standalone `docker-compose.turn.yml`:
[Calls with your own compose](#calls-with-your-own-compose--behind-a-cloudflare-tunnel).

Cannot open any port (so no coturn)? Set `STUN_URLS=stun:stun.cloudflare.com:3478` and leave `TURN_SECRET` empty: calls then go directly between the phones (no relay; the other person sees your IP; some mobile networks cannot connect). See [No ports at all](#no-ports-at-all-calls-without-turn).

Open on the firewall: `3478` tcp+udp, `5349` tcp (TLS), `49152-49551` udp (measured: 12 relay ports per call on a 3-network laptop with the default URLs, about 6 extrapolated for a one-network phone; the default 400 ports serve 33 or more simultaneous calls, see [docs/CALLS.md](docs/CALLS.md)). The container refuses to start without `TURN_SECRET`.
Behind NAT or in the cloud, `TURN_EXTERNAL_IP` is usually needed. For networks that allow nothing but HTTPS, TURN over TLS can be served
on 443 (needs a second IP). Details, the NAT note and troubleshooting: [docs/CALLS.md](docs/CALLS.md). No group calls yet.

## Notifications

Off by default. Settings has one switch, **Notifications**. While the app is open you get in-app toasts, a `(3) Chat` title and an
app badge. When it is closed, opt-in Web Push wakes the app:

- The push contains only a constant-size encrypted marker for "message" or "call": no chat, no name, no text. The notification says "New message" or "Incoming call".
- The server pushes only when you have no live connection, at most once per minute per kind.
- VAPID keys are created on first start and kept in the database. Nothing to configure.
- iOS needs 16.4+ and the app added to the Home Screen.
- **Honest limits:** pushes travel through your browser vendor's service (Google, Apple or Mozilla). It sees that a push happened, when, and for which device, never content. In regions where those services are blocked, subscribing fails or times out; the switch then says "Not available on this device" and the app keeps working. It simply cannot wake itself while closed, so open it to receive. Real-device delivery through FCM/APNs was not verified in this repository's tests. Details: [docs/PUSH.md](docs/PUSH.md).

## Search

Global and in-chat search runs entirely on the device. The index is encrypted at rest (key derived from your account key, never plaintext on disk),
built in the background in a worker, resumable, and tolerant of typos and Cyrillic variants (ё/е, і/и). Measured on a synthetic 1,000,000-message
corpus: query p95 about 12 ms on a laptop and about 46 ms with a 4x CPU slowdown, 22 MB on disk ([docs/SEARCH.md](docs/SEARCH.md)).

## Updates

**The app updates itself.** After you run `docker compose pull && docker compose up -d`, every installed phone picks up the new version without anyone tapping anything:

```mermaid
flowchart TD
  D["You deploy a new image"] --> C["The app looks for a new version: on every start, when you come back to it, when the network returns, every 30 minutes while it is open"]
  C -->|"same version"| N["nothing to do"]
  C -->|"new version"| I["download the whole new app into a separate cache"]
  I -->|"any file fails or the server is half-deployed"| R["install is abandoned, the current version keeps working, the check is simply repeated later"]
  I -->|"complete"| A["the new version switches on by itself, no tap and no help from the old page"]
  A --> P{"safe moment?"}
  P -->|"a call, a voice recording or the first-run screens are open"| W["wait, a small 'New version ready' bar with an Update button stays on screen"]
  W --> P
  P -->|"the app has been in the background for 2 seconds, or you have been idle for 45 seconds"| L["reload into the new version, drafts and chats are kept"]
```

**A broken release does not trap anyone.** The check does not depend on the page being healthy: the switch-over is done by the service worker itself, so a version that crashes on start is replaced the next time the app looks for an update, as soon as you deploy a fixed image. A half-downloaded or failed update never replaces the working version, and it is retried automatically. If two reloads would follow each other within 30 seconds, the automatic one is skipped (no reload loops) and the *Update* button stays.

**Trade-off, stated plainly.** Because updates are automatic, whoever controls your server can ship new code to installed apps without anyone tapping *Update*. A web app always trusts the server that serves it ([Security notes](#security-notes-for-operators)); automatic updates just remove the grace period that a manual button used to give. Run the server you trust, pin `APP_TAG`, and read [docs/SECURITY.md](docs/SECURITY.md) section 3.

## Backups and upgrades

All state is in named volumes: `chat_pgdata` (Postgres 17), `chat_media` (encrypted uploads), `caddy_data` (certificates), `caddy_config`.
Backups contain ciphertext and metadata only, but protect them like the server itself.

```bash
# Database (a single consistent SQL dump)
docker compose exec -T postgres pg_dump -U chat -d chat --no-owner > chat-$(date +%F).sql

# Media volume
docker run --rm -v chat_media:/data:ro -v "$PWD":/out alpine tar czf /out/chat-media-$(date +%F).tgz -C /data .

# Restore the database into an empty server (new volume or fresh install; the app must be stopped or pointed elsewhere)
docker compose exec -T postgres psql -U chat -d chat -v ON_ERROR_STOP=1 < chat-2026-01-01.sql
# Restore media
docker run --rm -v chat_media:/data -v "$PWD":/in:ro alpine tar xzf /in/chat-media-2026-01-01.tgz -C /data
```

`scripts/verify-compose.sh` runs exactly this dump, restores it into a second database and compares the rows.

**Upgrade:** `docker compose pull && docker compose up -d`. Migrations run at startup; only the app container is replaced and the
database and media stay. Installed apps then update themselves ([Updates](#updates)). Take a dump first for major releases. `docker compose up -d` after `pull` never touches the volumes.

**Postgres major upgrade (17 to 18 and later):** the image is pinned to 17 because data directories are not compatible across majors.
Dump with the old version, stop the stack (`docker compose down`, never `-v`), point `postgres` at the new image and at a **new,
empty** named volume (change the `name:` of `chat_pgdata`; check the image's documentation, since newer majors changed the data
directory layout), start it and restore the dump. Keep the old volume until you have verified the new one.

## Configuration

Set in `.env` (see [.env.example](.env.example)); compose passes these to the containers. Leaving optional values empty uses the default.

| Variable | Default | Meaning |
|---|---|---|
| `COMPOSE_PROFILES` | `caddy` (in `.env.example`) | `caddy` (HTTPS here) or `cloudflare` (tunnel), plus `calls` for coturn |
| `DOMAIN` | required with Caddy | Public hostname for HTTPS (also the host in the setup link). Tunnel mode: only the TURN host |
| `CLOUDFLARE_TUNNEL_TOKEN` | tunnel mode | Token of the Cloudflare tunnel |
| `POSTGRES_PASSWORD` | required | Database password (letters and digits: it goes into a URL) |
| `APP_TAG` | `latest` | App image tag; pin a release in production |
| `REGISTRATION_MODE` | `invite` | `invite`, `open` or `closed`; the admin can change it at runtime |
| `MAX_USERS` | `0` | Maximum number of accounts (disabled ones do not count); `0` means unlimited. Lowering it never removes existing accounts |
| `MESSAGE_RETENTION_DAYS` | `30` | Ciphertext is kept until every member has received it **and** this many days passed |
| `FORCE_UPDATE` | `on` | `on` or `off`. On: `/sw.js` carries a marker and a new version tells open apps at once to reload (safe moments only). Off: only the normal service-worker update. See ADR-010 |
| `MAX_UPLOAD_MB` | `100` | Largest single upload (plaintext size) |
| `MEDIA_QUOTA_MB` | `2048` | Media storage per user |
| `LOG_LEVEL` | `info` | `debug`, `info`, `warn`, `error` |
| `LOG_IPS` | `false` | Reserved, no effect: the app logs no IP addresses at all |
| `PUBLIC_URL` | `https://$DOMAIN` | Used for the setup link and the VAPID default subject. Required in tunnel mode |
| `ALLOWED_ORIGINS` | empty | Extra allowed `Origin`s (comma separated) for a second hostname |
| `TRUST_PROXY` | auto | `true`/`false`: trust `X-Forwarded-For`. Auto = only when the direct peer is loopback/private |
| `TRUST_CF_CONNECTING_IP` | `false` | `true` (tunnel mode): client IP from `CF-Connecting-IP`, only when the peer is private/loopback |
| `VAPID_SUBJECT` | `PUBLIC_URL` | `mailto:` or `https:` contact sent to push services |
| `HTTP_PORT`, `HTTPS_PORT` | `80`, `443` | Host ports of Caddy (tests / non-standard setups) |
| `VOLUME_PREFIX` | empty | Prefix for the volume names. Leave empty in production; tests use it for throwaway volumes |
| `CLOUDFLARE_TURN_KEY_ID`, `CLOUDFLARE_TURN_KEY_SECRET` | empty | Calls through Cloudflare's managed TURN, no open ports ([steps](#calls-through-cloudflares-turn-no-open-ports)). Both or neither; the secret is never logged or sent to clients. Wins over `TURN_SECRET` and `STUN_URLS` |
| `CLOUDFLARE_TURN_TTL` | `3600` | Seconds each Cloudflare credential lives, 300..86400 |
| `TURN_SECRET` | required for calls (own coturn) | Shared secret between the app and coturn (at least 16 characters) |
| `TURN_URLS` | derived from `DOMAIN` | ICE servers handed to clients (comma separated) |
| `STUN_URLS` | empty | Calls without TURN: public STUN server(s), e.g. `stun:stun.cloudflare.com:3478` (max 4, `stun:`/`stuns:` only). Used only when `TURN_SECRET` is empty; direct phone-to-phone calls, see [docs/CALLS.md](docs/CALLS.md) |
| `TURN_TLS_PORT`, `TURN_LISTEN_IP`, `TURN_EXTERNAL_IP` | `5349`, empty, empty | coturn TLS port and addresses (`TURN_EXTERNAL_IP` behind NAT) |
| `TURN_MIN_PORT`, `TURN_MAX_PORT` | `49152`, `49551` | UDP relay port range |
| `TURN_USER_QUOTA`, `TURN_TOTAL_QUOTA` | `24`, port range size | Allocations per user and in total (capped by the port range) |
| `TURN_ALLOW_SELF_IP` | `false` | Allow relaying to this server's own address (cloud 1:1 NAT) |
| `TURN_LOG` | `off` | `on` makes coturn log client IPs |

The app container also reads (not set by compose unless you add them to `environment:`): `DATABASE_URL`, `ADDR` (`:8080`), `DATA_DIR`
(`/data`), `ADMIN_SETUP_TOKEN`, `INSECURE_COOKIES` (plain-HTTP tests only) and `PUSH_TEST_ALLOW_PRIVATE_TARGETS` (tests only; disables a
protection and logs a warning). Backend details: [docs/BACKEND.md](docs/BACKEND.md).

## Security notes for operators

The short list; the full threat model and a hardening checklist are in [docs/SECURITY.md](docs/SECURITY.md).

- **TLS and domain.** Use a domain you control. Caddy renews certificates; keep ports 80 and 443 reachable. A blocked or seized domain is a loss of availability, not of confidentiality.
- **Firewall.** Publish only 80/443 (and the TURN ports if you enable calls). Postgres has no published port; keep it that way.
- **Registration.** Keep `invite`. Use `closed` once everyone is in. `open` invites abuse.
- **Logs.** The app logs no IP addresses and Caddy's access log is discarded. Docker's own log driver and your host still see what you configure them to. The container log shows the admin setup link until the first admin registers; finish setup right away (see [docs/SECURITY.md](docs/SECURITY.md)).
- **Retention.** Ciphertext is deleted after delivery to everyone plus `MESSAGE_RETENTION_DAYS`. Lower it if you can.
- **What the server can see:** who talks to whom (account and chat ids), when, how big (padded) messages and files are, which devices are online, and IPs on the network layer. **What it cannot see:** message text, names, titles, file contents, keys.
- **A web app trusts its server for code.** A malicious or compromised server can serve modified JavaScript. Mitigations (a strict CSP, which is the main defence; Trusted Types, which only browsers that implement `require-trusted-types-for` enforce, currently the Chromium-based ones, so it is not enforced everywhere; no third-party code, an installed app that downloads a new version completely before switching to it) reduce but do not remove this. Updates are automatic, so a compromised server can also replace the code of installed apps without a tap; see [Updates](#updates). Run the server you trust, from the image you built or verified.
- **One active device per account.** Without a recovery code a lost phone is a lost account; with one (or an admin restore link), or by moving with a QR code while you still have the old phone, you continue on a new device. Message history never leaves the phone it was received on.
- **Seized or sold phone:** Settings, *Erase this device* deletes every chat and key on that device (the server keeps ciphertext until retention removes it). Limits: [docs/SECURITY.md](docs/SECURITY.md).
- **Browser floor.** The build targets Chrome 109+, Safari 16.4+ and Firefox 115+. Android 7 phones qualify only if they can still update Chrome through Google Play to such a version; otherwise the app will not run there.
- Third-party licences: [THIRD-PARTY.md](THIRD-PARTY.md).

## Development

```bash
make dev        # Vite + Go server (needs DATABASE_URL)
make test       # go vet, go test -race, vitest
make lint       # gofmt, go vet, eslint, tsc
make build      # SPA embedded into bin/server
make docker     # image ghcr.io/antlko/self-hosted-chat:$(VERSION)
```

| Check | Command |
|---|---|
| Go (needs Postgres: `TEST_DATABASE_URL=postgres://user:pass@localhost:5432/postgres?sslmode=disable`) | `cd backend && go vet ./... && go test -race -count=1 ./...` |
| Web unit tests, types, lint, bundle budget | `cd web-ui && npx vitest run && npx tsc --noEmit && npm run lint && npm run build && npm run check:bundle` |
| Engine against the real Go server and Postgres (docker) | `cd web-ui && npm run test:integration` |
| Browser e2e (Chromium, WebKit, phone viewports) | `cd web-ui && npx playwright install chromium webkit && E2E_NO_PERF=1 npx playwright test` |
| Calls with a real coturn | `cd web-ui && npx playwright test -c playwright.calls.config.ts` and `sh deploy/test-coturn.sh` |
| Release check: redeploy keeps data, backup/restore | `scripts/verify-compose.sh` (builds the image, throwaway names, never touches `chat_*` volumes) |
| Benchmarks | `node web-ui/scripts/bench-search.mjs`, `cd backend && go run ./cmd/loadgen -dsn postgres://.../postgres` |
| Change the GHCR owner everywhere | `scripts/set-owner.sh <owner>` |

What each feature is tested with: [docs/TESTING.md](docs/TESTING.md). Releasing and the places the owner name appears: [docs/RELEASE.md](docs/RELEASE.md).

## Documentation

- [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md): stack, protocol, data model, security checklist, staged plan.
- [docs/SECURITY.md](docs/SECURITY.md): threat model, trust model of a web app, metadata, operator checklist, reporting.
- [docs/PROTOCOL.md](docs/PROTOCOL.md) and [vectors](docs/PROTOCOL-vectors.json): the cryptographic protocol.
- [docs/BACKEND.md](docs/BACKEND.md): REST/WebSocket API, auth, rate limits.
- [docs/CLIENT-ENGINE.md](docs/CLIENT-ENGINE.md): the headless client engine and its public facade.
- [docs/UX.md](docs/UX.md), [docs/MEDIA.md](docs/MEDIA.md), [docs/SEARCH.md](docs/SEARCH.md), [docs/CALLS.md](docs/CALLS.md), [docs/PUSH.md](docs/PUSH.md): feature design and measurements.
- [docs/TESTING.md](docs/TESTING.md), [docs/RELEASE.md](docs/RELEASE.md): tests and releases.
- [THIRD-PARTY.md](THIRD-PARTY.md): bundled dependencies and their licences.
- [docs/decisions](docs/decisions): architecture decision records.

## Roadmap

- [x] Accounts, invites, groups, ticks, offline outbox and catch-up
- [x] Photos, files, voice messages
- [x] Global and in-chat search
- [x] 1:1 voice and video calls, push notifications, installable PWA
- [x] Move to another phone by QR, recovery code, admin restore link, PIN app lock, automatic updates
- [ ] Several devices at once on one account (multi-device)
- [ ] Message history that follows you to a new phone
- [ ] Group calls
- [ ] Message editing and deletion, disappearing messages
- [ ] Independent security audit

## License

[MIT](LICENSE)
