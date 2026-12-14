import type { ComponentChildren, JSX } from 'preact';
import { IconChevron } from '../../ui/Icons';
import { Hint } from '../../ui/Hint';

/** Building blocks of the Settings page: grouped cards, rows with a coloured icon tile, switch rows (ADR-014 section 3). */
export type Tone = 'blue' | 'green' | 'orange' | 'red' | 'purple' | 'teal' | 'grey';
type IconC = (p: JSX.IntrinsicElements['svg']) => JSX.Element;

/** The first eight groups fade in 15 ms apart (the delay comes from --i); later ones appear at once. */
const stagger = (i: number | undefined): string => `--i:${Math.min(i ?? 8, 8)}`;

export function Group({ head, hint, hintId, foot, i, children, class: cls }: { head?: ComponentChildren; hint?: ComponentChildren; hintId?: string; foot?: ComponentChildren; i?: number; children: ComponentChildren; class?: string }) {
  return (
    <section class={`sg${cls ? ` ${cls}` : ''}`} style={stagger(i)}>
      {head && (
        <h4 class="sg-head">
          {head}
          {hint && <Hint id={hintId}>{hint}</Hint>}
        </h4>
      )}
      <div class="sg-card">{children}</div>
      {foot && <p class="sg-foot">{foot}</p>}
    </section>
  );
}

export function Tile({ icon: I, tone }: { icon: IconC; tone: Tone }) {
  return (
    <span class="stile" data-tone={tone} aria-hidden="true">
      <I />
    </span>
  );
}

/** Padding block inside a card (forms, long content). */
export const Pad = ({ children, class: cls }: { children: ComponentChildren; class?: string }) => <div class={`sg-pad${cls ? ` ${cls}` : ''}`}>{children}</div>;

/** A tappable row. The button's accessible name is the label only: keep `value`/`sub` out of rows that tests and screen readers find by name. */
export function Row({ icon, tone, label, sub, value, chevron, onClick, danger, disabled, id }: { icon?: IconC; tone?: Tone; label: ComponentChildren; sub?: ComponentChildren; value?: ComponentChildren; chevron?: boolean; onClick: () => void; danger?: boolean; disabled?: boolean; id?: string }) {
  return (
    <button type="button" id={id} class={`srow${danger ? ' danger' : ''}${icon ? '' : ' noicon'}`} disabled={disabled} onClick={onClick}>
      {icon && <Tile icon={icon} tone={tone ?? 'blue'} />}
      <span class="srow-main">
        <span class="srow-label">{label}</span>
        {sub && <span class="srow-sub">{sub}</span>}
      </span>
      {value && <span class="srow-val">{value}</span>}
      {chevron && <IconChevron class="srow-chev" />}
    </button>
  );
}

/** A row with a switch (role=switch, the thumb moves with a transform). An optional Hint sits beside the row, outside the button. */
export function SwitchRow({ icon, tone, label, on, disabled, onToggle, hint, hintId }: { icon?: IconC; tone?: Tone; label: ComponentChildren; on: boolean; disabled?: boolean; onToggle: () => void; hint?: ComponentChildren; hintId?: string }) {
  return (
    <div class="srow-wrap">
      <button type="button" class={`srow${icon ? '' : ' noicon'}`} role="switch" aria-checked={on} aria-describedby={hint ? hintId : undefined} disabled={disabled} onClick={onToggle}>
        {icon && <Tile icon={icon} tone={tone ?? 'blue'} />}
        <span class="srow-main">
          <span class="srow-label">{label}</span>
        </span>
        <span class="switch" aria-hidden="true" />
      </button>
      {hint && <Hint id={hintId}>{hint}</Hint>}
    </div>
  );
}

/** Segmented control (radiogroup) with a sliding thumb: one element moves with a transform, no layout changes. */
export function Segmented<T extends string>({ value, options, label, onPick }: { value: T; options: { id: T; text: string }[]; label: string; onPick: (v: T) => void }) {
  const idx = Math.max(0, options.findIndex((o) => o.id === value));
  return (
    <div class="sseg" role="radiogroup" aria-label={label} style={`--n:${options.length};--idx:${idx}`}>
      <span class="sseg-thumb" aria-hidden="true" />
      {options.map((o) => (
        <button key={o.id} type="button" role="radio" aria-checked={o.id === value} class={o.id === value ? 'on' : ''} onClick={() => onPick(o.id)}>
          {o.text}
        </button>
      ))}
    </div>
  );
}
