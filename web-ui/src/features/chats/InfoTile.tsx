import type { ComponentChildren, JSX } from 'preact';

type P = JSX.IntrinsicElements['svg'];
/** A speech bubble (the "Message" tile); the shared icon set has none. Same drawing rules as ui/Icons.tsx. */
export const IconBubble = (p: P) => (
  <svg width={24} height={24} viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width={1.75} stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false" class="icon" {...p}>
    <path d="M4 5.5A2.5 2.5 0 016.5 3h11A2.5 2.5 0 0120 5.5v8a2.5 2.5 0 01-2.5 2.5H11l-4.5 4v-4h0A2.5 2.5 0 014 13.5z" />
  </svg>
);

/** One compact quick action of the profile / group info screen: an icon over a short label (Telegram style). `aria` is the full accessible name when the label is short. */
export function InfoTile({ icon, label, aria, testId, popup, disabled, onClick }: { icon: ComponentChildren; label: string; aria?: string; testId?: string; popup?: boolean; disabled?: boolean; onClick: (e: MouseEvent) => void }) {
  return (
    <button type="button" class="info-tile" aria-label={aria} aria-haspopup={popup ? 'dialog' : undefined} data-testid={testId} disabled={disabled} onClick={(e) => onClick(e)}>
      <span class="info-tile-ico" aria-hidden="true">
        {icon}
      </span>
      <span class="info-tile-lab">{label}</span>
    </button>
  );
}
