import { useState } from 'preact/hooks';
import { chats, engine, folderState } from '../../app/state';
import { toast } from '../../app/toast';
import { EngineError, MAX_FOLDERS, MAX_FOLDER_NAME, type ChatFolder } from '../../engine';
import { lang } from '../../i18n';
import { IconChevron } from '../../ui/Icons';
import { Screen } from '../../ui/Screen';
import '../settings/settings.css';
import { fs } from './foldersStrings';
import { mainChats } from './archive';

const fail = (e: unknown): void => toast(e instanceof EngineError && e.code === 'BAD_ARGUMENT' ? fs('nameBad') : fs('errFailed'));

function Picker({ folder, done }: { folder: ChatFolder; done: () => void }) {
  const list = mainChats.value;
  const [sel, setSel] = useState(() => new Set(folder.chatIds));
  const toggle = (id: string) => {
    const n = new Set(sel);
    if (!n.delete(id)) n.add(id);
    setSel(n);
  };
  const save = () => {
    // keep chats the picker cannot show (archived ones that were chosen earlier)
    const shown = new Set(list.map((c) => c.chatId));
    const keep = folder.chatIds.filter((id) => !shown.has(id));
    engine.setChatFolderChats(folder.id, [...keep, ...list.filter((c) => sel.has(c.chatId)).map((c) => c.chatId)]).then(done, () => toast(fs('errFailed')));
  };
  return (
    <section class="folder-picker">
      <h4 class="section">
        {fs('pickTitle')}: <bdi>{folder.name}</bdi>
      </h4>
      {list.length === 0 ? (
        <p class="muted" role="status">
          {fs('pickEmpty')}
        </p>
      ) : (
        <ul class="pick-list">
          {list.map((c) => (
            <li key={c.chatId}>
              <label class="pick-row">
                <input type="checkbox" checked={sel.has(c.chatId)} onChange={() => toggle(c.chatId)} />
                <bdi>{c.title ?? ''}</bdi>
              </label>
            </li>
          ))}
        </ul>
      )}
      <div class="stack">
        <button type="button" class="btn primary" onClick={save}>
          {fs('save')}
        </button>
        <button type="button" class="btn secondary" onClick={done}>
          {fs('back')}
        </button>
      </div>
    </section>
  );
}

function FolderRow({ f, i, n }: { f: ChatFolder; i: number; n: number }) {
  const [name, setName] = useState(f.name);
  const [confirm, setConfirm] = useState(false);
  const [picking, setPicking] = useState(false);
  const all = folderState.value.folders.map((x) => x.id);
  const move = (d: -1 | 1) => {
    const o = [...all];
    [o[i], o[i + d]] = [o[i + d]!, o[i]!];
    engine.reorderChatFolders(o).catch(() => toast(fs('errFailed')));
  };
  if (picking) return <Picker folder={f} done={() => setPicking(false)} />;
  const dirty = name.trim() !== f.name && name.trim().length > 0;
  return (
    <li class="folder-item">
      <form
        class="row-form"
        onSubmit={(e) => {
          e.preventDefault();
          if (dirty) engine.renameChatFolder(f.id, name).catch(fail);
        }}
      >
        <input class="input" type="text" maxLength={MAX_FOLDER_NAME} aria-label={fs('rename')} value={name} onInput={(e) => setName((e.target as HTMLInputElement).value)} />
        {dirty && (
          <button type="submit" class="btn primary small">
            {fs('save')}
          </button>
        )}
      </form>
      <div class="folder-actions">
        <button type="button" class="btn secondary small" onClick={() => setPicking(true)}>
          {fs('chooseChats')} ({fs('chatsCount', { n: f.chatIds.length })})
        </button>
        <button type="button" class="icon-btn" aria-label={fs('up')} title={fs('up')} disabled={i === 0} onClick={() => move(-1)}>
          <IconChevron class="icon-up" />
        </button>
        <button type="button" class="icon-btn" aria-label={fs('down')} title={fs('down')} disabled={i === n - 1} onClick={() => move(1)}>
          <IconChevron class="icon-down" />
        </button>
        {confirm ? (
          <>
            <span class="muted">{fs('delConfirm')}</span>
            <button type="button" class="btn danger small" onClick={() => engine.deleteChatFolder(f.id).catch(() => toast(fs('errFailed')))}>
              {fs('del')}
            </button>
            <button type="button" class="btn secondary small" onClick={() => setConfirm(false)}>
              {fs('back')}
            </button>
          </>
        ) : (
          <button type="button" class="btn secondary small danger-text" onClick={() => setConfirm(true)}>
            {fs('del')}
          </button>
        )}
      </div>
    </li>
  );
}

/** `/folders` (opened from Settings only): create, rename, reorder and delete folders, choose their chats. Never on the main screen. */
export function FoldersScreen() {
  void chats.value;
  void lang.value;
  const folders = folderState.value.folders;
  const [name, setName] = useState('');
  const add = (e: Event) => {
    e.preventDefault();
    if (!name.trim()) return;
    if (folders.length >= MAX_FOLDERS) return void toast(fs('tooMany'));
    engine.createChatFolder(name).then(() => setName(''), fail);
  };
  return (
    <Screen title={fs('title')} back="/settings">
      <div class="settings">
        <p class="muted">{fs('hint')}</p>
        <form class="row-form" onSubmit={add}>
          <input class="input" type="text" maxLength={MAX_FOLDER_NAME} placeholder={fs('newName')} aria-label={fs('newName')} value={name} onInput={(e) => setName((e.target as HTMLInputElement).value)} />
          <button type="submit" class="btn primary small" disabled={!name.trim()}>
            {fs('add')}
          </button>
        </form>
        {folders.length === 0 ? (
          <p class="muted" role="status">
            {fs('none')}
          </p>
        ) : (
          <ul class="folder-list">
            {folders.map((f, i) => (
              <FolderRow key={f.id} f={f} i={i} n={folders.length} />
            ))}
          </ul>
        )}
      </div>
    </Screen>
  );
}
