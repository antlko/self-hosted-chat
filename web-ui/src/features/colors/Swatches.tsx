import { PALETTE } from './palette';
import { cc, type CcKey } from './strings';
import './colors.css';

/**
 * A radio group of the palette's swatches (plus "default"): the only way to choose a colour. `value` '' = default. Each swatch shows the
 * preset's own gradient, so what you tap is what you get.
 */
export function Swatches({ value, onPick, label, disabled }: { value: string; onPick: (id: string) => void; label: string; disabled?: boolean }) {
  return (
    <div class="cc-grid" role="radiogroup" aria-label={label}>
      <button type="button" role="radio" aria-checked={value === ''} aria-label={`${label}: ${cc('none')}`} title={cc('none')} class="cc-sw cc-sw-none" data-cc-id="" disabled={disabled} onClick={() => onPick('')}>
        <span aria-hidden="true">∅</span>
      </button>
      {PALETTE.map((p) => (
        <button
          key={p.id}
          type="button"
          role="radio"
          aria-checked={value === p.id}
          aria-label={`${label}: ${cc(p.id as CcKey)}`}
          title={cc(p.id as CcKey)}
          class="cc-sw"
          style={`--cc-sw:linear-gradient(135deg, ${p.avatar[0]}, ${p.avatar[1]})`}
          data-cc-id={p.id}
          disabled={disabled}
          onClick={() => onPick(p.id)}
        />
      ))}
    </div>
  );
}
