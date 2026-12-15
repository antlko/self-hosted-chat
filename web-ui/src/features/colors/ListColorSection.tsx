import { colorPrefs } from './state';
import { colors } from './instance';
import { Swatches } from './Swatches';
import { cc } from './strings';

/** "Chat list colour": the background of the left panel, from the palette. Local, never sent. */
export function ListColorSection() {
  return (
    <div data-testid="cc-list">
      <Swatches value={colorPrefs.value.list} label={cc('listTitle')} onPick={(id) => void colors.setList(id).catch(() => undefined)} />
      <p class="cc-hint muted">{cc('listHint')}</p>
    </div>
  );
}
