import { useEffect, useState } from 'preact/hooks';
import { peerAvatarSrc, peerBackground } from '../../app/profile';
import { chats, engine } from '../../app/state';
import { chatPath } from '../../app/router';
import { toast } from '../../app/toast';
import type { SafetyInfo } from '../../engine';
import { t } from '../../i18n';
import { Avatar } from '../../ui/Avatar';
import { IconShield } from '../../ui/Icons';
import { Qr } from '../../ui/Qr';
import { Lazy } from '../../ui/Lazy';
import { Screen } from '../../ui/Screen';

const loadBackdrop = () => import('../wallpaper/InfoBackdrop');

export function SafetyScreen({ chatId, userId }: { chatId: string; userId: string }) {
  const chat = chats.value.find((c) => c.chatId === chatId);
  const member = chat?.members.find((m) => m.userId === userId);
  const [info, setInfo] = useState<SafetyInfo | null>(null);
  const [verified, setVerified] = useState(false);
  const trust = member?.trust;

  useEffect(() => {
    let live = true;
    engine.getSafetyNumber(userId).then((i) => live && setInfo(i), () => undefined);
    return () => {
      live = false;
    };
  }, [userId, trust, member?.keyChanged]);

  const isVerified = verified || (info?.trust === 'verified' && !info.forPendingKey);
  const groups = info?.digits.split(' ') ?? [];
  const name = member?.name ?? t('common.unknown');
  const peerBg = peerBackground(userId);

  return (
    <Screen title={t('safety.title')} back={chatPath(chatId)}>
      <div class="safety">
        {/* the contact's profile background (ADR-016); in a direct chat, else the chat's own background */}
        {(peerBg || chat?.kind === 'direct') && <Lazy load={loadBackdrop} pick={(m) => m.InfoBackdrop} chatId={chat?.kind === 'direct' ? chatId : undefined} bg={peerBg} />}
        <div class="info-head">
          <Avatar id={userId} name={name} size={64} src={peerAvatarSrc(userId)} />
          <h3>{name}</h3>
        </div>
        {info?.forPendingKey && <p class="error">{t('safety.changed')}</p>}
        <div class="digits" aria-label={t('safety.title')}>
          {(groups.length ? groups : Array.from({ length: 12 }, () => '·····')).map((g, i) => (
            <span key={i}>{g}</span>
          ))}
        </div>
        <Qr text={info?.qrPayload ?? ''} label={t('safety.title')} />
        {isVerified ? (
          <p class="verified-pill">
            <IconShield checked />
            {t('safety.verified')}
          </p>
        ) : (
          <button
            type="button"
            class="btn primary"
            disabled={!info}
            onClick={() => {
              engine.verifyContact(userId).then(
                (ok) => (ok ? setVerified(true) : toast(t('on.err.generic'))),
                () => toast(t('on.err.generic')),
              );
            }}
          >
            {t('safety.verify')}
          </button>
        )}
      </div>
    </Screen>
  );
}
