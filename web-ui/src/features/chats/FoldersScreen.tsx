import { useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks';
import { chats, engine, folderState } from '../../app/state';
import { toast } from '../../app/toast';
import { EngineError, MAX_FOLDERS, MAX_FOLDER_NAME, folderIncludes, type ChatFolder } from '../../engine';
import { lang, t } from '../../i18n';
import { createFlip } from '../../ui/flip';
import { IconBack, IconChevron, IconPlus } from '../../ui/Icons';
import { reducedMotion } from '../../ui/motion';
import { Screen } from '../../ui/Screen';
import '../settings/settings.css';
import { Group, Pad, Row } from '../settings/ui';
import { folderSummary, fs, chatsN } from './foldersStrings';
import { mainChats } from './archive';
import { tabIds } from './folders';
import { attachPinDrag, type PinDrag } from './pinDrag';
import './folders.css';

const fail = (e: unknown): void => toast(e instanceof EngineError && e.code === 'BAD_ARGUMENT' ? fs('nameBad') : fs('errFailed'));

/** The chats of a folder that the picker lets the user tick by hand (the ones a category already includes are shown ticked and fixed). */
function Picker({ folder, direct, groups, done }: { folder: ChatFolder; direct: boolean; groups: boolean; done: () => void }) {
  const list = mainChats.value;
  const [sel, setSel] = useState(() => new Set(folder.chatIds));
  const auto = (c: { chatId: string; kind: string }) => folderIncludes({ chatIds: [], direct, groups }, c);
  const toggle = (id: string) => {
    const n = new Set(sel);
    if (!n.delete(id)) n.add(id);
    setSel(n);
  };
  const save = () => {
    // keep chats the picker cannot show (archived ones that were chosen earlier)
    const shown = new Set(list.map((c) => c.chatId));
    const keep = folder.chatIds.filter((id) => !shown.has(id));
    engine
      .setChatFolderChats(folder.id, [...keep, ...list.filter((c) => sel.has(c.chatId)).map((c) => c.chatId)])
      .then(done, () => toast(fs('errFailed')));
  };
  return (
    <section class="folder-picker fl-view">
      <Group head={<bdi>{folder.name}</bdi>} foot={direct || groups ? fs('autoHint') : undefined}>
        {list.length === 0 ? (
          <Pad>
            <p class="muted" role="status">
              {fs('pickEmpty')}
            </p>
          </Pad>
        ) : (
          <ul class="pick-list fl-pick">
            {list.map((c) => (
              <li key={c.chatId}>
                <label class={`pick-row${auto(c) ? ' auto' : ''}`}>
                  <input type="checkbox" checked={sel.has(c.chatId) || auto(c)} disabled={auto(c)} onChange={() => toggle(c.chatId)} />
                  <bdi>{c.title ?? t('chats.untitled')}</bdi>
                </label>
              </li>
            ))}
          </ul>
        )}
      </Group>
      <div class="fl-actions">
        <button type="button" class="btn secondary fl-nowrap" onClick={done}>
          {fs('cancel')}
        </button>
        <button type="button" class="btn primary fl-nowrap" onClick={save}>
          {fs('save')}
        </button>
      </div>
    </section>
  );
}

/** Moves the tab at position `i` (the built-in "All" tab counts) one place; persisted on this device. */
function moveTab(i: number, d: -1 | 1): void {
  const o = [...tabIds.value];
  [o[i], o[i + d]] = [o[i + d]!, o[i]!];
  engine.reorderChatTabs(o).catch(() => toast(fs('errFailed')));
}

/** Edit view of one folder: name, what it includes automatically, the chats picked by hand, delete. */
function Editor({ f, back }: { f: ChatFolder; back: () => void }) {
  const [name, setName] = useState(f.name);
  const [direct, setDirect] = useState(!!f.direct);
  const [groups, setGroups] = useState(!!f.groups);
  const [confirm, setConfirm] = useState(false);
  const [picking, setPicking] = useState(false);
  if (picking) return <Picker folder={f} direct={direct} groups={groups} done={() => setPicking(false)} />;
  const dirty = name.trim() !== f.name && name.trim().length > 0;
  const setFilters = (next: { direct: boolean; groups: boolean }) => {
    setDirect(next.direct);
    setGroups(next.groups);
    engine.setChatFolderFilters(f.id, next).catch(() => {
      setDirect(direct);
      setGroups(groups);
      toast(fs('errFailed'));
    });
  };
  const sw = (id: 'folder-direct' | 'folder-groups', label: string, on: boolean, onToggle: () => void) => (
    <button type="button" class="srow fl-switch" role="switch" aria-checked={on} data-testid={id} onClick={onToggle}>
      <span class="srow-main">
        <span class="srow-label">{label}</span>
      </span>
      <span class="switch" aria-hidden="true" />
    </button>
  );
  return (
    <div class="fl-view fl-edit">
      <button type="button" class="fl-back" onClick={back}>
        <IconBack />
        <span class="fl-ellipsis">{fs('back')}</span>
      </button>
      <Group head={fs('nameLabel')}>
        <Pad>
          <form
            class="row-form"
            onSubmit={(e) => {
              e.preventDefault();
              if (dirty) engine.renameChatFolder(f.id, name).catch(fail);
            }}
          >
            <input class="input" type="text" maxLength={MAX_FOLDER_NAME} aria-label={fs('rename')} value={name} onInput={(e) => setName((e.target as HTMLInputElement).value)} />
            {dirty && (
              <button type="submit" class="btn primary small fl-nowrap">
                {fs('save')}
              </button>
            )}
          </form>
        </Pad>
      </Group>
      <Group head={fs('autoTitle')} foot={fs('autoHint')}>
        {sw('folder-direct', fs('autoDirect'), direct, () => setFilters({ direct: !direct, groups }))}
        {sw('folder-groups', fs('autoGroups'), groups, () => setFilters({ direct, groups: !groups }))}
      </Group>
      <Group>
        <Row label={fs('chooseChats')} value={f.chatIds.length ? chatsN(f.chatIds.length) : undefined} chevron onClick={() => setPicking(true)} />
      </Group>
      <Group>
        {confirm ? (
          <Pad class="fl-confirm">
            <p class="muted">{fs('delConfirm')}</p>
            <div class="fl-actions">
              <button type="button" class="btn secondary fl-nowrap" onClick={() => setConfirm(false)}>
                {fs('cancel')}
              </button>
              <button type="button" class="btn danger fl-nowrap" onClick={() => engine.deleteChatFolder(f.id).then(back, () => toast(fs('errFailed')))}>
                {fs('del')}
              </button>
            </div>
          </Pad>
        ) : (
          <Row label={fs('delFolder')} danger onClick={() => setConfirm(true)} />
        )}
      </Group>
    </div>
  );
}

const Grip = () => (
  <svg class="fl-grip" viewBox="0 0 24 24" width="20" height="20" aria-hidden="true" fill="currentColor">
    <circle cx="9" cy="6" r="1.6" />
    <circle cx="15" cy="6" r="1.6" />
    <circle cx="9" cy="12" r="1.6" />
    <circle cx="15" cy="12" r="1.6" />
    <circle cx="9" cy="18" r="1.6" />
    <circle cx="15" cy="18" r="1.6" />
  </svg>
);

/** The up / down buttons of a row: visually hidden (the row is dragged), they appear while one has keyboard focus. */
function MoveButtons({ i, n }: { i: number; n: number }) {
  return (
    <span class="fl-move">
      <button type="button" class="icon-btn" aria-label={fs('up')} title={fs('up')} disabled={i === 0} onClick={() => moveTab(i, -1)}>
        <IconChevron class="icon-up" />
      </button>
      <button type="button" class="icon-btn" aria-label={fs('down')} title={fs('down')} disabled={i === n - 1} onClick={() => moveTab(i, 1)}>
        <IconChevron class="icon-down" />
      </button>
    </span>
  );
}

/** One grouped card: every tab (folders and the built-in "All") as a compact row. Drag a row to reorder; Up / Down buttons for the keyboard. */
function FolderList({ folders, open }: { folders: ChatFolder[]; open: (id: string) => void }) {
  const ul = useRef<HTMLUListElement>(null);
  const drag = useRef<PinDrag | null>(null);
  const flip = useRef(createFlip({ reduced: reducedMotion }));
  const order = tabIds.value;
  const key = order.join('|');
  useLayoutEffect(() => {
    const el = ul.current;
    if (!el) return;
    // a drag that was just dropped: the rows already sit in their new slots; do not glide again
    if (drag.current?.settle()) flip.current = createFlip({ reduced: reducedMotion });
    flip.current.play([...el.children].map((li) => ({ id: (li as HTMLElement).dataset.id!, el: li as HTMLElement })));
  }, [key]);
  useEffect(() => {
    const el = ul.current;
    if (!el) return;
    const a = attachPinDrag(el, { pinned: () => tabIds.peek(), commit: (o) => void engine.reorderChatTabs(o).catch(() => toast(fs('errFailed'))), reduced: reducedMotion });
    drag.current = a;
    return () => {
      a.destroy();
      drag.current = null;
    };
  }, []);
  const kindOf = (id: string) => chats.value.find((c) => c.chatId === id)?.kind;
  return (
    <ul class="fl-list" ref={ul}>
      {order.map((id, i, all) => {
        const f = folders.find((x) => x.id === id);
        if (!f) {
          return (
            <li key="all" class="fl-row folder-item folder-all" data-id={id} data-testid="folder-all">
              <Grip />
              <span class="fl-text">
                <span class="fl-name">{fs('tabAll')}</span>
                <span class="fl-sum">{fs('allHint')}</span>
              </span>
              <MoveButtons i={i} n={all.length} />
            </li>
          );
        }
        return (
          <li key={id} class="fl-row folder-item" data-id={id} data-name={f.name}>
            <Grip />
            <button type="button" class="fl-open" onClick={() => open(id)}>
              <span class="fl-text">
                <span class="fl-name">
                  <bdi>{f.name}</bdi>
                </span>
                <span class="fl-sum" data-testid="folder-summary">
                  {folderSummary(f, kindOf)}
                </span>
              </span>
              <IconChevron class="fl-chev" />
            </button>
            <MoveButtons i={i} n={all.length} />
          </li>
        );
      })}
    </ul>
  );
}

/** The "Create folder" row: one tap reveals the name field. */
function Create({ count }: { count: number }) {
  const [open, setOpen] = useState(false);
  const [name, setName] = useState('');
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (open) input.current?.focus({ preventScroll: true });
  }, [open]);
  const close = () => {
    setOpen(false);
    setName('');
  };
  const add = (e: Event) => {
    e.preventDefault();
    if (!name.trim()) return;
    if (count >= MAX_FOLDERS) return void toast(fs('tooMany'));
    engine.createChatFolder(name).then(close, fail);
  };
  if (!open) {
    return (
      <button
        type="button"
        class="fl-create"
        data-testid="folder-create"
        onClick={() => {
          if (count >= MAX_FOLDERS) toast(fs('tooMany'));
          else setOpen(true);
        }}
      >
        <span class="fl-plus" aria-hidden="true">
          <IconPlus />
        </span>
        <span class="fl-ellipsis">{fs('create')}</span>
      </button>
    );
  }
  return (
    <form
      class="fl-create-form"
      onSubmit={add}
      onKeyDown={(e) => {
        if (e.key === 'Escape') {
          e.preventDefault(); // the screen must not close with the field
          close();
        }
      }}
    >
      <input ref={input} class="input" type="text" maxLength={MAX_FOLDER_NAME} placeholder={fs('newName')} aria-label={fs('newName')} value={name} onInput={(e) => setName((e.target as HTMLInputElement).value)} />
      <div class="fl-actions">
        <button type="button" class="btn secondary small fl-nowrap" onClick={close}>
          {fs('cancel')}
        </button>
        <button type="submit" class="btn primary small fl-nowrap" aria-label={fs('add')} disabled={!name.trim()}>
          {fs('addShort')}
        </button>
      </div>
    </form>
  );
}

/** `/folders` (opened from Settings only): create, rename, reorder and delete folders, choose their chats. Never on the main screen. */
export function FoldersScreen() {
  void chats.value;
  void lang.value;
  const folders = folderState.value.folders;
  const [editing, setEditing] = useState<string | null>(null);
  const cur = editing ? folders.find((x) => x.id === editing) : undefined;
  return (
    <Screen title={fs('title')} back="/settings">
      <div class="settings fl-screen">
        {cur ? (
          <Editor key={cur.id} f={cur} back={() => setEditing(null)} />
        ) : (
          <>
            <p class="fl-hint">{fs('hint')}</p>
            <div class="fl-card">
              <Create count={folders.length} />
            </div>
            {folders.length === 0 ? (
              <p class="muted fl-none" role="status">
                {fs('none')}
              </p>
            ) : (
              <FolderList folders={folders} open={setEditing} />
            )}
          </>
        )}
      </div>
    </Screen>
  );
}
