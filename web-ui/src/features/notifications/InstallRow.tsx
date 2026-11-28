import { installPrompt, promptInstall } from '../../pwa/install';
import { nt } from './strings';

/** Shown only when the browser offered installation (beforeinstallprompt). */
export function InstallRow() {
  if (!installPrompt.value) return null;
  return (
    <section>
      <button type="button" class="btn secondary" onClick={() => void promptInstall()}>
        {nt('install')}
      </button>
    </section>
  );
}
