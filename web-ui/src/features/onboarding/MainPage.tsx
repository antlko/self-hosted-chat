import { navigate } from '../../app/router';
import { Landing } from './Landing';

/** `/main`: the landing page for someone who already has an account (opened from the side menu, or by address). "Open chat" goes back to the app. */
export function MainPage() {
  return <Landing registered busy={false} err={null} onStart={() => navigate('/', { replace: true })} />;
}
