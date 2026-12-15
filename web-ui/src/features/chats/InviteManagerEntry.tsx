import { chats } from '../../app/state';
import { navigate } from '../../app/router';
import { IconLink } from '../../ui/Icons';
import { InfoTile } from './InfoTile';
import { inf } from './infoStrings';
import { iv } from './inviteStrings';

/** Route of the invite manager screen (a lazy chunk; this entry stays tiny so GroupInfo does not pull it in). */
export const inviteManagerPath = (chatId: string): string => `/c/${encodeURIComponent(chatId)}/invites`;

/** Quick-action tile of GroupInfo: shown for admins of active groups only. The accessible name stays the long "Manage invite links". */
export function InviteManagerEntry({ chatId }: { chatId: string }) {
  const chat = chats.value.find((c) => c.chatId === chatId);
  if (!chat || chat.kind !== 'group' || chat.role !== 'admin' || chat.state !== 'active') return null;
  return <InfoTile icon={<IconLink />} label={inf('invites')} aria={iv('entry')} testId="invite-manager-entry" onClick={() => navigate(inviteManagerPath(chatId))} />;
}
