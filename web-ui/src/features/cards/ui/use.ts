import { useEffect, useState } from 'preact/hooks';
import { avatarSrc, ownAvatarSrc, peerAvatarSrc } from '../../../app/profile';
import { engine } from '../../../app/state';
import { toast } from '../../../app/toast';
import { nameInChat } from '../../messages/reply';
import type { Cards } from '../sync';
import { cs } from './strings';

/** The chat's card state (lazy `sync` module); null until it is loaded. Re-renders on every change of the cards state. */
export function useCards(chatId: string): Cards | null {
  const [c, setC] = useState<Cards | null>(null);
  useEffect(() => {
    let off: (() => void) | undefined;
    let live = true;
    void import('../sync').then((s) => {
      if (live) off = s.subscribe(chatId, setC);
    });
    return () => {
      live = false;
      off?.();
    };
  }, [chatId]);
  return c;
}

export function person(chatId: string, userId: string): { name: string; src?: string } {
  const m = engine.getChat(chatId)?.members.find((x) => x.userId === userId);
  const src = m?.self ? ownAvatarSrc(userId) : (peerAvatarSrc(userId) ?? (m ? avatarSrc(userId, m.avatar, m.avatarKey) : undefined));
  return { name: nameInChat(chatId, userId), ...(src ? { src } : {}) };
}

/** Shows a toast for a refused card action; returns whether it worked. */
export function report(r: { ok: true } | { ok: false; error: string }): boolean {
  if (r.ok) return true;
  toast(r.error === 'NOT_ALLOWED' ? cs('notAllowed') : r.error === 'LIMIT' ? cs('limit') : r.error === 'CLOSED' ? cs('pollClosedErr') : cs('failed'));
  return false;
}
