import { useState } from 'preact/hooks';
import { engine } from '../../app/state';
import { Screen } from '../../ui/Screen';
import { Segmented } from '../settings/ui';
import '../settings/settings.css';
import { Overview } from './Overview';
import { Registration } from './Registration';
import { ad } from './strings';
import { Users } from './Users';
import './admin.css';

type Tab = 'overview' | 'users' | 'registration';

/** Server administration, opened from Settings at /settings/admin (admin role only; the server enforces it on every endpoint too). */
export function AdminScreen() {
  const [tab, setTab] = useState<Tab>('overview');
  if (engine.me.role !== 'admin') return null;
  return (
    <Screen title={ad('title')} back="/settings">
      <div class="settings admin-screen">
        <div class="ad-tabs">
          <Segmented<Tab>
            value={tab}
            label={ad('tabs')}
            options={[{ id: 'overview', text: ad('overview') }, { id: 'users', text: ad('users') }, { id: 'registration', text: ad('registration') }]}
            onPick={setTab}
          />
        </div>
        {tab === 'overview' && <Overview />}
        {tab === 'users' && <Users />}
        {tab === 'registration' && <Registration />}
      </div>
    </Screen>
  );
}
