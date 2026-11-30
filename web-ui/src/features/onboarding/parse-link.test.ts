import { describe, expect, it } from 'vitest';
import { parseLinkInput } from './Onboarding';

const CODE = 'A'.repeat(64);

describe('parseLinkInput', () => {
  it('accepts invite and setup links and bare codes', () => {
    expect(parseLinkInput(`https://x.example/j#${CODE}`)).toEqual({ kind: 'invite', value: CODE });
    expect(parseLinkInput(`https://x.example/setup#tok`)).toEqual({ kind: 'setup', value: 'tok' });
    expect(parseLinkInput(CODE)).toEqual({ kind: 'invite', value: CODE });
  });

  it('a garbled percent-encoding (damaged QR / link) is "not an invite link", it does not throw', () => {
    expect(() => parseLinkInput('https://x.example/j#%E0%A4')).not.toThrow();
    expect(parseLinkInput('https://x.example/j#%')).toBeNull();
    expect(parseLinkInput('https://x.example/setup#%E0%A4')).toBeNull();
  });
});
