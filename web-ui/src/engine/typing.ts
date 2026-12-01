/**
 * "Typing..." for direct chats (docs/decisions/ADR-004-typing.md). Ephemeral and in memory only: the peer's frame arms a short
 * expiry timer, nothing is stored, nothing is shown while disconnected. Same pair rule as presence (the SERVER enforces it:
 * both sides must show presence); this class additionally sends and shows nothing while our own setting is off.
 */
import type { Ctx } from './ctx';
import type { PresenceService } from './presence';

/** How long a typing signal is shown without a refresh (the sender repeats every SEND_GAP_MS while typing). */
export const TYPING_TTL_MS = 6000;
/** Minimum gap between frames we send for one chat. */
export const TYPING_SEND_GAP_MS = 3000;

export class TypingService {
  private expiry = new Map<string, unknown>(); // chatId -> timer
  private sentAt = new Map<string, number>(); // chatId -> when we last sent

  constructor(
    private readonly c: Ctx,
    private readonly presence: PresenceService,
  ) {}

  /** True while the peer of the direct chat `chatId` is typing (never while disconnected or when we hide presence). */
  isTyping(chatId: string): boolean {
    return this.expiry.has(chatId) && this.presence.showPresence && this.c.online();
  }

  /** Tells the peer that we are typing in `chatId` (throttled; silently does nothing when it may not or cannot be sent). */
  notify(chatId: string): void {
    if (!this.c.isActive() || !this.c.online() || !this.presence.showPresence) return;
    const chat = this.c.chats.get(chatId);
    if (!chat || chat.kind !== 'direct' || chat.state !== 'active') return;
    const now = this.c.now();
    const last = this.sentAt.get(chatId);
    if (last !== undefined && now - last < TYPING_SEND_GAP_MS) return;
    if (this.c.send({ t: 'typing', chatId })) this.sentAt.set(chatId, now);
  }

  onFrame(f: { chatId: string; userId: string }): void {
    if (!this.presence.showPresence || typeof f.chatId !== 'string' || typeof f.userId !== 'string') return;
    const chat = this.c.chats.get(f.chatId);
    if (!chat || chat.kind !== 'direct' || chat.state !== 'active' || f.userId === this.c.session.userId) return;
    if (!this.c.activeMembers(f.chatId).some((m) => m.userId === f.userId)) return;
    this.c.timers.clearTimeout(this.expiry.get(f.chatId));
    this.expiry.set(
      f.chatId,
      this.c.timers.setTimeout(() => this.clear(f.chatId), TYPING_TTL_MS),
    );
    this.c.events.emit('typing', { chatId: f.chatId });
  }

  /** A message frame arrived: it ends "typing" only when it comes from the peer (not the echo of our own message from another device). */
  onMessage(chatId: string, fromDevice: string): void {
    if (this.c.activeMembers(chatId).some((m) => m.deviceId === fromDevice && m.userId !== this.c.session.userId)) this.clear(chatId);
  }

  /** Drops the signal of one chat (a message arrived) or of all chats (disconnect, reset). */
  clear(chatId?: string): void {
    const ids = chatId === undefined ? [...this.expiry.keys()] : this.expiry.has(chatId) ? [chatId] : [];
    for (const id of ids) {
      this.c.timers.clearTimeout(this.expiry.get(id));
      this.expiry.delete(id);
      this.c.events.emit('typing', { chatId: id });
    }
  }

  reset(): void {
    this.clear();
    this.sentAt.clear();
  }
}
