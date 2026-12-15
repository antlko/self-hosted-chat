import type { ComponentChildren } from 'preact';
import { useEffect, useRef } from 'preact/hooks';
import { t } from '../i18n';
import { IconInfo } from './Icons';
import './dialog.css';

/**
 * The one look of every confirmation / choice dialog (ADR-014 design language, docs/UX.md "Dialogs"): used inside an `openOverlay({ kind: 'dialog' })` layer, which
 * makes it a centred card on desktop and a bottom sheet on phones. Layout: tinted icon badge, title, one-line description, optional hint chip, then the
 * choices as action rows (`DialogAction`) and a quiet Cancel. The safe action takes the focus first (Cancel, or the first row with `focus="first"`); only a
 * truly destructive row is tinted `tone="danger"`.
 */
export type DialogTone = 'danger' | 'accent' | 'neutral';

export interface DialogProps {
  title: string;
  description?: ComponentChildren;
  /** Tinted circle at the top; a trash for destructive questions, an info mark by default. */
  icon?: ComponentChildren;
  tone?: DialogTone;
  /** A small chip under the description (e.g. "3 messages selected"). */
  hint?: string;
  /** An extra quiet line with its own icon-less style (e.g. what happens to media). */
  note?: string;
  error?: string | null;
  /** The action rows. */
  children?: ComponentChildren;
  cancelLabel?: string;
  onCancel: () => void;
  busy?: boolean;
  /** Where the keyboard focus starts: the quiet Cancel (default, safe) or the first action row (non-destructive questions). */
  focus?: 'cancel' | 'first';
}

export function Dialog({ title, description, icon, tone = 'neutral', hint, note, error, children, cancelLabel, onCancel, busy, focus = 'cancel' }: DialogProps) {
  const root = useRef<HTMLDivElement>(null);
  useEffect(() => {
    // after the overlay layer took the focus itself
    const id = setTimeout(() => {
      const el = focus === 'first' ? root.current?.querySelector<HTMLElement>('.dlg-act:not([disabled])') : root.current?.querySelector<HTMLElement>('.dlg-cancel');
      el?.focus({ preventScroll: true });
    }, 0);
    return () => clearTimeout(id);
  }, []);
  return (
    <div ref={root} class="dlg" data-tone={tone}>
      <span class="dlg-grip" aria-hidden="true" />
      <span class="dlg-badge" aria-hidden="true">
        {icon ?? <IconInfo />}
      </span>
      <h3 class="dlg-title">{title}</h3>
      {description && <p class="dlg-desc">{description}</p>}
      {hint && <span class="dlg-hint">{hint}</span>}
      {note && <p class="dlg-note">{note}</p>}
      {error && (
        <p class="dlg-err" role="alert">
          {error}
        </p>
      )}
      {children && (
        <div class="dlg-acts" role="group" aria-label={title}>
          {children}
        </div>
      )}
      <button type="button" class="dlg-cancel" disabled={busy} onClick={onCancel}>
        {cancelLabel ?? t('common.cancel')}
      </button>
    </div>
  );
}

let seq = 0;
export interface DialogActionProps {
  icon?: ComponentChildren;
  label: string;
  sub?: string;
  tone?: DialogTone;
  disabled?: boolean;
  onClick: () => void;
  testId?: string;
}

/** One choice: leading icon, label, short sublabel. The accessible name is the label alone; the sublabel is the description. */
export function DialogAction({ icon, label, sub, tone = 'neutral', disabled, onClick, testId }: DialogActionProps) {
  const ids = useRef<[string, string]>(undefined);
  if (!ids.current) ids.current = [`dlg-l${++seq}`, `dlg-s${seq}`];
  return (
    <button type="button" class="dlg-act" data-tone={tone} disabled={disabled} data-testid={testId} aria-labelledby={ids.current[0]} aria-describedby={sub ? ids.current[1] : undefined} onClick={onClick}>
      {icon && (
        <span class="dlg-act-ico" aria-hidden="true">
          {icon}
        </span>
      )}
      <span class="dlg-act-txt">
        <span class="dlg-act-label" id={ids.current[0]}>
          {label}
        </span>
        {sub && (
          <span class="dlg-act-sub" id={ids.current[1]}>
            {sub}
          </span>
        )}
      </span>
    </button>
  );
}
