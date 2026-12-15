import { useRef, useState } from 'preact/hooks';
import { avatarSrc, peerAvatarSrc, peerBackground, useOwnProfile } from '../../app/profile';
import { chats, engine } from '../../app/state';
import { chatPath, navigate } from '../../app/router';
import { toast } from '../../app/toast';
import type { MemberView } from '../../engine';
import { plural, t } from '../../i18n';
import { Avatar } from '../../ui/Avatar';
import { PresenceAvatar } from '../../ui/PresenceAvatar';
import { usePresenceText } from '../messages/usePresenceText';
import { ds } from '../../ui/dialogStrings';
import { openConfirm } from '../../ui/confirm';
import { IconChevron, IconImage, IconLogout, IconPalette, IconPhone, IconShield, IconTrash, IconUserMinus, IconUsers } from '../../ui/Icons';
import { Screen } from '../../ui/Screen';
import { archiveChat, unarchiveChat } from './archive';
import { ar } from './archiveStrings';
import { openDeleteChatDialog } from './rowMenu';
import { wp } from '../wallpaper/strings';
import { appVersionText } from './appVersion';
import { ph } from '../profile/strings';
import { openPhotoEditor, openPresetPhotoEditor } from '../profile/PhotoControl';
import { cc } from '../colors/strings';
import { ProfileHero } from '../profilebg/ProfileHero';
import { Dialog, DialogAction } from '../../ui/Dialog';
import { openOverlay } from '../../ui/overlays';
import { callsAvailable, inCall } from '../calls/host';
import { IconVideo } from '../calls/icons';
import { startCall } from '../calls/loader';
import { ct } from '../calls/strings';
import { IconCamera } from '../profile/icons';
import { InfoTile, IconBubble } from './InfoTile';
import { inf } from './infoStrings';
import { InviteManagerEntry } from './InviteManagerEntry';
import './appver.css';
import './info.css';

function memberName(m: MemberView): string {
  return m.self ? t('common.you') : (m.name ?? t('common.unknown'));
}

function TrustBadge({ m }: { m: MemberView }) {
  if (m.self) return null;
  const ok = (m.trust === 'verified' || m.trust === 'vouched') && !m.keyChanged;
  return (
    <span class={`trust ${ok ? 'ok' : m.newMemberPending || m.keyChanged ? 'warn' : ''}`}>
      <IconShield checked={ok} width={16} height={16} />
      {m.keyChanged ? t('safety.changed') : t(`trust.${m.trust}`)}
    </span>
  );
}

/** The group photo sheet (a bottom sheet on phones, a card on desktop): choose / colour / remove (only with a photo). Same layers as the own-photo sheet. */
function openGroupPhotoSheet(o: { has: boolean; title: string; chatId: string; pick: () => void; remove: () => void; opener: HTMLElement | null }): void {
  let next: (() => void) | null = null;
  openOverlay({
    id: 'group-photo-sheet',
    kind: 'dialog',
    label: inf('photoSheet'),
    onClose: () => {
      // a following layer must wait until this one's history entry has popped AND the popstate handler has finished (it would remove a layer opened inside it)
      const f = next;
      next = null;
      if (f) setTimeout(f, 0);
      else setTimeout(() => o.opener?.isConnected && o.opener.focus({ preventScroll: true }), 0);
    },
    render: (close) => (
      <Dialog tone="accent" icon={<IconCamera class="icon" />} title={inf('photoSheet')} focus="first" onCancel={close}>
        <DialogAction
          tone="accent"
          icon={<IconImage />}
          label={ph(o.has ? 'groupChange' : 'groupAdd')}
          testId="group-photo-change"
          onClick={() => {
            o.pick(); // inside the tap: the browser only opens the picker for a user gesture
            close();
          }}
        />
        <DialogAction
          tone="accent"
          icon={<IconPalette />}
          label={cc('photoColors')}
          testId="group-photo-colors"
          onClick={() => {
            next = () => openPresetPhotoEditor(o.title, o.chatId);
            close();
          }}
        />
        {o.has && (
          <DialogAction
            tone="danger"
            icon={<IconTrash />}
            label={ph('groupRemove')}
            testId="group-photo-remove"
            onClick={() => {
              next = o.remove;
              close();
            }}
          />
        )}
      </Dialog>
    ),
  });
}

export function GroupInfo({ chatId }: { chatId: string }) {
  const chat = chats.value.find((c) => c.chatId === chatId);
  const [confirm, setConfirm] = useState<string | null>(null); // 'role:' + userId (make / remove admin)
  const photoInput = useRef<HTMLInputElement>(null);
  const own = useOwnProfile();
  const peerId = chat && chat.kind === 'direct' && chat.state === 'active' ? chat.members.find((m) => !m.self && !m.left)?.userId : undefined;
  const presence = usePresenceText(peerId);
  const peer = chat && chat.kind === 'direct' ? chat.members.find((m) => !m.self && !m.left) : undefined;
  if (!chat) return <Screen title={t('info.title')} back={chatPath(chatId)}>{null}</Screen>;
  const group = chat.kind === 'group';
  const active = chat.members.filter((m) => !m.left);
  const isAdmin = chat.role === 'admin';
  const title = chat.title ?? t('chats.untitled');

  const guard = async (fn: () => Promise<unknown>) => {
    try {
      await fn();
    } catch {
      toast(t('on.err.generic'));
    }
  };

  const canAdd = (group || (chat.waitingForJoin && isAdmin)) && chat.state === 'active'; // every ACTIVE member of a group may invite (the server enforces it); in a direct chat only the creator, while nobody has joined
  const canPhoto = group && isAdmin && chat.state === 'active';
  const canCall = !group && callsAvailable.value && chat.state === 'active' && chat.blockedBy.length === 0 && !!peer;
  const busy = inCall.value;

  return (
    <Screen title={t('info.title')} back={chatPath(chatId)}>
      <div class="info-page">
        <ProfileHero bg={group ? undefined : peerBackground(peerId)} variant="info">
          <div class="info-head">
            <PresenceAvatar peerId={peerId} id={chatId} name={title} size={96} src={group ? avatarSrc(chatId, chat.avatar, chat.avatarKey) : peerAvatarSrc(chat.members.find((m) => !m.self && !m.left)?.userId)} />
            <h3>
              <bdi>{title}</bdi>
            </h3>
            <p class="muted">{group ? plural('chat.members', active.length) : presence}</p>
          </div>
        </ProfileHero>
        {canPhoto && (
          <input
            ref={photoInput}
            class="photo-input"
            type="file"
            accept="image/*"
            tabIndex={-1}
            aria-hidden="true"
            data-testid="group-photo-input"
            onChange={(e) => {
              const el = e.target as HTMLInputElement;
              const f = el.files?.[0];
              el.value = ''; // the same file can be picked again
              if (f) openPhotoEditor(f, chatId);
            }}
          />
        )}
        <div class="info-tiles" role="group" aria-label={inf('actions')}>
          {!group && chat.state === 'active' && <InfoTile icon={<IconBubble />} label={inf('message')} testId="info-message" onClick={() => navigate(chatPath(chatId))} />}
          {canCall && <InfoTile icon={<IconPhone />} label={inf('call')} aria={ct('audio')} testId="info-call" disabled={busy} onClick={() => peer && void startCall(chatId, peer.userId, false)} />}
          {canCall && <InfoTile icon={<IconVideo />} label={inf('video')} aria={ct('video')} testId="info-video" disabled={busy} onClick={() => peer && void startCall(chatId, peer.userId, true)} />}
          {canAdd && <InfoTile icon={<IconUsers />} label={t('info.add')} onClick={() => navigate(`${chatPath(chatId)}/invite`)} />}
          <InviteManagerEntry chatId={chatId} />
          <InfoTile icon={<IconImage />} label={inf('background')} aria={wp('row')} onClick={() => navigate(`${chatPath(chatId)}/background`)} />
          {canPhoto && (
            <InfoTile
              icon={<IconCamera class="icon" />}
              label={inf('photo')}
              aria={inf('photoMore')}
              testId="group-photo-tile"
              popup
              onClick={(e) =>
                openGroupPhotoSheet({
                  has: !!chat.avatar,
                  title,
                  chatId,
                  pick: () => photoInput.current?.click(),
                  remove: () => void guard(async () => { await engine.setGroupPhoto(chatId, null); toast(ph('groupRemoved')); }),
                  opener: e.currentTarget as HTMLElement,
                })
              }
            />
          )}
        </div>
        <section class="info-sec">
          <h4 class="info-sec-head">
            {t('info.members')}
            <span class="info-sec-n">{active.length}</span>
          </h4>
          <ul class="members info-members ig">
            {active.map((m) => (
              <li key={m.userId} class="member" data-user={m.userId}>
                <button
                  type="button"
                  class="member-main"
                  disabled={m.self}
                  onClick={() => navigate(`${chatPath(chatId)}/safety/${encodeURIComponent(m.userId)}`)}
                >
                  <Avatar id={m.userId} name={memberName(m)} size={44} src={m.self ? avatarSrc(m.userId, own?.avatar) : peerAvatarSrc(m.userId)} />
                  <span class="member-text">
                    <span class="member-name">
                      <bdi>{memberName(m)}</bdi>
                      {m.role === 'admin' && group && <span class="tag">{t('info.admin')}</span>}
                    </span>
                    <TrustBadge m={m} />
                    {group && !m.self && <span class="member-app" data-testid="member-app">{appVersionText(m.app)}</span>}
                  </span>
                  {!m.self && <IconChevron />}
                </button>
                {m.newMemberPending && (
                  <button type="button" class="btn primary small" onClick={() => void guard(() => engine.acceptMember(chatId, m.userId))}>
                    {t('info.accept')}
                  </button>
                )}
                {group && isAdmin && !m.self && chat.state === 'active' && (
                  <span class="member-actions">
                    {confirm === `role:${m.userId}` ? (
                      <span class="confirm">
                        <button
                          type="button"
                          class="btn primary small"
                          data-testid="role-confirm"
                          onClick={() => void guard(async () => { await engine.setMemberRole(chatId, m.userId, m.role === 'admin' ? 'member' : 'admin'); setConfirm(null); })}
                        >
                          {m.role === 'admin' ? t('info.removeAdmin') : t('info.makeAdmin')}
                        </button>
                        <button type="button" class="btn text small" onClick={() => setConfirm(null)}>
                          {t('common.cancel')}
                        </button>
                      </span>
                    ) : (
                      <button type="button" class="btn text small" data-testid="role-btn" onClick={() => setConfirm(`role:${m.userId}`)}>
                        {m.role === 'admin' ? t('info.removeAdmin') : t('info.makeAdmin')}
                      </button>
                    )}
                    <button
                      type="button"
                      class="btn text small danger-text"
                      onClick={(e) =>
                        openConfirm({
                          id: 'remove-member',
                          title: ds('removeTitle', { name: memberName(m) }),
                          description: ds('removeDesc', { name: memberName(m) }),
                          icon: <IconUserMinus />,
                          action: t('info.remove'),
                          opener: e.currentTarget as HTMLElement,
                          run: () => engine.removeMember(chatId, m.userId),
                          errorText: t('on.err.generic'),
                        })
                      }
                    >
                      {t('info.remove')}
                    </button>
                  </span>
                )}
              </li>
            ))}
          </ul>
        </section>
        {!group && peer && <p class="muted info-app" data-testid="info-app">{appVersionText(peer.app)}</p>}
        <div class="ig info-acts" role="group" aria-label={inf('danger')}>
          {chat.state === 'active' && (
            <button type="button" class="info-act" onClick={() => void (chat.archived ? unarchiveChat(chatId) : archiveChat(chatId))}>
              {chat.archived ? ar('unarchive') : ar('archive')}
            </button>
          )}
          <button type="button" class="info-act danger" onClick={(e) => openDeleteChatDialog(chat, e.currentTarget as HTMLElement)}>
            {ar('del')}
          </button>
          {chat.state === 'active' && (
            <button
              type="button"
              class="info-act danger"
              onClick={(e) =>
                openConfirm({
                  id: 'leave-chat',
                  title: ds('leaveTitle'),
                  description: ds('leaveDesc'),
                  icon: <IconLogout />,
                  action: t('info.leaveConfirm'),
                  sub: ds('leaveSub'),
                  opener: e.currentTarget as HTMLElement,
                  run: () => engine.leaveChat(chatId),
                  after: () => navigate('/', { replace: true }),
                  errorText: t('on.err.generic'),
                })
              }
            >
              {t('info.leave')}
            </button>
          )}
        </div>
      </div>
    </Screen>
  );
}
