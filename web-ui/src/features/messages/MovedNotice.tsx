import { engine } from '../../app/state';
import type { ChatSummary } from '../../engine';
import { t } from '../../i18n';

/**
 * One-time, non-blocking notice: a contact moved to a new device (or restored their account) and our verification survived a VERIFIED chain
 * of signed links. Dismissing persists (the engine remembers it per move), so it is never shown again for that move.
 */
export function MovedNotice({ chat }: { chat: ChatSummary }) {
  const mv = chat.moved;
  if (!mv) return null;
  const name = mv.name ?? t('common.unknown');
  return (
    <div class="banner plain moved-notice" role="status" data-kind={mv.kind}>
      <span class="banner-text">{t(mv.kind === 'recovery' ? (mv.verified ? 'chat.restored' : 'chat.restoredPlain') : mv.verified ? 'chat.moved' : 'chat.movedPlain', { name })}</span>
      <button type="button" class="btn" onClick={() => void engine.dismissMoved(mv.userId)}>
        {t('common.close')}
      </button>
    </div>
  );
}
