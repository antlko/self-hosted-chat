/** BM25-ish scoring + recency boost (constants documented in docs/SEARCH.md). */
import { bucketLen, infoTf } from './codec';

export const K1 = 1.2;
export const B = 0.75;
/** Final = bm25 * (1 + RECENCY_WEIGHT * exp(-age / RECENCY_TAU_MS)). A message from now scores up to 1.8x one that is a few months old. */
export const RECENCY_WEIGHT = 0.8;
export const RECENCY_TAU_MS = 45 * 24 * 3600 * 1000;
export const EXACT_WEIGHT = 1;
export const PREFIX_WEIGHT = 0.85;
export const TYPO_WEIGHT = 0.6;

export function idf(n: number, df: number): number {
  return Math.log(1 + (n - df + 0.5) / (df + 0.5));
}

export function bm25(info: number, idfv: number, avgdl: number): number {
  const tf = infoTf(info);
  const dl = bucketLen(info & 15);
  return (idfv * (tf * (K1 + 1))) / (tf + K1 * (1 - B + (B * dl) / Math.max(1, avgdl)));
}

export const recency = (now: number, ts: number): number => Math.exp(-Math.max(0, now - ts) / RECENCY_TAU_MS);
