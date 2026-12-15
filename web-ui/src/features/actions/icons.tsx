import type { JSX } from 'preact';

type P = JSX.IntrinsicElements['svg'];
const base = {
  width: 24,
  height: 24,
  viewBox: '0 0 24 24',
  fill: 'none',
  stroke: 'currentColor',
  'stroke-width': 1.75,
  'stroke-linecap': 'round',
  'stroke-linejoin': 'round',
  'aria-hidden': true,
  focusable: 'false',
} as const;

export const IconChecklist = (p: P) => (
  <svg {...base} {...p} class="icon">
    <path d="M4 7l1.8 1.8L9 5.5M4 16.5l1.8 1.8L9 15" />
    <path d="M13 7.5h7M13 17h7" />
  </svg>
);
export const IconPoll = (p: P) => (
  <svg {...base} {...p} class="icon">
    <path d="M5 20V11M12 20V4M19 20v-6" />
  </svg>
);
export const IconArticle = (p: P) => (
  <svg {...base} {...p} class="icon">
    <path d="M5 4.5h14M5 9.5h14M5 14.5h8M5 19.5h10" />
  </svg>
);
