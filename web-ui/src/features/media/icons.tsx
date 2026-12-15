import type { JSX } from 'preact';
import type { FileKind } from '../../media/filename';

type P = JSX.IntrinsicElements['svg'];
const base = { width: 24, height: 24, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', 'stroke-width': 2, 'stroke-linecap': 'round', 'stroke-linejoin': 'round', 'aria-hidden': true, focusable: 'false' } as const;

export const IconAttach = (p: P) => (
  <svg {...base} {...p} class="icon">
    <path d="M20.5 11.5l-8 8a5 5 0 01-7-7l8.5-8.5a3.3 3.3 0 014.7 4.7L10.2 17.2a1.7 1.7 0 01-2.4-2.4l7.6-7.6" />
  </svg>
);
export const IconTransfer = (p: P) => (
  <svg {...base} {...p} class="icon">
    <path d="M4 8h13M13.5 4.5L17 8l-3.5 3.5" />
    <path d="M20 16H7M10.5 12.5L7 16l3.5 3.5" />
  </svg>
);
export const IconMic = (p: P) => (
  <svg {...base} {...p} class="icon">
    <rect x="9" y="3" width="6" height="11" rx="3" />
    <path d="M5.5 11a6.5 6.5 0 0013 0M12 17.5V21" />
  </svg>
);
export const IconImage = (p: P) => (
  <svg {...base} {...p} class="icon">
    <rect x="3.5" y="4.5" width="17" height="15" rx="3" />
    <circle cx="9" cy="10" r="1.6" />
    <path d="M4 17l5-4.5 4 3.5 3-2.5 4 3.5" />
  </svg>
);
export const IconFileDoc = (p: P) => (
  <svg {...base} {...p} class="icon">
    <path d="M6.5 3h7l4.5 4.5V19a2 2 0 01-2 2h-9.5a2 2 0 01-2-2V5a2 2 0 012-2z" />
    <path d="M13.5 3v4.5H18" />
  </svg>
);
export const IconPlay = (p: P) => (
  <svg {...base} {...p} class="icon" fill="currentColor" stroke="none">
    <path d="M8 5.2v13.6a1 1 0 001.5.86l11-6.8a1 1 0 000-1.72l-11-6.8A1 1 0 008 5.2z" />
  </svg>
);
export const IconPause = (p: P) => (
  <svg {...base} {...p} class="icon" fill="currentColor" stroke="none">
    <rect x="6" y="4.5" width="4.2" height="15" rx="1.4" />
    <rect x="13.8" y="4.5" width="4.2" height="15" rx="1.4" />
  </svg>
);
export const IconTrash = (p: P) => (
  <svg {...base} {...p} class="icon">
    <path d="M4 7h16M9.5 7V4.5h5V7M6.5 7l.8 12a2 2 0 002 1.9h5.4a2 2 0 002-1.9l.8-12M10 11v6M14 11v6" />
  </svg>
);
export const IconDownload = (p: P) => (
  <svg {...base} {...p} class="icon">
    <path d="M12 4v11M7.5 11l4.5 4.5 4.5-4.5M5 20h14" />
  </svg>
);
export const IconCheck = (p: P) => (
  <svg {...base} {...p} class="icon">
    <path d="M5 12.5l4.5 4.5L19 7.5" />
  </svg>
);
export const IconRetry = (p: P) => (
  <svg {...base} {...p} class="icon">
    <path d="M20 12a8 8 0 11-2.6-5.9M20 4v5h-5" />
  </svg>
);
export const IconAlert = (p: P) => (
  <svg {...base} {...p} class="icon">
    <circle cx="12" cy="12" r="9" />
    <path d="M12 7.5v5.5M12 16.5v.01" />
  </svg>
);
export const IconChevronLeft = (p: P) => (
  <svg {...base} {...p} class="icon">
    <path d="M15 5l-7 7 7 7" />
  </svg>
);

/** File-type glyph; `kind` only changes the inner mark, the page outline is shared. */
export function IconFileKind({ kind }: { kind: FileKind }) {
  const mark: Record<FileKind, JSX.Element> = {
    image: <path d="M8 17l3-3 2 2 2.5-2.5L18 16" />,
    video: <path d="M10 11l4 2.5-4 2.5z" fill="currentColor" />,
    audio: <path d="M10 17v-5l5-1v5M10 17a1.4 1.4 0 11-1.4-1.4M15 16a1.4 1.4 0 11-1.4-1.4" />,
    pdf: <path d="M8.5 16.5h7M8.5 13.5h7M8.5 10.5h3" />,
    archive: <path d="M12 8v1.5M12 11v1.5M12 14v1.5M10.5 16.5h3" />,
    doc: <path d="M8.5 11h7M8.5 14h7M8.5 17h4" />,
    sheet: <path d="M8.5 11h7M8.5 14h7M8.5 17h7M12 10v8" />,
    text: <path d="M8.5 12h7M8.5 15h5" />,
    other: <path d="M9 14.5h6" />,
  };
  return (
    <svg {...base} class="icon">
      <path d="M6.5 3h7l4.5 4.5V19a2 2 0 01-2 2h-9.5a2 2 0 01-2-2V5a2 2 0 012-2z" />
      <path d="M13.5 3v4.5H18" />
      {mark[kind]}
    </svg>
  );
}

/** Progress ring (determinate). `value` 0..1; no CSS transition (state updates, not an animation). */
export function Ring({ value, size = 44, stroke = 3, spin }: { value: number; size?: number; stroke?: number; spin?: boolean }) {
  const r = (size - stroke) / 2;
  const c = 2 * Math.PI * r;
  const v = Math.max(0.04, Math.min(1, value));
  return (
    <svg class={`ring${spin ? ' spin' : ''}`} width={size} height={size} viewBox={`0 0 ${size} ${size}`} aria-hidden="true" focusable="false">
      <circle cx={size / 2} cy={size / 2} r={r} fill="none" stroke="currentColor" stroke-opacity=".25" stroke-width={stroke} />
      <circle cx={size / 2} cy={size / 2} r={r} fill="none" stroke="currentColor" stroke-width={stroke} stroke-linecap="round" stroke-dasharray={`${c * v} ${c}`} transform={`rotate(-90 ${size / 2} ${size / 2})`} />
    </svg>
  );
}
export const IconCam = (p: P) => (
  <svg {...base} {...p} class="icon">
    <rect x="3" y="6" width="13" height="12" rx="3" />
    <path d="M16 10.5l5-3v9l-5-3" />
  </svg>
);
export const IconFlipCam = (p: P) => (
  <svg {...base} {...p} class="icon">
    <path d="M20 8.5V6.2a1 1 0 00-1-1h-2.2l-1.3-1.7H8.5L7.2 5.2H5a1 1 0 00-1 1V17a1 1 0 001 1h5" />
    <path d="M14 18h5a1 1 0 001-1v-4" />
    <path d="M17.5 15.5L14 18l3.5 2.5M6.5 10.5L10 8M10 8L6.5 5.5" />
  </svg>
);
export const IconStop = (p: P) => (
  <svg {...base} {...p} class="icon" fill="currentColor" stroke="none">
    <rect x="6" y="6" width="12" height="12" rx="2.6" />
  </svg>
);
