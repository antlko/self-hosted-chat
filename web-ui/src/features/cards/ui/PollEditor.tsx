import { useLayoutEffect, useRef, useState } from 'preact/hooks';
import { engine } from '../../../app/state';
import { toast } from '../../../app/toast';
import { MAX_POLL_OPT, MAX_POLL_OPTS, MAX_POLL_Q } from '../../../engine';
import { IconPoll } from '../../actions/icons';
import { takeReply } from '../../messages/reply';
import { type Row, RowList, mkRow } from './RowList';
import { Sheet, Switch } from './Sheet';
import { cs } from './strings';

/** Poll editor in the composer's place: a question, 2..10 options, "Multiple answers". */
export function PollEditor({ chatId, q: q0 = '', close }: { chatId: string; q?: string; close: () => void }) {
  const [q, setQ] = useState(q0);
  const [rows, setRows] = useState<Row[]>(() => [mkRow(), mkRow()]);
  const [multi, setMulti] = useState(false);
  const [busy, setBusy] = useState(false);
  const save = useRef<HTMLButtonElement | null>(null);
  const qEl = useRef<HTMLInputElement>(null);
  useLayoutEffect(() => qEl.current?.focus({ preventScroll: true }), []);
  const opts = rows.map((r) => r.v.trim()).filter(Boolean);
  const canSave = !!q.trim() && opts.length >= 2;
  const dirty = !!q.trim() || opts.length > 0;
  const submit = async () => {
    if (!canSave || busy) return;
    setBusy(true);
    const { extras, restore } = takeReply(chatId);
    try {
      await engine.sendPoll(chatId, { q: q.trim(), opts, multi }, extras);
      close();
    } catch {
      restore();
      toast(cs('failed'));
      setBusy(false);
    }
  };
  return (
    <Sheet icon={<IconPoll />} title={cs('poll')} saveLabel={cs('pollSend')} canSave={canSave} busy={busy} dirty={dirty} onSave={() => void submit()} onClose={close} saveRef={save}>
      <input
        ref={qEl}
        class="cd-title-in"
        type="text"
        value={q}
        maxLength={MAX_POLL_Q}
        enterkeyhint="next"
        autocomplete="off"
        aria-label={cs('pollQ')}
        placeholder={cs('pollQ')}
        onInput={(e) => setQ((e.currentTarget as HTMLInputElement).value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && !e.isComposing && !e.ctrlKey && !e.metaKey) {
            e.preventDefault();
            document.querySelector<HTMLInputElement>('.cd-sheet .cd-row .cd-in')?.focus();
          }
        }}
      />
      <RowList rows={rows} setRows={setRows} min={2} max={MAX_POLL_OPTS} maxLen={MAX_POLL_OPT} label={(i) => cs('pollOpt', { n: i + 1 })} onDone={() => save.current?.focus()} />
      <button
        type="button"
        class="cd-add"
        disabled={rows.length >= MAX_POLL_OPTS}
        onClick={() => {
          setRows([...rows, mkRow()]);
          setTimeout(() => document.querySelector<HTMLInputElement>('.cd-sheet .cd-row:last-child .cd-in')?.focus(), 0);
        }}
      >
        + {cs('pollAddOpt')}
      </button>
      <Switch on={multi} onChange={setMulti} label={cs('pollMulti')} />
    </Sheet>
  );
}

export async function openPollEditor(chatId: string, q: string): Promise<void> {
  const { composerTakeover } = await import('../../../ui/extensions');
  composerTakeover.value = { chatId, render: (close) => <PollEditor chatId={chatId} q={q} close={close} /> };
}
