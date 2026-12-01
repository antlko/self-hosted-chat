import { deleteSelection, forwardSelection } from './menuHost';
import { clearSelection, selection } from './selection';
import { ms } from './strings';

/** Replaces the chat header while messages are being selected: "Forward N | Delete N | Cancel". */
export function SelectionBar({ chatId }: { chatId: string }) {
  const n = selection.value?.items.size ?? 0;
  return (
    <header class="bar chat-bar sel-bar">
      <button type="button" class="sel-btn" disabled={n === 0} onClick={(e) => forwardSelection(e.currentTarget as HTMLElement)}>
        {ms('selForward', { n })}
      </button>
      <button type="button" class="sel-btn danger" disabled={n === 0} onClick={(e) => deleteSelection(e.currentTarget as HTMLElement)}>
        {ms('selDelete', { n })}
      </button>
      <span class="sel-count sr-only" role="status" aria-live="polite">
        {ms('fwdSelected', { n })}
      </span>
      <button type="button" class="sel-btn sel-cancel" onClick={() => clearSelection(chatId)}>
        {ms('selCancel')}
      </button>
    </header>
  );
}
