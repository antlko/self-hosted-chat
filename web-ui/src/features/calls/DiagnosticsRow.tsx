import { openOverlay } from '../../ui/overlays';
import { callsAvailable } from './host';
import { Diagnostics } from './Diagnostics';
import { ctl } from './strings.lazy';

/** The Settings entry (lazy chunk): a button that opens the diagnostics panel as a full-screen layer. */
export function DiagnosticsRow() {
  if (!callsAvailable.value) return null;
  const open = (): void => {
    const close = openOverlay({ id: 'call-diagnostics', label: ctl('diagTitle'), render: (c) => <Diagnostics close={c} /> });
    void close;
  };
  return (
    <section>
      <button type="button" class="row" style={{ display: 'flex', inlineSize: '100%', minBlockSize: '44px', alignItems: 'center' }} onClick={open}>
        {ctl('diagTitle')}
      </button>
    </section>
  );
}
