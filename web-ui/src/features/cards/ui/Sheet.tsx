import './cards.css';
import type { ComponentChildren } from 'preact';
import { useEffect, useRef, useState } from 'preact/hooks';
import { IconClose } from '../../../ui/Icons';
import { cs } from './strings';

/**
 * The takeover sheet frame of the checklist and poll editors: header (icon, title, X, Save), the body, the "Discard?" confirmation when something was
 * typed, Escape closes, Ctrl/Cmd+Enter saves.
 */
export function Sheet({
  icon,
  title,
  saveLabel,
  canSave,
  busy,
  dirty,
  onSave,
  onClose,
  saveRef,
  children,
}: {
  icon: ComponentChildren;
  title: string;
  saveLabel: string;
  canSave: boolean;
  busy: boolean;
  dirty: boolean;
  onSave: () => void;
  onClose: () => void;
  saveRef?: { current: HTMLButtonElement | null };
  children: ComponentChildren;
}) {
  const [ask, setAsk] = useState(false);
  const keep = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (ask) keep.current?.focus();
  }, [ask]);
  const wantClose = () => (dirty ? setAsk(true) : onClose());
  return (
    <div
      class="cd-sheet"
      role="group"
      aria-label={title}
      onKeyDown={(e) => {
        if (e.key === 'Escape') {
          e.preventDefault();
          e.stopPropagation();
          if (ask) setAsk(false);
          else wantClose();
        } else if (e.key === 'Enter' && (e.ctrlKey || e.metaKey) && !e.isComposing) {
          e.preventDefault();
          if (canSave && !busy) onSave();
        }
      }}
    >
      <div class="cd-head">
        <span class="cd-ico" aria-hidden="true">
          {icon}
        </span>
        <h3 class="cd-title">{title}</h3>
        <button type="button" class="icon-btn cd-close" aria-label={cs('close')} onClick={wantClose}>
          <IconClose />
        </button>
        <button type="button" class="btn primary small cd-save" ref={saveRef} disabled={!canSave || busy} onClick={onSave}>
          {saveLabel}
        </button>
      </div>
      <div class="cd-body" hidden={ask}>
        {children}
      </div>
      {ask && (
        <div class="cd-ask" role="alertdialog" aria-modal="false" aria-label={cs('discardTitle')}>
          <p>{cs('discardTitle')}</p>
          <div class="cd-ask-btns">
            <button type="button" class="btn danger small" onClick={onClose}>
              {cs('discard')}
            </button>
            <button type="button" class="btn secondary small" ref={keep} onClick={() => setAsk(false)}>
              {cs('keep')}
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

export function Switch({ on, onChange, label }: { on: boolean; onChange: (v: boolean) => void; label: string }) {
  return (
    <button type="button" class="cd-switch" role="switch" aria-checked={on} onClick={() => onChange(!on)}>
      <span class="cd-sw-label">{label}</span>
      <span class={`cd-sw${on ? ' on' : ''}`} aria-hidden="true">
        <i />
      </span>
    </button>
  );
}
