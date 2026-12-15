import { useLayoutEffect, useRef, useState } from 'preact/hooks';
import { engine } from '../../../app/state';
import { toast } from '../../../app/toast';
import { MAX_TODO_ITEMS, MAX_TODO_ITEMS_TOTAL, MAX_TODO_TEXT, MAX_TODO_TITLE, type MessageView, newItemId } from '../../../engine';
import { IconChecklist } from '../../actions/icons';
import { takeReply } from '../../messages/reply';
import { type Row, RowList, mkRow } from './RowList';
import { Sheet, Switch } from './Sheet';
import { cs } from './strings';

export interface TodoEdit {
  msg: MessageView;
  title: string;
  items: { id: string; text: string }[];
}

/** Checklist editor, in place of the composer pill (create) or for the author's `set` (edit). Typing `/todo`, Enter, items, Save is the whole flow. */
export function TodoEditor({ chatId, title: t0 = '', edit, close }: { chatId: string; title?: string; edit?: TodoEdit; close: () => void }) {
  const [title, setTitle] = useState(edit ? edit.title : t0);
  const [rows, setRows] = useState<Row[]>(() => (edit ? edit.items.map((i) => mkRow(i.text, i.id)) : [mkRow()]));
  const [shared, setShared] = useState(true);
  const [busy, setBusy] = useState(false);
  const save = useRef<HTMLButtonElement | null>(null);
  const titleEl = useRef<HTMLInputElement>(null);
  useLayoutEffect(() => titleEl.current?.focus({ preventScroll: true }), []);
  const filled = rows.filter((r) => r.v.trim());
  const canSave = filled.length > 0;
  const dirty = edit ? title !== edit.title || rows.length !== edit.items.length || rows.some((r, i) => r.v !== edit.items[i]?.text) : !!title.trim() || filled.length > 0;
  const max = edit ? MAX_TODO_ITEMS_TOTAL : MAX_TODO_ITEMS;

  const submit = async () => {
    if (!canSave || busy) return;
    setBusy(true);
    try {
      if (edit) {
        const { setTodo } = await import('../sync');
        const r = await setTodo(chatId, edit.msg, { title, items: filled.map((x) => ({ ...(x.id ? { id: x.id } : {}), text: x.v })) });
        if (!r.ok) throw new Error(r.error);
      } else {
        const { extras, restore } = takeReply(chatId);
        try {
          await engine.sendTodo(chatId, { title: title.trim(), items: filled.map((x) => ({ id: newItemId(), text: x.v.trim() })), shared }, extras);
        } catch (e) {
          restore();
          throw e;
        }
      }
      close();
    } catch {
      toast(cs('failed'));
      setBusy(false);
    }
  };

  return (
    <Sheet icon={<IconChecklist />} title={edit ? cs('edit') : cs('todo')} saveLabel={edit ? cs('editSave') : cs('todoSave')} canSave={canSave} busy={busy} dirty={dirty} onSave={() => void submit()} onClose={close} saveRef={save}>
      <input
        ref={titleEl}
        class="cd-title-in"
        type="text"
        value={title}
        maxLength={MAX_TODO_TITLE}
        enterkeyhint="next"
        autocomplete="off"
        aria-label={cs('todoTitle')}
        placeholder={cs('todoTitle')}
        onInput={(e) => setTitle((e.currentTarget as HTMLInputElement).value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && !e.isComposing && !e.ctrlKey && !e.metaKey) {
            e.preventDefault();
            document.querySelector<HTMLInputElement>('.cd-sheet .cd-row .cd-in')?.focus();
          }
        }}
      />
      <RowList rows={rows} setRows={setRows} max={max} maxLen={MAX_TODO_TEXT} label={(i) => cs('todoItemN', { n: i + 1 })} onDone={() => save.current?.focus()} />
      <button
        type="button"
        class="cd-add"
        disabled={rows.length >= max}
        onClick={() => {
          const n = mkRow();
          setRows([...rows, n]);
          setTimeout(() => document.querySelector<HTMLInputElement>('.cd-sheet .cd-row:last-child .cd-in')?.focus(), 0);
        }}
      >
        + {cs('todoAdd')}
      </button>
      {!edit && <Switch on={shared} onChange={setShared} label={cs('todoShared')} />}
    </Sheet>
  );
}

/** Opens the editor in the composer's place. */
export async function openTodoEditor(chatId: string, title: string, edit?: TodoEdit): Promise<void> {
  const { composerTakeover } = await import('../../../ui/extensions');
  composerTakeover.value = { chatId, render: (close) => <TodoEditor chatId={chatId} title={title} edit={edit} close={close} /> };
}
