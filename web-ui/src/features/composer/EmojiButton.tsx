import type { RefObject } from 'preact';
import { useEffect, useRef, useState } from 'preact/hooks';
import { lang } from '../../i18n';
import { Lazy } from '../../ui/Lazy';

const LABEL = { en: 'Emoji', ru: 'Эмодзи', uk: 'Емодзі' } as const;
const IconSmile = () => (
  <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false" class="icon">
    <circle cx="12" cy="12" r="9" />
    <path d="M8.5 14.2c.9 1.3 2.1 2 3.5 2s2.6-.7 3.5-2" />
    <path d="M9 9.6v.01M15 9.6v.01" />
  </svg>
);

/**
 * Smiley button + popover. The picker (component, dataset, keyword tables) is a lazy chunk fetched on the first open. Pointer presses on the
 * button never take focus from the message field (the phone keyboard stays up); a keyboard activation moves focus into the picker.
 */
export function EmojiButton({ field, onInsert }: { field: RefObject<HTMLTextAreaElement | null>; onInsert: (emoji: string) => void }) {
  const [open, setOpen] = useState(false);
  const [viaKeys, setViaKeys] = useState(false);
  const btn = useRef<HTMLButtonElement>(null);
  const label = LABEL[lang.value] ?? LABEL.en;
  // Escape while the focus is still in the message field (the usual case: opened by tap) closes the picker first, before the field's own Escape (cancel reply)
  useEffect(() => {
    if (!open) return;
    const esc = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || (e.target as HTMLElement).closest?.('.emoji-pop')) return; // inside the picker it handles Escape itself
      e.preventDefault();
      e.stopPropagation();
      setOpen(false);
    };
    addEventListener('keydown', esc, true);
    return () => removeEventListener('keydown', esc, true);
  }, [open]);
  return (
    <>
      <button
        ref={btn}
        type="button"
        class="icon-btn emoji-toggle"
        aria-label={label}
        aria-haspopup="dialog"
        aria-expanded={open}
        onMouseDown={(e) => e.preventDefault()}
        onPointerDown={(e) => e.preventDefault()}
        onClick={(e) => {
          setViaKeys(e.detail === 0); // Enter / Space on the focused button
          setOpen((o) => !o);
        }}
      >
        <IconSmile />
      </button>
      {open && (
        <Lazy
          load={() => import('./emoji/Picker')}
          pick={(m) => m.EmojiPicker}
          toggle={btn.current}
          autoFocus={viaKeys}
          onPick={onInsert}
          onClose={(refocus: boolean) => {
            setOpen(false);
            if (refocus) field.current?.focus({ preventScroll: true });
          }}
        />
      )}
    </>
  );
}
