import type { ComponentChildren } from 'preact';
import { useEffect, useRef } from 'preact/hooks';
import { goBack } from '../app/router';
import { t } from '../i18n';
import { IconBack } from './Icons';
import { overlays } from './overlays';

/** Wide layout (the same breakpoint as styles/layout.css): screens are side panels over the chat, phones show them full screen. */
const wide = (): boolean => typeof matchMedia === 'function' && matchMedia('(min-width: 768px)').matches;

/** Full-height page that slides in over the chat (full screen on phones, a side panel on wide screens). */
export function Screen({ title, back, children, action }: { title: string; back: string; children: ComponentChildren; action?: ComponentChildren }) {
  const ref = useRef<HTMLElement>(null);
  useEffect(() => {
    ref.current?.focus({ preventScroll: true });
    const onKey = (e: KeyboardEvent) => {
      // a field that used Esc itself (closed its popup, cancelled a reply) must not also close the screen; a panel already sliding out has been left
      if (e.key !== 'Escape' || e.defaultPrevented || ref.current?.closest('.leaving')) return;
      goBack(back);
    };
    // Telegram behaviour: a click on the chat area beside a side panel closes the panel and does nothing else (the click is swallowed).
    // Added after mount, so the click that opened the panel never reaches it; dialogs (overlays) are not part of the chat area.
    const onOutside = (e: MouseEvent) => {
      if (!wide() || overlays.peek().length || e.button !== 0 || ref.current?.closest('.leaving')) return; // a panel that is already sliding out is not closed again
      const el = e.target instanceof Element ? e.target : null;
      if (!el?.closest('.main') || el.closest('[role="menu"],[role="dialog"]')) return;
      e.preventDefault();
      e.stopPropagation();
      goBack(back);
    };
    addEventListener('keydown', onKey);
    addEventListener('click', onOutside, true);
    return () => {
      removeEventListener('keydown', onKey);
      removeEventListener('click', onOutside, true);
    };
  }, []);
  return (
    <section class="screen-body" ref={ref} tabIndex={-1} aria-label={title}>
      <header class="bar">
        <button type="button" class="icon-btn" aria-label={t('common.back')} onClick={() => goBack(back)}>
          <IconBack />
        </button>
        <h2>{title}</h2>
        {action}
      </header>
      <div class="screen-scroll">{children}</div>
    </section>
  );
}
