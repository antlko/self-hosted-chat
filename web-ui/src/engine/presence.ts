/**
 * Presence ("online" / "last seen"), docs/decisions/ADR-003-presence.md. State is in memory only (never stored): it is loaded from
 * GET /api/presence on every connect and kept current by `presence` frames. The SERVER decides who may see whom (active direct-chat
 * peers who both show presence); this class only holds what the server sent and never shows anything while disconnected.
 */
import type { WirePresence } from '../api/types';
import type { Ctx } from './ctx';
import { EngineError } from './errors';

export interface PresenceInfo {
  online: boolean;
  /** Epoch ms at minute precision; null = the peer hides it or never connected. */
  lastSeenAt: number | null;
}

const REFRESH_DELAY_MS = 500;

export class PresenceService {
  private map = new Map<string, PresenceInfo>();
  private show = true;
  private tick = 0;
  private frameTick = new Map<string, number>();
  private peerKey = '';
  /** chatId -> the other members' ids of each active direct chat (see onChats). */
  private peersOf: Map<string, string> | undefined;
  private timer: unknown;
  private epoch = 0;

  constructor(private readonly c: Ctx) {}

  /** What to display for `userId`; undefined while not connected (never stale-looking) or when the server told us nothing. */
  of(userId: string): PresenceInfo | undefined {
    if (!this.show || !this.c.online()) return undefined;
    return this.map.get(userId);
  }

  get showPresence(): boolean {
    return this.show;
  }

  private changed(userIds: Iterable<string>): void {
    this.c.events.emit('presence', { userIds: [...userIds] });
  }

  /** Reads the own setting from the server (GET /api/me). Unknown/failed = keeps the last known value. */
  async loadSetting(): Promise<boolean> {
    try {
      const me = await this.c.api.me();
      this.show = me.showPresence !== false;
    } catch {
      /* keep */
    }
    return this.show;
  }

  /** GET /api/presence; replaces the map. Returns what the server sent (empty when hiding or failed). */
  async refresh(): Promise<(PresenceInfo & { userId: string })[]> {
    const epoch = this.epoch;
    const start = ++this.tick;
    let peers: WirePresence[];
    try {
      peers = (await this.c.api.presence()).peers ?? [];
    } catch {
      return [];
    }
    if (epoch !== this.epoch || !this.show) return [];
    const next = new Map<string, PresenceInfo>();
    for (const p of peers) {
      if (typeof p?.userId !== 'string') continue;
      if ((this.frameTick.get(p.userId) ?? 0) > start && this.map.has(p.userId)) next.set(p.userId, this.map.get(p.userId)!); // a newer frame won the race
      else next.set(p.userId, { online: p.online === true, lastSeenAt: parse(p.lastSeenAt) });
    }
    const ids = new Set([...this.map.keys(), ...next.keys()]);
    this.map = next;
    this.changed(ids);
    return peers.filter((p) => next.has(p.userId)).map((p) => ({ userId: p.userId, ...next.get(p.userId)! }));
  }

  onConnected(): void {
    void this.loadSetting().then(async (show) => {
      if (show) await this.refresh();
      else this.clear();
    });
  }

  onDisconnected(): void {
    this.changed(this.map.keys()); // `of()` now answers undefined: the UI hides the line
  }

  onFrame(f: { userId: string; online: boolean; lastSeenAt: string | null }): void {
    if (!this.show || typeof f.userId !== 'string') return;
    this.frameTick.set(f.userId, ++this.tick);
    this.map.set(f.userId, { online: f.online === true, lastSeenAt: parse(f.lastSeenAt) });
    this.changed([f.userId]);
    if (f.online === true) this.c.profsync.onPeerOnline(f.userId); // lazy profile push: a peer that is behind on my photo is here now
  }

  /** Called when chats changed: a new/removed direct-chat peer needs a fresh list (coalesced). */
  onChats(chatIds?: readonly string[]): void {
    if (!this.show) {
      this.peersOf = undefined;
      return;
    }
    // Only the chats named by the event are looked at (the per-chat peers are remembered); the sorted key is rebuilt only when some chat's peers really changed.
    let changed = !this.peersOf;
    const all = !this.peersOf || !chatIds;
    if (all) this.peersOf = new Map();
    for (const id of all ? this.c.chats.keys() : chatIds!) {
      const ch = this.c.chats.get(id);
      const now = ch && ch.kind === 'direct' && ch.state === 'active' ? this.c.activeMembers(id).filter((m) => m.userId !== this.c.session.userId).map((m) => m.userId).join(',') : '';
      if ((this.peersOf!.get(id) ?? '') === now) continue;
      changed = true;
      if (now) this.peersOf!.set(id, now);
      else this.peersOf!.delete(id);
    }
    if (!changed) return;
    const key = [...this.peersOf!.values()].join(',').split(',').filter(Boolean).sort().join(',');
    if (key === this.peerKey) return;
    const first = this.peerKey === '';
    this.peerKey = key;
    if (first || !this.c.online()) return; // the connect path loads it
    this.c.timers.clearTimeout(this.timer);
    this.timer = this.c.timers.setTimeout(() => void this.refresh(), REFRESH_DELAY_MS);
  }

  async setShow(show: boolean): Promise<void> {
    if (!this.c.isActive()) throw new EngineError('PASSIVE_TAB', 'another tab holds the account lock');
    await this.c.api.setShowPresence(show);
    this.show = show;
    if (!show) this.clear();
    else await this.refresh();
  }

  private clear(): void {
    this.epoch++;
    const ids = [...this.map.keys()];
    this.map = new Map();
    this.frameTick.clear();
    if (ids.length) this.changed(ids);
  }

  reset(): void {
    this.epoch++;
    this.c.timers.clearTimeout(this.timer);
    this.map = new Map();
    this.frameTick.clear();
    this.peerKey = '';
    this.peersOf = undefined;
    this.show = true;
  }
}

function parse(v: string | null | undefined): number | null {
  if (!v) return null;
  const n = Date.parse(v);
  return Number.isFinite(n) ? n : null;
}
