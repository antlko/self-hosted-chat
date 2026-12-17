import { render } from 'preact';
import { App } from './App';
import { initPrefs } from './app/prefs';
import { initLowFx } from './app/lowfx';
import { initRouter } from './app/router';
import { finishPendingWipe } from './app/erase';
import { bootstrap, boot, bootError } from './app/state';
import { initOverlays } from './ui/overlays';
import { initViewport } from './app/viewport';
import './features';
import './styles/base.css';
import './styles/layout.css';
import './styles/components.css';

async function main() {
  initLowFx();
  const prefs = initPrefs(); // theme applies at once; the ru/uk dictionary downloads while the steps below run
  await finishPendingWipe().catch(() => false); // an interrupted "Erase this device" completes before anything is shown
  initViewport();
  initRouter();
  initOverlays();
  // boot is 'loading' here: App shows the text-free splash, so the shell can paint before the dictionary arrives; bootstrap() (the first
  // screen with words) waits for it, so there is no flash of the wrong language
  render(<App />, document.getElementById('app')!);
  await prefs;
  try {
    await bootstrap();
  } catch (e) {
    console.error(e);
    bootError.value = e instanceof Error ? `${e.name}: ${e.message}`.slice(0, 200) : String(e).slice(0, 200);
    boot.value = 'failed';
  }
}

void main();
