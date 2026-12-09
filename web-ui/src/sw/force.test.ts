import { describe, expect, it } from 'vitest';
import { FORCE_UPDATE_MSG, isForceUpdate, shouldAnnounce } from './force';

describe('force update helpers', () => {
  it('the worker announces only with the flag on and a different previous build', () => {
    expect(shouldAnnounce(true, 'old', 'new')).toBe(true);
    expect(shouldAnnounce(undefined, 'old', 'new')).toBe(false); // flag off: marker absent
    expect(shouldAnnounce(false, 'old', 'new')).toBe(false);
    expect(shouldAnnounce('true', 'old', 'new')).toBe(false); // exactly the boolean the server writes
    expect(shouldAnnounce(true, null, 'new')).toBe(false); // first install
    expect(shouldAnnounce(true, undefined, 'new')).toBe(false);
    expect(shouldAnnounce(true, 'new', 'new')).toBe(false); // same build again (the flag was toggled)
  });
  it('a page reacts only to a message naming another build', () => {
    expect(isForceUpdate({ type: FORCE_UPDATE_MSG, build: 'b2' }, 'b1')).toBe(true);
    expect(isForceUpdate({ type: FORCE_UPDATE_MSG, build: 'b1' }, 'b1')).toBe(false);
    for (const x of [null, undefined, 'force-update', {}, { type: 'call-push' }, { type: FORCE_UPDATE_MSG }, { type: FORCE_UPDATE_MSG, build: '' }, { type: FORCE_UPDATE_MSG, build: 5 }]) expect(isForceUpdate(x, 'b1')).toBe(false);
  });
});
