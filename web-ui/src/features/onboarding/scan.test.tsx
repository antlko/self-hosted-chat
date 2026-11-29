import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/preact';
import qrcode from 'qrcode-generator';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { lang, setDict } from '../../i18n';
import en from '../../i18n/en.json';

const decodeMock = vi.hoisted(() => ({ fn: vi.fn<(d: Uint8ClampedArray, w: number, h: number) => string | null>() }));
vi.mock('./scanCore', async (orig) => {
  const real = await orig<typeof import('./scanCore')>();
  return { ...real, loadDecoder: async () => (d: Uint8ClampedArray, w: number, h: number) => decodeMock.fn(d, w, h) };
});

import { cameraFailure, scaled } from './scanCore';
const realLoadDecoder = async () => (await vi.importActual<typeof import('./scanCore')>('./scanCore')).loadDecoder();
import { Scan } from './Scan';
import { sc } from './scanStrings';

const INVITE = 'A'.repeat(64);
const LINK = `https://chat.example.com/j#${INVITE}`;

/** Black-on-white RGBA frame of a QR code with a quiet zone, `cell` pixels per module. */
function frameOf(text: string, cell = 6): { data: Uint8ClampedArray; w: number; h: number } {
  const q = qrcode(0, 'M');
  q.addData(text);
  q.make();
  const n = q.getModuleCount() + 8;
  const w = n * cell;
  const data = new Uint8ClampedArray(w * w * 4).fill(255);
  for (let r = 0; r < n - 8; r++)
    for (let c = 0; c < n - 8; c++) {
      if (!q.isDark(r, c)) continue;
      for (let y = 0; y < cell; y++)
        for (let x = 0; x < cell; x++) {
          const i = (((r + 4) * cell + y) * w + (c + 4) * cell + x) * 4;
          data[i] = data[i + 1] = data[i + 2] = 0;
        }
    }
  return { data, w, h: w };
}

describe('QR decoding (real jsQR, no mocks)', () => {
  it('reads an invite link rendered as a QR code', async () => {
    const decode = await realLoadDecoder();
    const f = frameOf(LINK);
    expect(decode(f.data, f.w, f.h)).toBe(LINK);
  });
  it('returns null for a frame without a QR code', async () => {
    const decode = await realLoadDecoder();
    expect(decode(new Uint8ClampedArray(64 * 64 * 4).fill(255), 64, 64)).toBeNull();
  });
  it('shrinks big frames and never enlarges small ones', () => {
    expect(scaled(1920, 1080)).toEqual({ w: 480, h: 270 });
    expect(scaled(320, 240)).toEqual({ w: 320, h: 240 });
    expect(scaled(1, 1)).toEqual({ w: 1, h: 1 });
  });
  it('maps camera errors to a message', () => {
    expect(cameraFailure({ name: 'NotAllowedError' })).toBe('denied');
    expect(cameraFailure({ name: 'SecurityError' })).toBe('denied');
    expect(cameraFailure({ name: 'NotFoundError' })).toBe('nocam');
    expect(cameraFailure(new Error('x'))).toBe('error');
    expect(cameraFailure(null)).toBe('error');
  });
});

describe('<Scan>', () => {
  const stopped: string[] = [];
  const track = (id: string) => ({ stop: () => stopped.push(id) });
  let getUserMedia: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    setDict(en, 'en');
    lang.value = 'en';
    stopped.length = 0;
    decodeMock.fn.mockReset();
    decodeMock.fn.mockReturnValue(null);
    getUserMedia = vi.fn(async () => ({ getTracks: () => [track('v')] }));
    Object.defineProperty(navigator, 'mediaDevices', { configurable: true, value: { getUserMedia } });
    HTMLMediaElement.prototype.play = vi.fn(async () => undefined);
    Object.defineProperty(HTMLVideoElement.prototype, 'readyState', { configurable: true, get: () => 4 });
    Object.defineProperty(HTMLVideoElement.prototype, 'videoWidth', { configurable: true, get: () => 640 });
    Object.defineProperty(HTMLVideoElement.prototype, 'videoHeight', { configurable: true, get: () => 480 });
    HTMLCanvasElement.prototype.getContext = vi.fn(() => ({ drawImage: vi.fn(), getImageData: (_x: number, _y: number, w: number, h: number) => ({ data: new Uint8ClampedArray(w * h * 4), width: w, height: h }) })) as never;
  });
  afterEach(() => {
    cleanup();
    // @ts-expect-error test cleanup of the stubbed property
    delete navigator.mediaDevices;
  });

  it('asks for the back camera, no audio, and accepts a scanned invite link; the camera is stopped', async () => {
    decodeMock.fn.mockReturnValueOnce(null).mockReturnValue(LINK);
    const onEntry = vi.fn();
    render(<Scan onEntry={onEntry} onClose={vi.fn()} />);
    await waitFor(() => expect(onEntry).toHaveBeenCalledWith({ kind: 'invite', value: INVITE }));
    expect(getUserMedia).toHaveBeenCalledWith(expect.objectContaining({ audio: false, video: expect.objectContaining({ facingMode: { ideal: 'environment' } }) }));
    expect(stopped).toEqual(['v']);
    expect(onEntry).toHaveBeenCalledTimes(1);
  });

  it('accepts a setup link too', async () => {
    decodeMock.fn.mockReturnValue('https://chat.example.com/setup#TOKEN123');
    const onEntry = vi.fn();
    render(<Scan onEntry={onEntry} onClose={vi.fn()} />);
    await waitFor(() => expect(onEntry).toHaveBeenCalledWith({ kind: 'setup', value: 'TOKEN123' }));
  });

  it('ignores a QR code that is not an invite, tells so, and keeps scanning', async () => {
    decodeMock.fn.mockReturnValueOnce('https://example.com/pay?id=1').mockReturnValue(null);
    const onEntry = vi.fn();
    render(<Scan onEntry={onEntry} onClose={vi.fn()} />);
    await waitFor(() => expect(screen.getByRole('status').textContent).toBe(sc('notlink')));
    expect(onEntry).not.toHaveBeenCalled();
    expect(stopped).toEqual([]);
  });

  it('shows how to fix a blocked camera, without starting any decoding', async () => {
    getUserMedia.mockRejectedValueOnce(Object.assign(new Error('no'), { name: 'NotAllowedError' }));
    render(<Scan onEntry={vi.fn()} onClose={vi.fn()} />);
    await waitFor(() => expect(screen.getByRole('status').textContent).toBe(sc('denied')));
    expect(decodeMock.fn).not.toHaveBeenCalled();
  });

  it('says so when there is no camera API (insecure page or old browser)', async () => {
    // @ts-expect-error simulate a missing API
    delete navigator.mediaDevices;
    render(<Scan onEntry={vi.fn()} onClose={vi.fn()} />);
    await waitFor(() => expect(screen.getByRole('status').textContent).toBe(sc('unavailable')));
  });

  it('Close and Escape stop the camera and report', async () => {
    const onClose = vi.fn();
    const { unmount } = render(<Scan onEntry={vi.fn()} onClose={onClose} />);
    await waitFor(() => expect(screen.getByRole('status').textContent).toBe(sc('hint')));
    fireEvent.click(screen.getByRole('button', { name: sc('close') }));
    expect(onClose).toHaveBeenCalledTimes(1);
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(onClose).toHaveBeenCalledTimes(2);
    unmount();
    await waitFor(() => expect(stopped).toEqual(['v']));
  });

  it('a stream that arrives after the view was closed is stopped at once', async () => {
    let resolve!: (s: unknown) => void;
    getUserMedia.mockReturnValueOnce(new Promise((r) => (resolve = r)));
    const { unmount } = render(<Scan onEntry={vi.fn()} onClose={vi.fn()} />);
    unmount();
    resolve({ getTracks: () => [track('late')] });
    await waitFor(() => expect(stopped).toEqual(['late']));
  });

  it('is a labelled modal dialog and focuses the Close button', async () => {
    render(<Scan onEntry={vi.fn()} onClose={vi.fn()} />);
    const d = screen.getByRole('dialog');
    expect(d.getAttribute('aria-modal')).toBe('true');
    expect(d.getAttribute('aria-label')).toBe(sc('title'));
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('button', { name: sc('close') })));
  });
});
