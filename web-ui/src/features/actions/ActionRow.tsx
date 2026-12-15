import './actions.css';
import { t } from '../../i18n';
import type { Action } from './registry';

/**
 * One row of the paperclip menu and of the `/` popup (shared on purpose: same icon circle, same label, same registry).
 *  - mode "menu": a `menuitem` button, the muted `/cmd` sits at the end (desktop only, CSS),
 *  - mode "option": a listbox `option`, the `/cmd` leads and the description follows.
 */
export function ActionRow({
  action,
  mode,
  name,
  id,
  active,
  onRun,
  onHover,
  onIntent,
}: {
  action: Action;
  mode: 'menu' | 'option';
  /** The command word shown (an alias while the user types an alias). */
  name?: string;
  id?: string;
  active?: boolean;
  onRun: () => void;
  onHover?: () => void;
  onIntent?: () => void;
}) {
  const Ico = action.icon;
  const cmd = action.cmd ? `/${name ?? action.cmd}` : '';
  const ico = (
    <span class="arow-ico" data-tone={action.tone}>
      <Ico />
    </span>
  );
  if (mode === 'menu') {
    return (
      <button
        type="button"
        role="menuitem"
        class="arow"
        id={id}
        tabIndex={-1}
        title={action.hintKey ? t(action.hintKey) : undefined}
        data-aid={action.id}
        onClick={onRun}
        onPointerEnter={onIntent}
        onFocus={onIntent}
      >
        {ico}
        <span class="arow-label">{t(action.labelKey)}</span>
        {cmd && (
          <span class="arow-cmd" aria-hidden="true">
            {cmd}
          </span>
        )}
      </button>
    );
  }
  return (
    <div
      role="option"
      class="arow"
      id={id}
      aria-selected={active ? 'true' : 'false'}
      data-active={active ? '' : undefined}
      data-aid={action.id}
      onPointerDown={(e) => e.preventDefault()} // the field keeps its focus (and the on-screen keyboard)
      onClick={onRun}
      onPointerEnter={onHover}
    >
      {ico}
      <span class="arow-cmdlead">{cmd}</span>
      {action.descKey && <span class="arow-desc">{t(action.descKey)}</span>}
    </div>
  );
}
