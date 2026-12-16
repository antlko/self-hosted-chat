import { openOverlay } from '../../ui/overlays';
import { callsAvailable } from './host';
import { Diagnostics } from './Diagnostics';
import { IconPhone } from '../../ui/Icons';
import { Row } from '../settings/ui';
import { ctl } from './strings.lazy';

/** The Settings entry (lazy chunk): a button that opens the diagnostics panel as a full-screen layer. */
export function DiagnosticsRow() {
  if (!callsAvailable.value) return null;
  const open = (): void => {
    const close = openOverlay({ id: 'call-diagnostics', label: ctl('diagTitle'), render: (c) => <Diagnostics close={c} /> });
    void close;
  };
  return (
    <div class="sg-extra-row">
      <Row icon={IconPhone} tone="green" chevron label={ctl('diagTitle')} onClick={open} />
    </div>
  );
}
