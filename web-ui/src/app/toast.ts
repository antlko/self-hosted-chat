import { signal } from '@preact/signals';

export interface ToastItem {
  id: number;
  text: string;
}
export const toasts = signal<ToastItem[]>([]);
let seq = 0;

export function toast(text: string, ms = 2800): void {
  const id = ++seq;
  toasts.value = [...toasts.value.slice(-2), { id, text }];
  setTimeout(() => {
    toasts.value = toasts.value.filter((x) => x.id !== id);
  }, ms);
}
