import { OtherTab, Unlock } from './features/onboarding/Unlock';
import { Onboarding } from './features/onboarding/Onboarding';
import { Shell } from './app/Shell';
import { Toasts } from './ui/Toasts';
import { boot, tabState } from './app/state';

export function App() {
  if (tabState.value !== 'active' && boot.value === 'ready') return <OtherTab unsupported={tabState.value === 'unsupported'} />;
  switch (boot.value) {
    case 'busy':
      return <OtherTab unsupported={tabState.value === 'unsupported'} />;
    case 'onboarding':
      return (
        <>
          <Onboarding />
          <Toasts />
        </>
      );
    case 'locked':
      return <Unlock />;
    case 'ready':
      return <Shell />;
    case 'failed':
      return <main class="onboard"><div class="card"><button type="button" class="btn primary" onClick={() => location.reload()}>↻</button></div></main>;
    default:
      return <div class="splash" />;
  }
}
