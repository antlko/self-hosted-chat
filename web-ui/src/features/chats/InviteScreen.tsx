import { useEffect, useState } from 'preact/hooks';
import { dateOf } from '../../app/format';
import { chats, engine } from '../../app/state';
import { chatPath, navigate } from '../../app/router';
import { t } from '../../i18n';
import { Qr } from '../../ui/Qr';
import { Screen } from '../../ui/Screen';
import { InviteActions } from './InviteActions';

export const inviteLink = (code: string): string => `${location.origin}/j#${code}`;

/** QR + Share + Copy for a chat invite. Switches to the chat when the (direct) partner joins. */
export function InviteScreen({ chatId }: { chatId: string }) {
  const [link, setLink] = useState<string | null>(null);
  const [until, setUntil] = useState<number | null>(null);
  const [failed, setFailed] = useState(false);
  const chat = chats.value.find((c) => c.chatId === chatId);
  const group = chat?.kind === 'group';

  useEffect(() => {
    let live = true;
    engine.createInvite(chatId).then(
      (r) => {
        if (!live) return;
        setLink(inviteLink(r.code));
        setUntil(r.expiresAt);
      },
      () => live && setFailed(true),
    );
    return () => {
      live = false;
    };
  }, [chatId]);

  // direct chat: the partner joined -> back to the normal chat view (toast comes from the store)
  const joined = chat && !chat.waitingForJoin;
  useEffect(() => {
    if (joined && !group) navigate(chatPath(chatId), { replace: true });
  }, [joined, group, chatId]);

  return (
    <Screen title={t('invite.title')} back={chatPath(chatId)}>
      <div class="invite">
        {failed ? (
          <p class="error">{t('invite.failed')}</p>
        ) : (
          <>
            <Qr text={link ?? ''} />
            {link ? <InviteActions link={link} /> : <div class="invite-actions placeholder" />}
            {until !== null && <p class="set-hint">{t('invite.validUntil', { date: dateOf(until) })}</p>}
            {group && (
              <button type="button" class="btn text" onClick={() => navigate(chatPath(chatId), { replace: true })}>
                {t('common.done')}
              </button>
            )}
          </>
        )}
      </div>
    </Screen>
  );
}
