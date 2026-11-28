import { useEffect, useRef, useState } from 'preact/hooks';
import type { MediaCommon } from '../../engine/body';
import { mediaCache } from '../../media/cache';
import { MediaError } from '../../media/errors';
import { fetchMediaBlob, limited } from './net';

/** True once the element has come within `margin` px of the viewport (stays true: loaded media is not unloaded by scrolling away). */
export function useVisible<T extends Element>(margin = 300): [(el: T | null) => void, boolean] {
  const [seen, setSeen] = useState(false);
  const obs = useRef<IntersectionObserver | null>(null);
  useEffect(() => () => obs.current?.disconnect(), []);
  const ref = (el: T | null) => {
    obs.current?.disconnect();
    if (!el || seen) return;
    if (typeof IntersectionObserver === 'undefined') {
      setSeen(true);
      return;
    }
    obs.current = new IntersectionObserver(
      (es) => {
        if (es.some((e) => e.isIntersecting)) {
          setSeen(true);
          obs.current?.disconnect();
        }
      },
      { rootMargin: `${margin}px` },
    );
    obs.current.observe(el);
  };
  return [ref, seen];
}

export interface Loaded {
  url?: string;
  error: boolean;
  loading: boolean;
  retry(): void;
}

const RETRY_MS = [2000, 6000, 15000];

/**
 * Decrypted object URL for an attachment, loaded lazily (`enabled` flips on when the bubble is near the viewport). Shared through the
 * bounded LRU: the URL is retained while mounted, released on unmount. A 404 (upload not visible yet) and network errors retry with backoff.
 */
export function useMediaUrl(m: MediaCommon, enabled: boolean): Loaded {
  const [url, setUrl] = useState<string | undefined>(() => mediaCache.get(m.mediaId));
  const [error, setError] = useState(false);
  const [nonce, setNonce] = useState(0);
  useEffect(() => {
    const id = m.mediaId;
    const hit = mediaCache.get(id);
    if (hit) {
      mediaCache.retain(id);
      setUrl(hit);
      return () => mediaCache.release(id);
    }
    if (!enabled) return;
    let live = true;
    let timer = 0;
    let tries = 0;
    let retained = false;
    const run = () => {
      mediaCache
        .load(id, () => limited(() => fetchMediaBlob(m)))
        .then((u) => {
          if (!live) return;
          mediaCache.retain(id);
          retained = true;
          setUrl(u);
          setError(false);
        })
        .catch((e: unknown) => {
          if (!live) return;
          const retryable = e instanceof MediaError && e.retryable;
          if (retryable && tries < RETRY_MS.length) timer = window.setTimeout(run, RETRY_MS[tries++]);
          else setError(true);
        });
    };
    setError(false);
    run();
    return () => {
      live = false;
      clearTimeout(timer);
      if (retained) mediaCache.release(id);
    };
  }, [m.mediaId, enabled, nonce]);
  return { url, error: error && !url, loading: !url && !error, retry: () => setNonce((n) => n + 1) };
}
