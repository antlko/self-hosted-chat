import { IconPalette } from '../../ui/Icons';
import { Segmented, Tile } from '../settings/ui';
import { MERMAID_MODES, chooseMermaidMode, mermaidMode } from './mermaidMode';
import { mm } from './mermaidStrings';

/** Settings row: how diagrams in articles are shown (code / both / diagram). Same markup as the language row. */
export function MermaidModeRow() {
  return (
    <div class="srow-seg" data-testid="mermaid-mode">
      <div class="srow static">
        <Tile icon={IconPalette} tone="blue" />
        <span class="srow-main">
          <span class="srow-label">{mm('row')}</span>
        </span>
      </div>
      <Segmented value={mermaidMode.value} label={mm('row')} options={MERMAID_MODES.map((id) => ({ id, text: mm(id) }))} onPick={chooseMermaidMode} />
    </div>
  );
}
