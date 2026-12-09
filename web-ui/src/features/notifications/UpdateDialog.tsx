import { drawerOpen } from '../../app/drawer';
import { lang } from '../../i18n';
import { isBusy } from '../../pwa/busy';
import { applyUpdate, updateReady, updateStale } from '../../pwa/register';
import { openOverlay } from '../../ui/overlays';

const S = {
  en: ['Update available', 'A new version is ready. Reload now?', 'Update and reload', 'Later'],
  ru: ['Доступно обновление', 'Новая версия готова. Перезагрузить сейчас?', 'Обновить и перезагрузить', 'Позже'],
  uk: ['Доступне оновлення', 'Нова версія готова. Перезавантажити зараз?', 'Оновити й перезавантажити', 'Пізніше'],
} as const;

/** After "Later" the card does not come back sooner than this (the bar stays). */
export const REMIND_MS = 30 * 60_000;
const POLL_MS = 3_000;
/** The card waits for this long without input: the dialog layer takes the focus, keystrokes in flight must not land in it. */
export const QUIET_MS = 3_000;
let lastInput = 0;
const onInput = (): void => void (lastInput = Date.now());
const typing = (): boolean => {
  const a = document.activeElement as HTMLInputElement | null;
  return !!a && (a.isContentEditable || a.tagName === 'TEXTAREA' || a.tagName === 'INPUT') && !!(a.value ?? a.textContent)?.length;
};
let timer: ReturnType<typeof setInterval> | undefined;
let quietUntil = 0;

/**
 * While a new version waits and the page is visible and at a calm moment (no call, recording, upload, open layer or first-run flow:
 * `isBusy`; not while the side menu is open: it has its own "Check for updates" item), asks with the card; "Later" silences it for REMIND_MS. Idempotent.
 */
export function promptLoop(): void {
  if (timer !== undefined) return;
  for (const ev of ['keydown', 'pointerdown', 'touchstart'] as const) document.addEventListener(ev, onInput, { passive: true, capture: true });
  const poll = (): void => {
    if (!(updateReady.peek() || updateStale.peek()) || document.visibilityState !== 'visible' || isBusy() || drawerOpen.peek() || typing() || Date.now() - lastInput < QUIET_MS || Date.now() < quietUntil) return;
    quietUntil = Infinity; // the card is open
    openUpdateDialog(() => (quietUntil = Date.now() + REMIND_MS));
  };
  poll();
  timer = setInterval(poll, POLL_MS);
}

/** Tests: forget the loop and the "Later" memory. */
export function resetPrompts(): void {
  clearInterval(timer);
  timer = undefined;
  lastInput = 0;
  for (const ev of ['keydown', 'pointerdown', 'touchstart'] as const) document.removeEventListener(ev, onInput, { capture: true });
  quietUntil = 0;
}

/** The "Update and reload / Later" card. `onLater` runs when it is closed in any way except the primary button. */
export function openUpdateDialog(onLater: () => void): void {
  const [title, text, go, later] = S[lang.peek()] ?? S.en;
  let applied = false;
  openOverlay({
    id: 'update',
    kind: 'dialog',
    label: title,
    onClose: () => applied || onLater(),
    render: (close) => (
      <div class="erase-dialog">
        <div class="card">
          <h3>{title}</h3>
          <p>{text}</p>
          <div class="stack">
            <button
              type="button"
              class="btn primary"
              onClick={() => {
                applied = true;
                void applyUpdate().then((r) => {
                  if (r === 'started') return; // reloading
                  applied = false;
                  close();
                });
              }}
            >
              {go}
            </button>
            <button type="button" class="btn secondary" onClick={close}>
              {later}
            </button>
          </div>
        </div>
      </div>
    ),
  });
}
