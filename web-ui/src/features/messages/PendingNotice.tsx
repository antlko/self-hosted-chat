import { toast } from '../../app/toast';
import { engine } from '../../app/state';
import type { ChatSummary } from '../../engine';
import { t } from '../../i18n';

/**
 * A DIRECT chat whose other person is still waiting for our confirmation (the usual case: the account was just restored on this device, so the
 * server's word alone does not make the contact trusted). Without this the chat only says "Waiting for key" and the only way out was the info
 * screen. One tap confirms them in this chat (`acceptMember`); the safety number is one tap away on the shield for those who want to compare.
 */
export function PendingNotice({ chat }: { chat: ChatSummary }) {
  if (chat.kind !== 'direct' || chat.state !== 'active') return null;
  const pending = chat.members.filter((m) => !m.self && !m.left && m.newMemberPending && !m.keyChanged);
  if (!pending.length) return null;
  const accept = async () => {
    try {
      for (const m of pending) await engine.acceptMember(chat.chatId, m.userId);
    } catch {
      toast(t('on.err.generic'));
    }
  };
  return (
    <div class="banner plain pending-notice" role="status">
      <span class="banner-text">{t('chat.pendingConfirm')}</span>
      <button type="button" class="btn primary" onClick={() => void accept()}>
        {t('chat.pendingConfirmBtn')}
      </button>
    </div>
  );
}
