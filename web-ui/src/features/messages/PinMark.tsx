import { useEffect, useState } from 'preact/hooks';
import { IconPin } from '../../ui/Icons';
import { pinned } from '../pins/marks';

const OUT_MS = 160;

/** Small pin next to the time of a pinned message (ADR-013). Reads one tiny signal; fades in on pin and out on unpin. */
export function PinMark({ chatId, id }: { chatId: string; id: string }) {
  const on = !!pinned.value[chatId]?.has(id);
  const [vis, setVis] = useState(on);
  useEffect(() => {
    if (on) return setVis(true);
    const t = setTimeout(() => setVis(false), OUT_MS);
    return () => clearTimeout(t);
  }, [on]);
  if (!on && !vis) return null;
  return <IconPin class={`pin-mark${on ? '' : ' out'}`} width={13} height={13} data-testid="pin-mark" />;
}
