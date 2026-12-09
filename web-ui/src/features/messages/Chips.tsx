import type { MessageView } from '../../engine';
import { avatarSrc, ownAvatarSrc, peerAvatarSrc } from '../../app/profile';
import { engine } from '../../app/state';
import { Avatar } from '../../ui/Avatar';
import { myEmoji, react } from './reactions';
import { nameInChat } from './reply';
import { ms } from './strings';

/** Photo of a reacting person: mine from the own profile, others from the live contact photo, else the chat member's photo. */
function reactorSrc(chatId: string, userId: string): string | undefined {
  const m = engine.getChat(chatId)?.members.find((x) => x.userId === userId);
  if (m?.self) return ownAvatarSrc(userId);
  return peerAvatarSrc(userId) ?? (m ? avatarSrc(userId, m.avatar, m.avatarKey) : undefined);
}

/** The reactions under a bubble: one chip per emoji (engine order), the reacting people's small avatars, a count when several, mine highlighted. */
export function Chips({ msg }: { msg: MessageView }) {
  const rs = msg.reactions;
  if (!rs?.length) return null;
  const mine = myEmoji(msg);
  return (
    <div class="rx-row" role="group" aria-label={ms('rxList')}>
      {rs.map((r) => {
        const isMine = r.emoji === mine;
        const names = r.userIds.map((u) => nameInChat(msg.chatId, u)).join(', ');
        const pending = isMine && !!msg.myReaction?.pending;
        return (
          <button
            key={r.emoji}
            type="button"
            class={`rx-chip${isMine ? ' mine' : ''}${pending ? ' pending' : ''}`}
            aria-pressed={isMine}
            aria-label={`${r.emoji} ${names}. ${isMine ? ms('rxRemove') : ms('rxAdd')}`}
            onClick={(e) => {
              e.stopPropagation();
              react(msg, r.emoji);
            }}
          >
            <span class="rx-emoji" aria-hidden="true">{r.emoji}</span>
            <span class="rx-who" aria-hidden="true">
              {r.userIds.slice(0, 3).map((u) => (
                <Avatar key={u} id={u} name={nameInChat(msg.chatId, u)} size={18} src={reactorSrc(msg.chatId, u)} />
              ))}
            </span>
            {r.userIds.length > 1 && (
              <span class="rx-n" aria-hidden="true">
                {r.userIds.length}
              </span>
            )}
          </button>
        );
      })}
    </div>
  );
}
