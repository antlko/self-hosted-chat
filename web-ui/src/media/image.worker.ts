/// <reference lib="webworker" />
import { processPhoto } from './image';
import { offscreenBackend } from './imageBackends';

interface Req {
  id: number;
  file: Blob;
}
const backend = offscreenBackend();
self.onmessage = async (e: MessageEvent<Req>) => {
  const { id, file } = e.data;
  try {
    const r = await processPhoto(file, backend);
    (self as unknown as Worker).postMessage({ id, ok: r });
  } catch (err) {
    (self as unknown as Worker).postMessage({ id, err: (err as { code?: string }).code ?? 'undecodable' });
  }
};
