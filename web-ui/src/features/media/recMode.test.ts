import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const setup = async (opts: { stored?: string; devices?: { kind: string }[] | 'throw'; webm?: boolean; noRecorder?: boolean } = {}) => {
  vi.resetModules();
  localStorage.clear();
  if (opts.stored) localStorage.setItem('chat.rec.mode', opts.stored);
  const md = {
    getUserMedia: vi.fn(),
    enumerateDevices: vi.fn(async () => {
      if (opts.devices === 'throw') throw new Error('x');
      return opts.devices ?? [{ kind: 'videoinput' }];
    }),
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
  };
  Object.defineProperty(navigator, 'mediaDevices', { value: md, configurable: true });
  if (opts.noRecorder) Reflect.deleteProperty(globalThis, 'MediaRecorder');
  else (globalThis as unknown as { MediaRecorder: unknown }).MediaRecorder = class { static isTypeSupported = (t: string) => (opts.webm === false ? t.startsWith('audio/') : t.startsWith('video/webm') || t.startsWith('audio/')); };
  const m = await import('./recMode');
  return { m, md };
};
afterEach(() => vi.restoreAllMocks());
beforeEach(() => localStorage.clear());

describe('recording mode (mic <-> camera)', () => {
  it('starts as mic, a tap switches and the choice is remembered; it survives a reload', async () => {
    let { m } = await setup();
    expect(m.recMode.value).toBe('mic');
    expect(m.toggleMode()).toBe('cam');
    expect(localStorage.getItem('chat.rec.mode')).toBe('cam');
    expect(m.toggleMode()).toBe('mic');
    expect(localStorage.getItem('chat.rec.mode')).toBe('mic');
    m.toggleMode();
    ({ m } = await setup({ stored: 'cam' }));
    expect(m.recMode.value).toBe('cam');
    expect(m.effectiveMode()).toBe('cam');
  });
  it('opens no device: switching and looking for cameras never call getUserMedia', async () => {
    const { m, md } = await setup();
    const stop = m.watchCameras();
    m.toggleMode();
    await Promise.resolve();
    expect(md.getUserMedia).not.toHaveBeenCalled();
    stop();
  });
  it('no video container, no MediaRecorder or a device list without a camera: mic only, and a remembered "cam" falls back', async () => {
    let { m } = await setup({ stored: 'cam', webm: false });
    expect(m.cameraAvailable()).toBe(false);
    expect(m.effectiveMode()).toBe('mic');
    expect(m.toggleMode()).toBe('mic');
    ({ m } = await setup({ noRecorder: true }));
    expect(m.videoRecordable()).toBe(false);
    const second = await setup({ stored: 'cam', devices: [{ kind: 'audioinput' }] });
    m = second.m;
    const md = second.md;
    m.watchCameras();
    await vi.waitFor(() => expect(m.cameraPresent.value).toBe(false));
    expect(md.getUserMedia).not.toHaveBeenCalled();
    expect(m.effectiveMode()).toBe('mic');
  });
  it('an empty or failing device list means "unknown", not "no camera"', async () => {
    let { m } = await setup({ devices: [] });
    m.watchCameras();
    await Promise.resolve();
    expect(m.cameraPresent.value).toBe(true);
    ({ m } = await setup({ devices: 'throw' }));
    m.watchCameras();
    await Promise.resolve();
    expect(m.cameraPresent.value).toBe(true);
  });
  it('the hint is given once', async () => {
    const { m } = await setup();
    expect(m.takeHint()).toBe(true);
    expect(m.takeHint()).toBe(false);
  });
});
