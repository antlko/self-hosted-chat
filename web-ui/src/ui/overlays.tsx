import { signal } from '@preact/signals';
import type { ComponentChildren } from 'preact';
import { useEffect, useRef } from 'preact/hooks';
import { onLock } from '../app/lockCleanup';
import { t } from '../i18n';

/**
 * Host for layers: full-screen ones (call screen, media viewer) and `kind: 'dialog'` cards (confirmations, pickers). Each layer: role=dialog aria-modal, focus trap, Escape closes,
 * the browser/hardware back button closes the top layer (one history entry per layer), fade/scale animation that reduced motion turns off.
 */
export interface Overlay {
  id: string;
  label: string;
  render: (close: () => void) => ComponentChildren;
  onClose?: () => void;
  /** 'dialog': a floating card over a dimmed backdrop; a click on the backdrop closes it exactly like Cancel. Default: a full-screen layer. */
  kind?: 'dialog';
}

export const overlays = signal<Overlay[]>([]);
onLock(() => (overlays.value = [])); // forward picker, viewer, call screen: whatever they render is decrypted content
type HState = { depth?: number; ov?: number } | null;
const hs = (): HState => history.state as HState;

function removeTop(): void {
  const cur = overlays.peek();
  const top = cur[cur.length - 1];
  if (!top) return;
  overlays.value = cur.slice(0, -1);
  top.onClose?.();
}

/** Opens a layer on top of everything; returns its close function. */
export function openOverlay(o: Overlay): () => void {
  const level = overlays.peek().length + 1;
  history.pushState({ ...(hs() ?? {}), depth: (hs()?.depth ?? 0) + 1, ov: level }, '');
  overlays.value = [...overlays.peek(), o];
  return () => {
    if (!overlays.peek().includes(o)) return;
    if ((hs()?.ov ?? 0) >= level) history.back(); // popstate removes it
    else overlays.value = overlays.peek().filter((x) => x !== o);
  };
}

let wired = false;
export function initOverlays(): void {
  if (wired) return;
  wired = true;
  addEventListener('keydown', onWindowKey);
  addEventListener('popstate', () => {
    const have = hs()?.ov ?? 0;
    while (overlays.peek().length > have) removeTop();
  });
}

const FOCUSABLE = 'a[href],button:not([disabled]),input:not([disabled]),textarea:not([disabled]),select:not([disabled]),[tabindex]:not([tabindex="-1"])';

export function trapFocus(root: HTMLElement, e: KeyboardEvent): void {
  if (e.key !== 'Tab') return;
  const els = [...root.querySelectorAll<HTMLElement>(FOCUSABLE)];
  if (!els.length) {
    e.preventDefault();
    root.focus();
    return;
  }
  const first = els[0]!;
  const last = els[els.length - 1]!;
  const active = document.activeElement;
  if (e.shiftKey && (active === first || !root.contains(active))) {
    e.preventDefault();
    last.focus();
  } else if (!e.shiftKey && (active === last || !root.contains(active))) {
    e.preventDefault();
    first.focus();
  }
}

function closeLayer(o: Overlay): void {
  const i = overlays.peek().indexOf(o);
  if (i < 0) return;
  if (i === overlays.peek().length - 1 && (hs()?.ov ?? 0) >= i + 1) history.back();
  else overlays.value = overlays.peek().filter((x) => x !== o);
}

/** Escape closes the top layer wherever the keyboard focus is (focus can leave the dialog, e.g. when media loads). */
function onWindowKey(e: KeyboardEvent): void {
  if (e.key !== 'Escape' || e.defaultPrevented) return;
  const cur = overlays.peek();
  const top = cur[cur.length - 1];
  if (!top) return;
  e.preventDefault();
  closeLayer(top);
}

function Layer({ o, top }: { o: Overlay; top: boolean }) {
  const ref = useRef<HTMLDivElement>(null);
  const close = () => closeLayer(o);
  const downOnBackdrop = useRef(false); // a text selection that is dragged out of the card and released on the backdrop must not close it
  useEffect(() => {
    const prev = document.activeElement as HTMLElement | null;
    ref.current?.focus({ preventScroll: true });
    return () => prev?.focus?.({ preventScroll: true });
  }, []);
  return (
    <div
      ref={ref}
      class={o.kind === 'dialog' ? 'overlay dialog' : 'overlay'}
      role="dialog"
      aria-modal="true"
      aria-label={o.label}
      aria-hidden={top ? undefined : true}
      tabIndex={-1}
      onPointerDown={o.kind === 'dialog' ? (e) => (downOnBackdrop.current = e.target === e.currentTarget) : undefined}
      onClick={
        o.kind === 'dialog'
          ? (e) => {
              if (top && downOnBackdrop.current && e.target === e.currentTarget) close();
              downOnBackdrop.current = false;
            }
          : undefined
      }
      onKeyDown={(e) => {
        if (!top) return;
        if (e.key === 'Escape') {
          e.stopPropagation();
          close();
        } else if (ref.current) trapFocus(ref.current, e);
      }}
    >
      {o.kind === 'dialog' ? <div class="dlg-card">{o.render(close)}</div> : o.render(close)}
    </div>
  );
}

export function OverlayHost() {
  const list = overlays.value;
  if (!list.length) return null;
  return (
    <div class="overlay-host" data-label={t('common.close')}>
      {list.map((o, i) => (
        <Layer key={o.id} o={o} top={i === list.length - 1} />
      ))}
    </div>
  );
}
