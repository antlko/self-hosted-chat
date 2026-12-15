import './commands.css';
import { t } from '../../i18n';
import { ActionRow } from '../actions/ActionRow';
import type { Command } from '../actions/registry';
import type { CmdMatch } from './parse';
import { LIST_ID, optionId } from './useCommands';

/** The `/` suggestion list above the composer pill (ADR-015). Focus stays in the field; the field carries the combobox semantics. */
export function CommandPopup({
  matches,
  index,
  footer,
  onRun,
  onHover,
}: {
  matches: CmdMatch<Command>[];
  index: number;
  footer: boolean;
  onRun: (i: number) => void;
  onHover: (i: number) => void;
}) {
  return (
    <div class="cmdpop rm-fade" data-phase="open">
      <div id={LIST_ID} role="listbox" aria-label={t('cmd.list')}>
        {matches.map((m, i) => (
          <ActionRow
            key={m.action.id}
            action={m.action}
            mode="option"
            name={m.name}
            id={optionId(i)}
            active={i === index}
            onRun={() => onRun(i)}
            onHover={() => onHover(i)}
          />
        ))}
      </div>
      {footer && <div class="cmdpop-foot">{t('cmd.footer')}</div>}
      <div class="sr-only" role="status" aria-live="polite">
        {t('cmd.live', { n: matches.length })}
      </div>
    </div>
  );
}
