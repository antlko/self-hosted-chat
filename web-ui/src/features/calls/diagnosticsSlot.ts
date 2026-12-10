import { settingsItems } from '../settings/slots';
import { DiagnosticsRow } from './DiagnosticsRow';

/**
 * Registers the Settings entry from inside the lazy calls chunk (imported by runtime.tsx), so the initial bundle pays nothing for it
 * (the budget has ~100 bytes of headroom). The slot list is reactive: Settings shows the row as soon as the chunk has loaded
 * (idle prefetch after sign-in, or the first call).
 */
settingsItems.register('call-diagnostics', 12, DiagnosticsRow);
