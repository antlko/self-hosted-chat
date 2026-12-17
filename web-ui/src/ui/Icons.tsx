import type { JSX } from 'preact';

type P = JSX.IntrinsicElements['svg'];
const base = { width: 24, height: 24, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', 'stroke-width': 1.75, 'stroke-linecap': 'round', 'stroke-linejoin': 'round', 'aria-hidden': true, focusable: 'false' } as const;
const ic = (p: P, base: string): string => (typeof p.class === 'string' && p.class ? `${base} ${p.class}` : base);

export const IconBack = (p: P) => (
  <svg {...base} {...p} class={ic(p, 'icon icon-flip')}>
    <path d="M15 5l-7 7 7 7" />
  </svg>
);
export const IconClose = (p: P) => (
  <svg {...base} {...p} class={ic(p, 'icon')}>
    <path d="M6 6l12 12M18 6L6 18" />
  </svg>
);
export const IconCheck = (p: P) => (
  <svg {...base} {...p} class={ic(p, 'icon')}>
    <path d="M5 12.5l4.5 4.5L19 7.5" />
  </svg>
);
export const IconHeart = (p: P) => (
  <svg {...base} {...p} class={ic(p, 'icon')}>
    <path d="M12 20.5s-7.5-4.6-9.2-9.4C1.6 7.6 3.6 4.5 6.8 4.5c2 0 3.6 1.1 5.2 3 1.6-1.9 3.2-3 5.2-3 3.2 0 5.2 3.1 4 6.6-1.7 4.8-9.2 9.4-9.2 9.4z" />
  </svg>
);
export const IconPlus = (p: P) => (
  <svg {...base} {...p} class={ic(p, 'icon')}>
    <path d="M12 5v14M5 12h14" />
  </svg>
);
export const IconSend = (p: P) => (
  <svg {...base} {...p} class={ic(p, 'icon')} fill="currentColor" stroke="none">
    <path transform="translate(0.8 0)" d="M3.4 20.4l17.4-7.5a1 1 0 000-1.8L3.4 3.6a1 1 0 00-1.4 1.1l1.9 6.2 8.6 1.1-8.6 1.1-1.9 6.2a1 1 0 001.4 1.1z" />
  </svg>
);
export const IconSettings = (p: P) => (
  <svg {...base} {...p} class={ic(p, 'icon')}>
    <path d="M4 7h10M18 7h2M4 17h2M10 17h10" />
    <circle cx="16" cy="7" r="2" />
    <circle cx="8" cy="17" r="2" />
  </svg>
);
export const IconShield = ({ checked, ...p }: P & { checked?: boolean }) => (
  <svg {...base} {...p} class={ic(p, 'icon')}>
    <path d="M12 3l7 3v5c0 4.5-3 8-7 10-4-2-7-5.5-7-10V6z" />
    {checked ? <path d="M9 12l2.2 2.2L15.5 10" /> : <path d="M12 8v5M12 16v.01" />}
  </svg>
);
export const IconCopy = (p: P) => (
  <svg {...base} {...p} class={ic(p, 'icon')}>
    <rect x="9" y="9" width="11" height="11" rx="2" />
    <path d="M5 15V6a2 2 0 012-2h9" />
  </svg>
);
export const IconShare = (p: P) => (
  <svg {...base} {...p} class={ic(p, 'icon')}>
    <path d="M12 15V4M8 8l4-4 4 4M5 13v5a2 2 0 002 2h10a2 2 0 002-2v-5" />
  </svg>
);
export const IconMore = (p: P) => (
  <svg {...base} {...p} class={ic(p, 'icon')} fill="currentColor" stroke="none">
    <circle cx="5" cy="12" r="2" />
    <circle cx="12" cy="12" r="2" />
    <circle cx="19" cy="12" r="2" />
  </svg>
);
export const IconDown = (p: P) => (
  <svg {...base} {...p} class={ic(p, 'icon')}>
    <path d="M6 9l6 6 6-6" />
  </svg>
);
export const IconUsers = (p: P) => (
  <svg {...base} {...p} class={ic(p, 'icon')}>
    <circle cx="9" cy="8" r="3.2" />
    <path d="M3 19c0-3.3 2.7-5.5 6-5.5s6 2.2 6 5.5M16 5.2a3 3 0 010 5.6M18 14c2 .6 3.2 2.3 3.2 5" />
  </svg>
);
export const IconUser = (p: P) => (
  <svg {...base} {...p} class={ic(p, 'icon')}>
    <circle cx="12" cy="8" r="3.6" />
    <path d="M5 20c0-3.6 3-6 7-6s7 2.4 7 6" />
  </svg>
);
export const IconChevron = (p: P) => (
  <svg {...base} {...p} class={ic(p, 'icon icon-flip')}>
    <path d="M9 5l7 7-7 7" />
  </svg>
);
export const IconLock = (p: P) => (
  <svg {...base} {...p} class={ic(p, 'icon')}>
    <rect x="5" y="11" width="14" height="9" rx="2" />
    <path d="M8 11V8a4 4 0 018 0v3" />
  </svg>
);
export const IconMenu = (p: P) => (
  <svg {...base} {...p} class={ic(p, 'icon')}>
    <path d="M4 6h16M4 12h16M4 18h16" />
  </svg>
);
export const IconArchive = (p: P) => (
  <svg {...base} {...p} class={ic(p, 'icon')}>
    <path d="M3 5h18v4H3zM5 9v10h14V9M10 13h4" />
  </svg>
);
export const IconPin = (p: P) => (
  <svg {...base} {...p} class={ic(p, 'icon')}>
    <path d="M9 3h6l-1 6 3 3v2H7v-2l3-3zM12 14v7" />
  </svg>
);
export const IconUnpin = (p: P) => (
  <svg {...base} {...p} class={ic(p, 'icon')}>
    <path d="M9 3h6l-1 6 3 3v2H7v-2l3-3zM12 14v7M4 4l16 16" />
  </svg>
);
export const IconTrash = (p: P) => (
  <svg {...base} {...p} class={ic(p, 'icon')}>
    <path d="M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13M10 11v6M14 11v6" />
  </svg>
);
/** Fingerprint: the lock screen's passkey key. */
export const IconFingerprint = (p: P) => (
  <svg {...base} width="30" height="30" {...p} class={ic(p, 'icon')}>
    <path d="M12 10a2 2 0 00-2 2c0 1.02-.1 2.51-.26 4M14 13.12c0 2.38 0 6.38-1 8.88M17.29 21.02c.12-.6.43-2.3.5-3.02M2 12a10 10 0 0118-6M5 19.5C5.5 18 6 15 6 12a6 6 0 01.34-2M8.65 22c.21-.66.45-1.32.57-2M9 6.8a6 6 0 019 5.2v2M21.8 16c.2-2 .13-5.35 0-6" />
  </svg>
);
export const IconMoon = (p: P) => (
  <svg {...base} {...p} class={ic(p, 'icon')}>
    <path d="M20 14.5A8 8 0 019.5 4 8 8 0 1020 14.5z" />
  </svg>
);
export const IconRefresh = (p: P) => (
  <svg {...base} {...p} class={ic(p, 'icon')}>
    <path d="M20 12a8 8 0 11-2.3-5.7M20 4v5h-5" />
  </svg>
);

// ---- ADR-014 set (Settings tiles, message / chat menus): 24 grid, 1.75 stroke, currentColor. Directional ones mirror under RTL (icon-flip). ----
export const IconReply = (p: P) => (
  <svg {...base} {...p} class={ic(p, 'icon icon-flip')}>
    <path d="M9 7L4 12l5 5M4 12h10a6 6 0 016 6v1" />
  </svg>
);
export const IconForward = (p: P) => (
  <svg {...base} {...p} class={ic(p, 'icon icon-flip')}>
    <path d="M15 7l5 5-5 5M20 12H10a6 6 0 00-6 6v1" />
  </svg>
);
export const IconSelect = (p: P) => (
  <svg {...base} {...p} class={ic(p, 'icon')}>
    <circle cx="12" cy="12" r="9" />
    <path d="M8 12.5l2.7 2.7L16 9.8" />
  </svg>
);
export const IconFolder = (p: P) => (
  <svg {...base} {...p} class={ic(p, 'icon')}>
    <path d="M3 7a2 2 0 012-2h4l2 2h8a2 2 0 012 2v8a2 2 0 01-2 2H5a2 2 0 01-2-2z" />
  </svg>
);
export const IconBell = (p: P) => (
  <svg {...base} {...p} class={ic(p, 'icon')}>
    <path d="M6 16v-5a6 6 0 0112 0v5l1.5 2h-15zM10 21h4" />
  </svg>
);
export const IconBellOff = (p: P) => (
  <svg {...base} {...p} class={ic(p, 'icon')}>
    <path d="M6 16v-5a6 6 0 0112 0v5l1.5 2h-15zM10 21h4M4 4l16 16" />
  </svg>
);
export const IconPalette = (p: P) => (
  <svg {...base} {...p} class={ic(p, 'icon')}>
    <path d="M12 3a9 9 0 100 18c1.4 0 2-1 2-2 0-1.4-1-1.5-1-2.8 0-1 .8-1.7 1.8-1.7H17a4 4 0 004-4c0-4-4-7.5-9-7.5z" />
    <circle cx="7.5" cy="11" r="1" fill="currentColor" stroke="none" />
    <circle cx="10" cy="7.5" r="1" fill="currentColor" stroke="none" />
    <circle cx="14.5" cy="7.5" r="1" fill="currentColor" stroke="none" />
  </svg>
);
export const IconGlobe = (p: P) => (
  <svg {...base} {...p} class={ic(p, 'icon')}>
    <circle cx="12" cy="12" r="9" />
    <path d="M3 12h18M12 3c2.6 2.6 4 5.6 4 9s-1.4 6.4-4 9c-2.6-2.6-4-5.6-4-9s1.4-6.4 4-9z" />
  </svg>
);
export const IconEye = (p: P) => (
  <svg {...base} {...p} class={ic(p, 'icon')}>
    <path d="M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7S2 12 2 12z" />
    <circle cx="12" cy="12" r="3" />
  </svg>
);
export const IconKey = (p: P) => (
  <svg {...base} {...p} class={ic(p, 'icon')}>
    <circle cx="8" cy="15" r="4" />
    <path d="M11 12l9-9M16 7l3 3M14 9l2 2" />
  </svg>
);
export const IconLink = (p: P) => (
  <svg {...base} {...p} class={ic(p, 'icon')}>
    <path d="M10 14a4 4 0 005.7 0l3-3a4 4 0 00-5.7-5.7l-1 1M14 10a4 4 0 00-5.7 0l-3 3a4 4 0 005.7 5.7l1-1" />
  </svg>
);
export const IconPhone = (p: P) => (
  <svg {...base} {...p} class={ic(p, 'icon')}>
    <path d="M5 4h4l2 5-2.5 1.5a11 11 0 005 5L15 13l5 2v4a2 2 0 01-2 2A16 16 0 013 6a2 2 0 012-2z" />
  </svg>
);
export const IconDevice = (p: P) => (
  <svg {...base} {...p} class={ic(p, 'icon')}>
    <rect x="7" y="2.5" width="10" height="19" rx="2.5" />
    <path d="M11 18h2" />
  </svg>
);
export const IconLogout = (p: P) => (
  <svg {...base} {...p} class={ic(p, 'icon icon-flip')}>
    <path d="M9 4H6a2 2 0 00-2 2v12a2 2 0 002 2h3M16 8l4 4-4 4M20 12H9" />
  </svg>
);
export const IconCrown = (p: P) => (
  <svg {...base} {...p} class={ic(p, 'icon')}>
    <path d="M3 8l4.5 4L12 5l4.5 7L21 8l-2 11H5z" />
  </svg>
);
export const IconImage = (p: P) => (
  <svg {...base} {...p} class={ic(p, 'icon')}>
    <rect x="3" y="4" width="18" height="16" rx="2" />
    <circle cx="9" cy="10" r="1.8" />
    <path d="M21 15.5l-5-5L7 20" />
  </svg>
);
export const IconSparkle = (p: P) => (
  <svg {...base} {...p} class={ic(p, 'icon')}>
    <path d="M11 4l1.9 5.1L18 11l-5.1 1.9L11 18l-1.9-5.1L4 11l5.1-1.9zM19 3v4M17 5h4" />
  </svg>
);
export const IconEyeOff = (p: P) => (
  <svg {...base} {...p} class={ic(p, 'icon')}>
    <path d="M3 3l18 18M10.6 6.2A10 10 0 0112 6c6.4 0 10 6 10 6a17 17 0 01-3.2 3.9M6.6 7.7A16.6 16.6 0 002 12s3.6 7 10 7a9.6 9.6 0 003.4-.6M9.9 9.9a3 3 0 004.2 4.2" />
  </svg>
);
export const IconInfo = (p: P) => (
  <svg {...base} {...p} class={ic(p, 'icon')}>
    <circle cx="12" cy="12" r="9" />
    <path d="M12 11v5M12 7.8v.2" />
  </svg>
);
export const IconUserMinus = (p: P) => (
  <svg {...base} {...p} class={ic(p, 'icon')}>
    <circle cx="9.5" cy="8" r="3.5" />
    <path d="M3 20c0-3.6 2.9-6 6.5-6s6.5 2.4 6.5 6M17.5 10.5h4" />
  </svg>
);
