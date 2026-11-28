import { signal } from '@preact/signals';
import type { ParsedQuery } from '../../search/query';
import type { SearchService } from '../../search/service';

/** Global search state (chat-list column). */
export const query = signal('');
export type Phase = 'idle' | 'busy' | 'done' | 'error';
export const phase = signal<Phase>('idle');
export interface GlobalOutput {
  text: string;
  query: ParsedQuery;
  rows: { chatId: string; seq: number; ts: number; score: number }[];
  total: number;
  fuzzy: boolean;
}
export const output = signal<GlobalOutput | null>(null);

/** A result the user tapped: the chat header search button of that chat consumes it and opens the in-chat view at `seq`. */
export interface Jump {
  chatId: string;
  seq: number;
  query: string;
  n: number;
}
export const jump = signal<Jump | null>(null);

let svc: SearchService | null = null;
let loading: Promise<SearchService> | null = null;
export const serviceIfLoaded = (): SearchService | null => svc;
/** Loads the search chunk (worker client, service, engine adapter) on first use. */
export function getService(): Promise<SearchService> {
  loading ??= import('./boot').then((m) => (svc = m.getEngineService()));
  return loading;
}
