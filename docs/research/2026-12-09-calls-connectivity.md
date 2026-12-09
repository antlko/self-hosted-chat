# Calls: why relay-only calls fail on some Wi-Fi, and what mature systems do (2026-12-09)

Request (user, translated): calls still fail to reach someone on Wi-Fi. A Telegram call to the same person "barely worked but worked".
Goal: connectivity that is as strong, stable, secure and fast as possible. Method: read-only code reading plus web research.
Nothing was tested on the affected network. Tags: [established] = primary source or code; [emerging] = recent and credible but
not settled; [opinion] = my judgement; [unverified] = secondary source or memory, not checked.

## 0. Verdict
Under `iceTransportPolicy: 'relay'` both browsers only ever talk to OUR coturn. Host/mDNS candidates, AP client isolation,
symmetric NAT and CGNAT on the client side therefore do not matter. One question decides most failures: **can the Wi-Fi client
reach coturn on at least one of the ports/protocols we advertise, and does a full DTLS handshake get through that path?**
The likely causes for this deployment, in order:
1. **No TURN on 443.** The defaults are UDP/TCP 3478 and TLS 5349 (`docker-compose.yml:36`). The standalone setup in the README
   even recommends `TURN_TLS=off` (`README.md:287`). Guest, hotel, corporate and many ISP-filtered networks allow only 80/443 (and DNS).
   [established for the config; the network side is unverified]
2. **Censorship/DPI**, if the callee is in Russia. The en/ru/uk locales and "Telegram barely worked" fit this. Since Aug 2025 Russia
   throttles Telegram/WhatsApp calls. Community reports say TSPU drops STUN-signature packets. Since mid-2025 TCP flows to some
   foreign hosting ASNs (Hetzner, DO, OVH, Vultr...) freeze after about 16 KB / about 25 packets. [emerging]
3. **ICE connects but DTLS stalls** (large post-quantum ClientHello, fragmentation on the relayed path). Our UI then shows
   "active" with silence, because only `iceConnectionState` is watched (`manager.ts:540,563-578`). [emerging + established in code]
4. **Lost `ice` signalling frames are never resent** (`manager.ts:100,698`). With relay-only, a side that never receives the peer's
   relay candidate never installs a TURN permission, so its allocation drops the peer's checks. [established mechanism, RFC 8656]
5. Lower: user-quota 12 vs multi-interface allocations + restarts + lingering allocations; IPv6 (AAAA) reachable for HTTPS but not
   for coturn; server behind NAT without hairpin (relay-to-relay on the same box). [opinion]

## 1. Failure catalogue for Wi-Fi (what matters under relay-only)
| Cause | Effect on relay-only to own coturn | Tag |
|---|---|---|
| UDP blocked except DNS (e.g. UC Berkeley guest Wi-Fi) | `turn:udp` fails; we need TCP or TLS | [established] tailscale.com/blog/how-nat-traversal-works |
| Only TCP 80/443 allowed (corporate, hotel) | 3478/tcp and 5349 fail; only `turns:...:443` works | [established] Jitsi handbook, LiveKit docs, Meet admin doc |
| DPI blocks STUN/TURN by signature (magic cookie) | plain `turn:` on any port fails; `turns:` (TLS) hides it | [emerging] habr/ntc.party/meduza reports (RU) |
| IP/ASN throttling (16 KB curtain) | any TCP/TLS to the server freezes after ~16 KB: TURN-TLS allocates, then media dies; UDP may survive | [emerging] Cloudflare blog, zona.media, net4people #490 |
| Captive portal not yet accepted | nothing works except HTTP to the portal; chat fails too | [established] |
| MTU/PPPoE/fragment-dropping router; big DTLS ClientHello (ML-KEM ~1.2 KB key share) | ICE connected, DTLS never completes | [emerging] Mozilla bug 2047968 |
| Wi-Fi power save / NAT UDP idle timeout (~30 s typical) | mid-call drops on UDP TURN; ICE consent (every ~5 s) and TURN refresh keep bindings alive | [established] tailscale; RFC 7675 |
| IPv6-only + NAT64/DNS64 | works when DOMAIN has an A record (DNS64 synthesises); breaks if an AAAA exists but coturn/firewall is v4-only | [opinion] |
| Dual-homed phone (Wi-Fi + cellular), VPN, iCloud Private Relay | Chrome allocates per interface (measured, CALLS.md:53); VPN can route TURN oddly; Private Relay covers Safari HTTP, not WebRTC UDP | [established] / [unverified] |
| mDNS host masking, AP client isolation, symmetric NAT/CGNAT | irrelevant with relay-only (no host/srflx pairs) | [established] |
| Firefox 146-157 sends ML-KEM key share in DTLS; stalled on TURN-TLS:443 relay-only paths | call stuck after ICE; fixed in Firefox 158, or pref `media.webrtc.enable_pq_hybrid_kex=false` | [established] bugzilla 2047968 |
| >2 ICE server URLs in Firefox | warning "slows down discovery"; error at >=5 | [established] bugzilla 1322659 |

## 2. How mature systems get through (evidence)
- **Telegram (tgcalls)**: the server hands the clients a list of `phoneConnectionWebrtc` entries: reflector TURN entries plus,
  only if the privacy setting `privacyKeyPhoneP2P` allows, P2P STUN entries. Each entry has ip, ipv6, port, username, password.
  Media is Telegram-relayed by default and P2P is optional. Older `phoneConnection` reflectors carry a `tcp` flag (UDP and TCP
  reflectors). Several endpoints are given, and the client races them [established: core.telegram.org/api/calls, /constructor/phoneConnection;
  racing is unverified]. Telegram has servers in many ASNs and IPv6. That is why it "barely works" where an unknown
  single-IP server fails.
- **Signal**: P2P between contacts by default. Calls with non-contacts are relayed. "Always relay calls" (Settings > Privacy >
  Advanced) relays everything with a warning about quality [unverified: secondary sources quoting Signal; support page 403].
  RingRTC uses TURN with UDP/TCP/TLS [unverified].
- **Google Meet**: UDP 3478 and 19302-19309 first. "If UDP ports are blocked, TCP will be used". Optional media over TLS 443.
  "Use of TCP or proxied TCP can decrease overall meeting quality" [established: Workspace admin doc].
- **Jitsi**: a second DNS name for TURN. nginx `stream` + `ssl_preread` maps the SNI to coturn:5349 or to the web server, on one IP:443
  [established: jitsi.github.io/handbook/docs/devops-guide/turn].
- **BigBlueButton**: HAProxy terminates TLS on 443. ALPN `h2`/`http/1.1` goes to nginx. No ALPN plus a non-HTTP first byte goes
  to coturn's plain TCP 3478. One name, one certificate, one IP [established: github.com/bigbluebutton/bbb-install/pull/579].
  Corollary: browsers' `turns:` ClientHello does not offer h2/http1.1 ALPN (RFC 7443 defines `stun.turn`; Chrome's exact ALPN is [unverified]).
- **LiveKit**: embedded TURN/TLS. "tls_port must be 443" without a load balancer. TURN/UDP on 443 for networks that allow QUIC.
  UDP preferred over TCP for congestion and latency. A separate TURN domain and certificate [established: docs.livekit.io self-hosting/deployment].
- **Cloudflare Realtime TURN**: anycast `turn.cloudflare.com`. UDP 3478 (alt 443/udp), TCP 3478 (alt 80/tcp), TLS 5349 (alt 443/tcp)
  [established: developers.cloudflare.com/realtime/turn]. Pricing is not checked here [unverified].
- **Tailscale**: every connection starts on the DERP relay (HTTP-based, works through strict egress) and upgrades to direct after
  "a few seconds". Birthday-paradox punching of hard NATs: 256 ports on one side and 1,024 probes give 98%. Two hard NATs are
  hopeless (0.01% after 20 s). STUN-based traversal is direct "over 90%" (estimate) [established: tailscale blog].
- **Zoom / WhatsApp / Matrix**: Zoom uses UDP 8801-8810 with TCP/443 and proxy fallback. WhatsApp uses Meta relays. Element Call uses
  LiveKit (above). [unverified, not fetched]

Common pattern [opinion, consistent across all of the above]: (a) **relay first, always available**; (b) **one endpoint that looks
like HTTPS on 443** (TLS, ideally the same name/IP as the web app or a CDN); (c) UDP preferred when it works, on 3478 and/or 443;
(d) many endpoints and IP families raced in parallel; (e) direct P2P only as an upgrade. We already have (a). We lack (b), (d) and
partly (c).

## 3. ICE/TURN configuration facts
- RFC 8656: allocation default lifetime 600 s. A permission lasts 300 s and is keyed on **peer IP only, not port**. A channel binding
  lasts 600 s. Assume a 1280-byte path MTU and keep payloads about 500 B. `turns:` default port is 5349 [established: rfc-editor.org/rfc/rfc8656].
  Consequence for us: both relays live on the same server IP, so a single relay candidate from the peer installs the permission that
  covers all of the peer's relays. Receiving **zero** peer candidates is fatal (cause 4).
- RFC 8445: aggressive nomination was removed (regular nomination only; Chrome has its own renomination). Pacing Ta default 50 ms
  [established: rfc-editor.org/rfc/rfc8445]. RFC 8838 trickle ICE (we trickle in 40 ms batches, `manager.ts:523-530`). RFC 7983:
  STUN (first byte 0-3), DTLS (20-63) and RTP (128-191) are demultiplexed by first byte on one port.
- libwebrtc timeouts: a connection is weak after 2.5 s without receive, write timeout 15 s, dead after 30 s
  [established for older snapshots: webrtc.googlesource.com p2p_constants.h; current values vary by release].
- W3C: `iceCandidatePoolSize` pre-gathers before `setLocalDescription`; `restartIce()`; `RTCPeerConnection.generateCertificate`
  plus `certificates:[cert]` gives a NEW PeerConnection the SAME DTLS fingerprint [established: w3.org/TR/webrtc].
- URL list. Gathering runs in parallel, so the order hardly matters. Chrome ranks relay UDP > TCP > TLS through local preference
  [unverified]. Each TCP/TLS URL costs one allocation per interface (measured, CALLS.md:46-55). Firefox warns above 2 URLs.
  Recommended set, at most 3: `turn:H:3478?transport=udp`, `turns:H:443?transport=tcp`, and one of `turn:H:443?transport=udp`
  (if 443/udp is free) or `turn:H:3478?transport=tcp`. 5349 adds little once 443 exists: networks that pass 5349 nearly always
  pass 3478 [opinion].
- Port 443 on one IP. Caddy owns 443/tcp **and 443/udp** (HTTP/3, `docker-compose.yml:79-81`). Options:
  (1) a second public IP (documented, CALLS.md:59-60);
  (2) an L4 router in front: nginx `stream`+`ssl_preread` (SNI `turn.DOMAIN` -> coturn:5349, else Caddy), HAProxy (BBB, ALPN), or
  Caddy with the `caddy-l4` plugin (custom build). coturn then sees the proxy's address as the client. coturn has a
  PROXY-protocol-v2 listener (`turnserver.conf` example) [unverified option name, check `turnserver --help` on 4.19];
  (3) TURN-UDP on 443 needs Caddy's HTTP/3 off (`servers { protocols h1 h2 }`) or a second IP.
- coturn: `external-ip=public/private` behind 1:1 NAT. `relay-ip` is only needed with several interfaces. Keep `no-multicast-peers`
  and the denied ranges. Keep `fingerprint`. `no-tcp-relay` is fine (it is about RFC 6062 TCP to peers, not TCP from clients).
  Rotate `static-auth-secret` by restarting both services (coturn also supports secrets in a DB for overlap [unverified]).

## 4. Fallback ladder and privacy
- Relay-only keeps the peer from seeing your IP. The cost is a relay hop and a total dependency on one server.
  `all` adds host/srflx/prflx pairs: often faster, survives a dead relay, but leaks the IP to the peer (Signal's default trade-off is
  "contacts P2P, strangers relayed").
  Safe ladder [opinion]: (1) relay over every transport in parallel (UDP, TLS-443); (2) if no relay pair connects in about 10-12 s AND
  the user has opted in (existing `calls.direct`, or a per-call "Try direct connection (shares your IP with X)" prompt on failure),
  build a new PC with `all`. Never fall back to direct silently.
- ICE restart vs a new PeerConnection. An ICE restart fixes path/IP changes (Wi-Fi <-> cellular, NAT rebinding) and keeps DTLS/SRTP.
  It cannot fix a stalled DTLS handshake, a broken certificate or a dead PC. Then build a new PC with the SAME certificate
  (`generateCertificate`, keep it in the session) so the pinned fingerprint (`manager.ts:496-501`) stays valid [established API, design opinion].
- Last resort: media over the app's WebSocket (Opus via WebCodecs/AudioWorklet, sealed with the call key, relayed by the server
  like `call` frames). It works wherever chat works (also through Cloudflare Tunnel). Cost: TCP head-of-line latency (often 200-500 ms
  under loss), about 20-40 kbit/s per direction through the app server, a lot of code, and the server learns call timing and volume
  (it already sees the signalling timing). Large and security-sensitive. Only after everything else [opinion].

## 5. Measurement (privacy-preserving)
Log locally only (an in-memory ring buffer, shown in a "Call diagnostics" panel the user can copy). No IPs, no ports, no candidate strings:
- per ICE URL kind (udp/tcp/tls, port): relay gathered yes/no and ms from `setLocalDescription` (from `RTCIceCandidate.relayProtocol`
  and `url`, then strip the host). `icecandidateerror` `errorCode` (701 unreachable, 401/403/437/486 quota) without `address`.
- `iceGatheringState`, `iceConnectionState` and `connectionState` (DTLS) transitions with ms.
- `getStats` `candidate-pair` (state succeeded, nominated): `local-candidate.relayProtocol` and type, `currentRoundTripTime`,
  `availableOutgoingBitrate`. `transport.dtlsState` and `selectedCandidatePairChanges`. Time to first inbound RTP byte (`inboundBytes`).
- the end reason: `no-relay` (nothing gathered) / `ice-failed` / `dtls-stuck` / `no-media` / `timeout`.
Typical numbers [opinion, derived]. TURN/UDP allocation = 2 RTT (401 challenge + Allocate), about 100-300 ms. TURN/TLS = TCP 1 RTT +
TLS 1-2 RTT + 2 RTT, about 0.3-1.5 s. An unreachable TCP/TLS URL burns the browser's connect timeout (several seconds) but runs in
parallel. Relay-to-relay ICE through one server normally connects in under 1 s after both candidate sets arrive.
Hostile-network tests (local, scriptable):
- network namespace or `docker run --cap-add NET_ADMIN` around the browser: `nft add rule inet f out udp dport != 53 drop`
  (UDP blocked), `tcp dport != {80,443} drop` (only web ports), `ip link set dev veth0 mtu 1280` (small MTU), `tc qdisc add dev veth0
  root netem delay 150ms loss 3%` (bad Wi-Fi).
- Playwright Chromium with `--use-fake-ui-for-media-stream --use-fake-device-for-media-stream`, two contexts through the real coturn
  (already in `playwright.calls.config.ts`). Add cases "UDP blocked -> TLS relay connects" and "MTU 1280 -> DTLS connected".
  Firefox via Playwright with `media.webrtc.enable_pq_hybrid_kex` toggled.
- Manual: `chrome://webrtc-internals` (selected pair, `relayProtocol`, dtlsState); `about:webrtc` in Firefox; `turnutils_uclient -t -S -p 443`.

## 6. Top suspected causes in THIS repo (with evidence)
| # | Suspect | Evidence | Confidence |
|---|---|---|---|
| S1 | No TURN endpoint on 443. Default URLs are 5349/3478; the standalone setup suggests TLS off | `docker-compose.yml:36`, `README.md:287,296`, `docs/CALLS.md:59-60` (443 needs a 2nd IP, untested) | high [opinion] |
| S2 | Regional DPI/IP throttling (if RU): STUN signature drop, 16 KB TCP freeze to hosting ASNs | the Telegram symptom; reports in §1 | medium, unknown location |
| S3 | ICE "connected" treated as success; DTLS failure looks like a silent "active" call; no `connectionState` watch | `manager.ts:540,563-571`; `rtc.ts` has no `connectionState` in `PeerLike` (`rtc.ts:4-20`) | medium |
| S4 | `ice` frames dropped on a send failure, never resent; a whole side's relay candidates can be lost during a WS blip | `manager.ts:100,696-698` | medium (needs a WS hiccup) |
| S5 | Late gathering: caller builds the PC only after `accept` (`manager.ts:442`), callee gathers only after the offer (pool 0, `rtc.ts:53`). Each adds 0.3-1.5 s of TLS setup on bad Wi-Fi | code | certain for latency, low for failure |
| S6 | `user-quota=12` vs per-interface TCP/TLS allocations (12/call on a 3-NIC laptop) + ICE restart + allocations of an earlier failed attempt (600 s lifetime if not released) -> 486 on restart/retry | `turnserver.conf.tmpl:57`, `coturn-entrypoint.sh:26`, CALLS.md:53-55 | low-medium |
| S7 | Server-side: behind NAT without hairpin (relay A -> relay B = own public IP), `TURN_ALLOW_SELF_IP` off by default; AAAA for DOMAIN but coturn v4-only | `coturn-entrypoint.sh:70-79`, CALLS.md:33-34 | unknown (would usually fail every call, not one Wi-Fi) |
| S8 | No diagnostics, so the user cannot tell "relay unreachable" from "DTLS stuck" from "peer offline" | no `icecandidateerror`/stats logging in `web-ui/src/calls` | certain (it blocks every fix) |

## 7. Prioritised changes (small, implementable)
| P | Change | Where | Impact | Security | Cost |
|---|---|---|---|---|---|
| 1 | Call diagnostics ring buffer + panel + end reasons (§5); no IPs | `calls/rtc.ts` (`PeerLike` adds `connectionState`, `onicecandidateerror`, `onconnectionstatechange`), `manager.ts`, a small UI in `features/calls` | turns guesswork into facts on the next failure | neutral (local only, no addresses) | S |
| 2 | TURN over TLS on **443** on the same IP: an optional compose profile `turn443` with an L4 SNI router (nginx `stream` + `ssl_preread`, Jitsi pattern) -> coturn 5349 for `turn.DOMAIN`, Caddy otherwise; Caddy moves to an internal port. Or document the second-IP path as primary. Default `TURN_URLS` = udp 3478 + turns 443 (+ tcp 3478) | `docker-compose.yml`, `deploy/`, CALLS.md, README (also flip the standalone advice to `TURN_TLS=on`). **Needs an ARCHITECTURE.md decision: new image** | biggest: beats port filtering on guest/corporate/hotel Wi-Fi and signature DPI on plain TURN | TLS hides TURN; the router sees SNI only; coturn loses the client IP (fewer logs; PROXY v2 if needed) | M |
| 3 | Watch `connectionState`; "active" only on `connected` (DTLS) or the first inbound bytes; ICE connected but DTLS not done in 8 s -> one rebuild of the PC with the same certificate (`generateCertificate` stored per call) | `manager.ts` `attachPeer/onIce`, `rtc.ts` `rtcConfig(certificates)` | fixes silent calls; recovers from DTLS/MTU stalls | keeps the fingerprint pin intact | S-M |
| 4 | Keep `ice` frames in the resend list (or resend all gathered local candidates on `connected` and with each restart offer) | `manager.ts:100` (remove `ice` from NOT_KEPT, raise the per-call cap) | removes a whole-call failure on a WS blip | neutral | S |
| 5 | Gather earlier: caller creates the PC with `iceCandidatePoolSize: 1` when the call starts; callee creates it on accept with pool 1 | `manager.ts:193-210,329,442`, `rtc.ts:53` | -0.3-1.5 s time to connect on TLS paths | relay allocations exist for unanswered calls (closed on end); no IP exposure | S |
| 6 | `TURN_USER_QUOTA` default 24; document 3 URLs max | `coturn-entrypoint.sh:26`, CALLS.md | avoids 486 on restart/retry on multi-NIC devices | one user can hold more ports (total-quota still caps) | XS |
| 7 | Optional TURN-UDP on 443 (Caddy `protocols h1 h2`, coturn `alt` port or second IP) | Caddyfile, conf template | helps QUIC-friendly firewalls with UDP quality | none | S, needs a test |
| 8 | Opt-in direct fallback on failure ("Try direct? shares your IP with X") using the existing `all` mode | `manager.ts` failConnect path, UI | rescues server-unreachable cases when both are on easy NATs | explicit consent; IP leak only after a yes | S |
| 9 | Operator option: an extra external anycast TURN list (e.g. Cloudflare Realtime: 443 tcp/udp, 80 tcp), creds minted server-side | `backend/internal/api/handlers.go:618-631`, config | helps when our IP/ASN is throttled (S2) | that operator sees both IPs and call timing; media stays DTLS-SRTP E2E with the pinned fingerprint | M (+ cost) |
| 10 | Last resort: audio over the app WebSocket (§4) | new | works wherever chat works | the server sees timing/volume | L |
Firefox users: until Firefox 158, relay-only paths can stall on the ML-KEM DTLS key share. Document the pref; detect it via P3.

## 8. What I could NOT determine: collect these first
1. **Server side**: the real `TURN_URLS` (`curl -s -b <session> https://DOMAIN/api/turn | jq .urls`), whether TLS is on, which ports
   are open in the firewall/router, the host's provider/ASN and country, whether the server is a home box behind NAT (`TURN_EXTERNAL_IP`,
   hairpin), and whether DOMAIN or the TURN host has an AAAA record.
2. **Callee's Wi-Fi**: from a laptop on it, `nc -vz -u H 3478`, `nc -vz H 3478`, `openssl s_client -connect H:5349 -servername H`,
   and the same on 443 for the web app. Better: `turnutils_uclient` from that network or the P1 panel showing which relay kinds gathered.
3. **Which stage failed**: stuck at "Connecting" for 30 s (no relay, ICE fail), or "active" with silence (DTLS/MTU), or never ringing
   (signalling/push).
4. **Country/ISP** of the callee and whether it works with mobile data or with a VPN on (it splits port filtering vs DPI vs IP throttling).
5. **Browser + version + OS** of both sides (Firefox 146-157, iOS version, PWA vs tab).

## Sources
- RFC 8656 TURN https://www.rfc-editor.org/rfc/rfc8656 ; RFC 8445 ICE https://www.rfc-editor.org/rfc/rfc8445 ; RFC 8838 https://www.rfc-editor.org/rfc/rfc8838 ;
  RFC 7983 https://www.rfc-editor.org/rfc/rfc7983 ; RFC 7443 (ALPN stun.turn) https://www.rfc-editor.org/rfc/rfc7443 ; RFC 7675 consent https://www.rfc-editor.org/rfc/rfc7675
- W3C WebRTC https://www.w3.org/TR/webrtc/
- libwebrtc constants https://webrtc.googlesource.com/src/+/main/p2p/base/p2p_constants.h
- Mozilla bug 2047968 (ML-KEM DTLS stall on TURN relay-only) https://bugzilla.mozilla.org/show_bug.cgi?id=2047968
- Mozilla bug 1322659 (too many STUN/TURN servers) https://bugzilla.mozilla.org/show_bug.cgi?id=1322659
- Telegram https://core.telegram.org/api/calls , https://core.telegram.org/constructor/phoneConnection , https://core.telegram.org/api/end-to-end/voice-calls
- Signal relay (secondary) https://techcrunch.com/2023/11/03/psa-chat-call-apps-reveal-ip-address/
- Google Meet network https://knowledge.workspace.google.com/admin/meet/prepare-your-network-for-meet-meetings-and-live-streams
- Jitsi TURN on 443 https://jitsi.github.io/handbook/docs/devops-guide/turn ; nginx ssl_preread https://nginx.org/docs/stream/ngx_stream_ssl_preread_module.html
- BigBlueButton HAProxy/ALPN https://github.com/bigbluebutton/bbb-install/pull/579
- LiveKit https://docs.livekit.io/home/self-hosting/deployment/ ; Cloudflare TURN https://developers.cloudflare.com/realtime/turn/
- Tailscale https://tailscale.com/blog/how-nat-traversal-works
- coturn example config (PROXY v2 listener) https://sources.debian.org/src/coturn/4.6.1-2/examples/etc/turnserver.conf
- Russia: https://blog.cloudflare.com/russian-internet-users-are-unable-to-access-the-open-internet/ , https://en.zona.media/article/2025/06/19/cloudflare ,
  https://github.com/net4people/bbs/issues/490 , https://www.themoscowtimes.com/2025/08/13/roskomnadzor-says-its-restricting-whatsapp-telegram-calls-a90198 ,
  https://habr.com/en/articles/971480 (STUN signature drop, community)
