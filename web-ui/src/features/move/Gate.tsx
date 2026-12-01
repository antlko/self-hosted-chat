import type { ComponentChildren } from 'preact';
import { useEffect, useState } from 'preact/hooks';
import { engine } from '../../app/state';
import { Lazy } from '../../ui/Lazy';

/**
 * App-level gate (first chunk, tiny): a device that joined through "Move from another phone" but has not yet said "Continue as <name>"
 * (the page was reloaded in between; the package was already read once) shows that step again instead of the app. The screen is lazy.
 */
export function MoveResume({ children }: { children: ComponentChildren }) {
  const [pending, setPending] = useState<boolean | null>(null);
  useEffect(() => {
    let live = true;
    Promise.resolve()
      .then(() => engine.movePending())
      .then((p) => live && setPending(!!p), () => live && setPending(false));
    return () => {
      live = false;
    };
  }, []);
  if (pending === null) return null;
  if (!pending) return <>{children}</>;
  return <Lazy load={() => import('./NewDevice')} pick={(m) => m.NewDevice} onBack={() => undefined} onFinished={() => setPending(false)} />;
}
