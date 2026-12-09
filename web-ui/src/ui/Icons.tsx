import type { JSX } from 'preact';

type P = JSX.IntrinsicElements['svg'];
const base = { width: 24, height: 24, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', 'stroke-width': 2, 'stroke-linecap': 'round', 'stroke-linejoin': 'round', 'aria-hidden': true, focusable: 'false' } as const;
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
