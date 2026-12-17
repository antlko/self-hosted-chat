import type { ComponentChildren } from 'preact';
import { useEffect, useRef, useState } from 'preact/hooks';
import { t } from '../i18n';

export const PIN_DIGITS = 6;
const KEYS = ['1', '2', '3', '4', '5', '6', '7', '8', '9', '', '0', '<'] as const;

export interface PinPadProps {
  /** Called once with exactly 6 digits. Return `false` for "wrong": the dots clear with a short shake. Any other result just clears the dots. */
  onComplete: (pin: string) => void | boolean | Promise<void | boolean>;
  disabled?: boolean;
  /** Focus the pad on mount so physical digit keys work at once (default true). */
  autoFocus?: boolean;
  /** Put in the empty key left of the 0 (the lock screen's fingerprint / passkey key). */
  extra?: ComponentChildren;
}

/**
 * Phone-style PIN entry: 3x4 keys, 6 dots, physical digits / Backspace / Enter (window-level, unless another control has the focus). The grid is `dir="ltr"` (keypads are not mirrored).
 * No vibration, no storage of the digits beyond this component's state.
 */
export function PinPad({ onComplete, disabled, autoFocus = true, extra }: PinPadProps) {
  const [digits, setDigits] = useState('');
  const [busy, setBusy] = useState(false);
  const [shake, setShake] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const cur = useRef('');
  const locked = useRef(false);
  const alive = useRef(true);
  const off = !!disabled || busy;

  const keyRef = useRef<(e: KeyboardEvent) => void>(() => undefined);
  useEffect(() => {
    alive.current = true;
    if (autoFocus) root.current?.focus({ preventScroll: true });
    const h = (e: KeyboardEvent) => keyRef.current(e);
    addEventListener('keydown', h);
    // "keys work now": the listener is attached AFTER the first paint, so an automated test (or a very fast typist) must be able to wait for it
    root.current?.setAttribute('data-ready', '1');
    return () => {
      alive.current = false;
      removeEventListener('keydown', h);
    };
  }, []);
  useEffect(() => {
    if (!shake) return;
    const id = setTimeout(() => setShake(false), 450);
    return () => clearTimeout(id);
  }, [shake]);

  const set = (v: string) => {
    cur.current = v;
    setDigits(v);
  };
  const submit = async (pin: string) => {
    locked.current = true;
    setBusy(true);
    let wrong: boolean;
    try {
      wrong = (await onComplete(pin)) === false;
    } catch {
      wrong = true;
    }
    if (!alive.current) return;
    locked.current = false;
    set('');
    setBusy(false);
    if (wrong) setShake(true);
  };
  const press = (d: string) => {
    if (off || locked.current || cur.current.length >= PIN_DIGITS) return;
    const next = cur.current + d;
    set(next);
    if (next.length === PIN_DIGITS) void submit(next);
  };
  const back = () => {
    if (off || locked.current) return;
    set(cur.current.slice(0, -1));
  };
  const onKey = (e: KeyboardEvent) => {
    if (e.ctrlKey || e.metaKey || e.altKey || e.defaultPrevented) return;
    // listens on the window so typing works even when the browser moved the focus to <body> (after "Lock now", a closed dialog);
    // but never steals keys from a text field or another control elsewhere on the page
    const tg = e.target as Node | null;
    if (tg && tg !== document.body && tg !== document.documentElement && tg !== (document as unknown as Node) && !root.current?.contains(tg)) return;
    if (/^[0-9]$/.test(e.key)) {
      e.preventDefault();
      press(e.key);
    } else if (e.key === 'Backspace') {
      e.preventDefault();
      back();
    } else if (e.key === 'Enter' && !(e.target instanceof HTMLButtonElement)) {
      e.preventDefault();
      if (!off && !locked.current && cur.current.length === PIN_DIGITS) void submit(cur.current);
    }
  };
  keyRef.current = onKey;

  return (
    <div class="pinpad" ref={root} tabIndex={-1}>
      <div class={`pin-dots${shake ? ' shake' : ''}`} aria-live="polite">
        {[...Array(PIN_DIGITS).keys()].map((i) => (
          <span key={i} class={`pin-dot${i < digits.length ? ' on' : ''}`} aria-hidden="true" />
        ))}
        <span class="sr-only">{t('pin.count', { n: digits.length })}</span>
      </div>
      <div class="pin-grid" dir="ltr">
        {KEYS.map((k, i) =>
          k === '' ? (
            extra ? <span key={i}>{extra}</span> : <span key={i} aria-hidden="true" />
          ) : k === '<' ? (
            <button key={i} type="button" class="pin-key pin-back" aria-label={t('pin.delete')} disabled={off || digits.length === 0} onClick={back}>
              <svg width="26" height="26" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false">
                <path d="M21 5H9l-6 7 6 7h12a1 1 0 001-1V6a1 1 0 00-1-1zM17 9l-4 6m0-6l4 6" />
              </svg>
            </button>
          ) : (
            <button key={i} type="button" class="pin-key" aria-label={k} disabled={off} onClick={() => press(k)}>
              {k}
            </button>
          ),
        )}
      </div>
    </div>
  );
}
