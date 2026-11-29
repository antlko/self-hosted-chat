import { OtherTab, Unlock } from './features/onboarding/Unlock';
import { LangPicker, needsLangChoice } from './features/onboarding/LangPicker';
import { Onboarding } from './features/onboarding/Onboarding';
import { AskNotifications } from './features/notifications/AskNotifications';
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
          {needsLangChoice() ? <LangPicker /> : <Onboarding />}
          <Toasts />
        </>
      );
    case 'locked':
      return <Unlock />;
    case 'ready':
      return (
        <AskNotifications>
          <Shell />
        </AskNotifications>
      );
    case 'failed':
      return <main class="onboard"><div class="card"><button type="button" class="btn primary" onClick={() => location.reload()}>↻</button></div></main>;
    default:
      return <div class="splash" />;
  }
}
