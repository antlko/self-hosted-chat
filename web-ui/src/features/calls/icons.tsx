import type { JSX } from 'preact';

type P = JSX.IntrinsicElements['svg'];
const b = { width: 24, height: 24, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', 'stroke-width': 2, 'stroke-linecap': 'round', 'stroke-linejoin': 'round', 'aria-hidden': true, focusable: 'false', class: 'icon' } as const;

export const IconPhone = (p: P) => (
  <svg {...b} {...p}>
    <path d="M5 4h4l2 5-2.5 1.5a11 11 0 005 5L15 13l5 2v4a2 2 0 01-2 2A16 16 0 013 6a2 2 0 012-2z" />
  </svg>
);
export const IconVideo = (p: P) => (
  <svg {...b} {...p}>
    <rect x="3" y="6" width="13" height="12" rx="3" />
    <path d="M16 10l5-3v10l-5-3z" />
  </svg>
);
export const IconHangup = (p: P) => (
  <svg {...b} {...p}>
    <path d="M3 14c5-4 13-4 18 0l-1.5 3-4-1.2v-2.3a10 10 0 00-7 0v2.3L4.5 17z" />
  </svg>
);
export const IconMic = (p: P) => (
  <svg {...b} {...p}>
    <rect x="9" y="3" width="6" height="11" rx="3" />
    <path d="M5 11a7 7 0 0014 0M12 18v3" />
  </svg>
);
export const IconMicOff = (p: P) => (
  <svg {...b} {...p}>
    <path d="M9 9V6a3 3 0 015.6-1.5M15 10v1a3 3 0 01-4.5 2.6M5 11a7 7 0 0011 5.6M12 18v3M3 3l18 18" />
  </svg>
);
export const IconCamOff = (p: P) => (
  <svg {...b} {...p}>
    <path d="M10 6h3a3 3 0 013 3v1l5-3v10M3 3l18 18M3 8v7a3 3 0 003 3h8" />
  </svg>
);
export const IconFlip = (p: P) => (
  <svg {...b} {...p}>
    <path d="M4 12a8 8 0 0113.7-5.6L20 9M20 4v5h-5M20 12a8 8 0 01-13.7 5.6L4 15M4 20v-5h5" />
  </svg>
);
export const IconSpeaker = (p: P) => (
  <svg {...b} {...p}>
    <path d="M4 9v6h4l5 4V5L8 9zM16.5 9a4 4 0 010 6M19 6.5a8 8 0 010 11" />
  </svg>
);
export const IconLoud = (p: P) => (
  <svg {...b} {...p}>
    <path d="M3 9v6h3.5l4.5 4V5L6.5 9zM14.5 8.5a5 5 0 010 7M17 5.5a9 9 0 010 13M19.5 3a13 13 0 010 18" />
  </svg>
);
export const IconMoon = (p: P) => (
  <svg {...b} {...p}>
    <path d="M20 14.5A8 8 0 019.5 4 8 8 0 1020 14.5z" />
  </svg>
);
