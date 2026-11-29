import { describe, expect, it } from 'vitest';
import { EngineError } from '../../engine';
import { setDict } from '../../i18n';
import en from '../../i18n/en.json';
import { errorFor } from './Onboarding';

const rejected = (code: string) => new EngineError('REGISTRATION_REJECTED', 'x', { code, status: 403 });

describe('onboarding errors: each server refusal gets its own sentence', () => {
  setDict(en);
  it('maps every registration refusal to the right text (a stale setup link is not "Registration is closed")', () => {
    expect(errorFor(rejected('invalid_setup_token')).msg).toBe(en['on.err.setup']);
    expect(errorFor(rejected('invite_invalid')).msg).toBe(en['on.err.invite']);
    expect(errorFor(rejected('invite_required')).msg).toBe(en['on.err.needInvite']);
    expect(errorFor(rejected('registration_closed')).msg).toBe(en['on.err.closed']);
    expect(errorFor(rejected('users_limit'))).toEqual({ msg: en['on.err.full'], action: 'retry' });
  });
});
