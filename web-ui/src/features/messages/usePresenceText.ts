import { useEffect, useState } from 'preact/hooks';
import { presenceVersion } from '../../app/presence';
import { connection, engine } from '../../app/state';
import { t } from '../../i18n';
import { presenceText } from '../chats/presenceText';

/**
 * Subtitle text for a direct-chat peer ("typing…" while `chatId` is given and the peer is typing there), recomputed every 60 s and when the tab becomes visible again. Empty while the client is not
 * connected (nothing stale is shown), when the peer hides it, or when the server told us nothing.
 */
export function usePresenceText(userId: string | undefined, chatId?: string): string {
  void presenceVersion.value;
  const conn = connection.value;
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!userId) return;
    const tick = () => setNow(Date.now());
    const id = setInterval(tick, 60_000);
    const vis = () => document.visibilityState === 'visible' && tick();
    document.addEventListener('visibilitychange', vis);
    return () => {
      clearInterval(id);
      document.removeEventListener('visibilitychange', vis);
    };
  }, [userId]);
  if (!userId || conn !== 'connected' || typeof engine?.presenceOf !== 'function') return '';
  if (chatId && typeof engine.isTyping === 'function' && engine.isTyping(chatId)) return t('chat.typing');
  return presenceText(engine.presenceOf(userId), now);
}
