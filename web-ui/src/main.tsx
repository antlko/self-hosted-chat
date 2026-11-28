import { render } from 'preact';
import { App } from './App';
import { initPrefs } from './app/prefs';
import { initRouter } from './app/router';
import { finishPendingWipe } from './app/erase';
import { bootstrap, boot } from './app/state';
import { initOverlays } from './ui/overlays';
import { initViewport } from './app/viewport';
import './features';
import './styles/base.css';
import './styles/layout.css';
import './styles/components.css';

async function main() {
  await finishPendingWipe().catch(() => false); // an interrupted "Erase this device" completes before anything is shown
  initViewport();
  initRouter();
  initOverlays();
  await initPrefs();
  render(<App />, document.getElementById('app')!);
  try {
    await bootstrap();
  } catch (e) {
    console.error(e);
    boot.value = 'failed';
  }
}

void main();
