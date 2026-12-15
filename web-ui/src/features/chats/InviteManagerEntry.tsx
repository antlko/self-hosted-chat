import { chats } from '../../app/state';
import { navigate } from '../../app/router';
import { iv } from './inviteStrings';

/** Route of the invite manager screen (a lazy chunk; this entry stays tiny so GroupInfo does not pull it in). */
export const inviteManagerPath = (chatId: string): string => `/c/${encodeURIComponent(chatId)}/invites`;

/** Entry row for GroupInfo: shown for admins of active groups only. */
export function InviteManagerEntry({ chatId }: { chatId: string }) {
  const chat = chats.value.find((c) => c.chatId === chatId);
  if (!chat || chat.kind !== 'group' || chat.role !== 'admin' || chat.state !== 'active') return null;
  return (
    <button type="button" class="btn secondary" data-testid="invite-manager-entry" title={iv('entryHint')} onClick={() => navigate(inviteManagerPath(chatId))}>
      {iv('entry')}
    </button>
  );
}
