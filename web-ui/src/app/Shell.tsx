import { useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks';
import { ChatList } from '../features/chats/ChatList';
import { Resizer, applyWidth } from '../features/chats/Resizer';
import { loadWidth } from '../features/chats/sidebarWidth';
import { ChatView } from '../features/messages/ChatView';
import { t } from '../i18n';
import { RowMenuHost } from '../features/chats/rowMenu';
import { AppBanners } from '../ui/AppBanners';
import { Lazy } from '../ui/Lazy';
import { OverlayHost } from '../ui/overlays';
import { Toasts } from '../ui/Toasts';
import { chatPath, navigate, parse, path, type Route } from './router';
import { InviteConfirm } from './InviteConfirm';
import { chats, engine, entry, clearEntry, urlInvite } from './state';
import { useLeaveDeletedChat } from './goneChat';
import { toast } from './toast';

type ScreenRoute = Exclude<Route, { name: 'home' } | { name: 'chat' }>;
const isScreen = (r: Route): r is ScreenRoute => r.name !== 'home' && r.name !== 'chat';

function renderScreen(r: ScreenRoute) {
  switch (r.name) {
    case 'new':
      return <Lazy load={() => import('../features/chats/NewChat')} pick={(m) => m.NewChat} />;
    case 'settings':
      return <Lazy load={() => import('../features/settings/Settings')} pick={(m) => m.Settings} />;
    case 'archive':
      return <Lazy load={() => import('../features/chats/ArchiveScreen')} pick={(m) => m.ArchiveScreen} />;
    case 'info':
      return <Lazy load={() => import('../features/chats/GroupInfo')} pick={(m) => m.GroupInfo} chatId={r.chatId} />;
    case 'invite':
      return <Lazy load={() => import('../features/chats/InviteScreen')} pick={(m) => m.InviteScreen} chatId={r.chatId} />;
    case 'background':
      return <Lazy load={() => import('../features/wallpaper/Picker')} pick={(m) => m.WallpaperPicker} chatId={r.chatId} />;
    case 'safety':
      return <Lazy load={() => import('../features/messages/SafetyScreen')} pick={(m) => m.SafetyScreen} chatId={r.chatId} userId={r.userId} />;
  }
}

/** Keeps the previous screen mounted while it slides out. */
function ScreenHost({ route }: { route: Route }) {
  const wanted = isScreen(route) ? route : null;
  const [shown, setShown] = useState<ScreenRoute | null>(wanted);
  const [leaving, setLeaving] = useState(false);
  useEffect(() => {
    if (wanted) {
      setShown(wanted);
      setLeaving(false);
      return;
    }
    if (!shown) return;
    setLeaving(true);
    const id = setTimeout(() => {
      setShown(null);
      setLeaving(false);
    }, 230);
    return () => clearTimeout(id);
  }, [wanted ? JSON.stringify(wanted) : null]);
  if (!shown) return null;
  const key = shown.name + ('chatId' in shown ? shown.chatId : '') + ('userId' in shown ? shown.userId : '');
  return (
    <div key={key} class={`screen${leaving ? ' leaving' : ''}`} aria-hidden={leaving}>
      {renderScreen(shown)}
    </div>
  );
}

export function Shell() {
  const route = parse(path.value);
  const app = useRef<HTMLDivElement>(null);
  const chatId = 'chatId' in route ? route.chatId : null;
  const [last, setLast] = useState<string | null>(chatId);
  useEffect(() => {
    if (chatId) setLast(chatId);
  }, [chatId]);
  const shownChat = chatId ?? last;
  const known = shownChat && chats.value.some((c) => c.chatId === shownChat);

  useLayoutEffect(() => {
    if (app.current) applyWidth(app.current, loadWidth());
  }, []);

  // an invite entry handed over by New chat (pasted / scanned = an explicit act): join, then open the chat.
  // A link this page was opened with is confirmed by the user first (InviteConfirm).
  const e = entry.value;
  const needsConfirm = e.kind === 'invite' && urlInvite.value === e.value;
  useEffect(() => {
    if (e.kind !== 'invite' || needsConfirm) return;
    let live = true;
    engine.joinWithInvite(e.value).then(
      (id) => live && (clearEntry(chatPath(id))),
      () => {
        toast(t('on.err.invite'));
        clearEntry();
      },
    );
    return () => {
      live = false;
    };
  }, [e.kind, e.value, needsConfirm]);
  useEffect(() => {
    if (e.kind === 'setup' || e.kind === 'invalid') clearEntry();
  }, [e.kind]);

  useLeaveDeletedChat(chatId);

  // unknown chat in the URL (e.g. stale link): go home
  useEffect(() => {
    if (chatId && chats.value.length && !chats.value.some((c) => c.chatId === chatId)) {
      const id = setTimeout(() => {
        if (!chats.value.some((c) => c.chatId === chatId)) navigate('/', { replace: true });
      }, 1500);
      return () => clearTimeout(id);
    }
  }, [chatId, chats.value]);

  return (
    <>
      <AppBanners />
      <div class="app" ref={app} data-view={chatId ? 'chat' : 'list'}>
        <aside class="sidebar">
          <ChatList />
        </aside>
        <Resizer target={app} />
        <main class="main" aria-hidden={!chatId ? undefined : undefined}>
          {known && shownChat ? <ChatView chatId={shownChat} active={!!chatId} /> : <div class="placeholder">{t('chats.pick')}</div>}
        </main>
        <ScreenHost route={route} />
        <OverlayHost />
        <InviteConfirm />
        <RowMenuHost />
        <Toasts />
      </div>
    </>
  );
}
