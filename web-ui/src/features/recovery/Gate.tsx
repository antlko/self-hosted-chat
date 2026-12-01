import type { ComponentChildren } from 'preact';
import { offerRecovery } from '../../app/recovery';
import { Lazy } from '../../ui/Lazy';

/** App-level gate (first chunk, tiny): while a restore wants to offer a new code, the offer screen replaces the app; the screen itself is lazy. */
export function AskRecovery({ children }: { children: ComponentChildren }) {
  if (!offerRecovery.value) return <>{children}</>;
  return <Lazy load={() => import('./AskRecovery')} pick={(m) => m.AskRecoveryScreen} />;
}
