import type { ComponentChildren } from 'preact';
import { useEffect, useRef } from 'preact/hooks';
import { goBack } from '../app/router';
import { t } from '../i18n';
import { IconBack } from './Icons';

/** Full-height page that slides in over the chat (full screen on phones, a side panel on wide screens). */
export function Screen({ title, back, children, action }: { title: string; back: string; children: ComponentChildren; action?: ComponentChildren }) {
  const ref = useRef<HTMLElement>(null);
  useEffect(() => {
    ref.current?.focus({ preventScroll: true });
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') goBack(back);
    };
    addEventListener('keydown', onKey);
    return () => removeEventListener('keydown', onKey);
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
