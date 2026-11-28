import type { JSX } from 'preact';

type P = JSX.IntrinsicElements['svg'];
const base = { width: 24, height: 24, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', 'stroke-width': 2, 'stroke-linecap': 'round', 'stroke-linejoin': 'round', 'aria-hidden': true, focusable: 'false' } as const;
const ic = (p: P, base: string): string => (typeof p.class === 'string' && p.class ? `${base} ${p.class}` : base);
export const IconSearch = (p: P) => (
  <svg {...base} {...p} class={ic(p, 'icon')}>
    <circle cx="11" cy="11" r="6.5" />
    <path d="M16 16l4.5 4.5" />
  </svg>
);
export const IconUp = (p: P) => (
  <svg {...base} {...p} class={ic(p, 'icon')}>
    <path d="M6 15l6-6 6 6" />
  </svg>
);
export const IconDown = (p: P) => (
  <svg {...base} {...p} class={ic(p, 'icon')}>
    <path d="M6 9l6 6 6-6" />
  </svg>
);
export const IconX = (p: P) => (
  <svg {...base} {...p} class={ic(p, 'icon')}>
    <path d="M6 6l12 12M18 6L6 18" />
  </svg>
);
