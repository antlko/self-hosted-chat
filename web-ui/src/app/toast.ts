import { signal } from '@preact/signals';

export interface ToastItem {
  id: number;
  text: string;
}
export const toasts = signal<ToastItem[]>([]);
let seq = 0;

export function toast(text: string, ms = 2800): void {
  const id = ++seq;
  toasts.value = [{ id, text }]; // one at a time: a newer message replaces the older one instead of stacking over the screen below
  setTimeout(() => {
    toasts.value = toasts.value.filter((x) => x.id !== id);
  }, ms);
}
