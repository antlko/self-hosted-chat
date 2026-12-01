import { presenceVersion } from '../app/presence';
import { connection, engine } from '../app/state';
import { Avatar } from './Avatar';

/** A green dot while the direct-chat peer is online. A tiny component of its own: on a presence change only the dots re-render, never the rows. */
export function OnlineDot({ userId }: { userId: string | undefined }) {
  void presenceVersion.value;
  if (!userId || connection.value !== 'connected' || typeof engine?.presenceOf !== 'function') return null;
  return engine.presenceOf(userId)?.online ? <i class="online-dot" aria-hidden="true" /> : null;
}

/** Avatar with the "online" dot. `peerId` is the other person of a DIRECT chat (groups never show presence). */
export function PresenceAvatar({ peerId, id, name, size = 48, src }: { peerId: string | undefined; id: string; name: string | null | undefined; size?: number; src?: string }) {
  return (
    <span class="av-wrap" style={{ '--s': `${size}px` }}>
      <Avatar id={id} name={name} size={size} src={src} />
      <OnlineDot userId={peerId} />
    </span>
  );
}
