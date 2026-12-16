import { lang } from '../../i18n';

const nf = (o?: Intl.NumberFormatOptions) => new Intl.NumberFormat(lang.value, o);

export const num = (n: number): string => nf().format(Math.round(n));

export function bytes(n: number): string {
  if (!Number.isFinite(n) || n < 0) return '–';
  const u = ['B', 'KB', 'MB', 'GB', 'TB'];
  let i = 0;
  let v = n;
  while (v >= 1024 && i < u.length - 1) {
    v /= 1024;
    i++;
  }
  return `${nf({ maximumFractionDigits: v >= 100 || i === 0 ? 0 : 1 }).format(v)} ${u[i]}`;
}

export const pct = (v: number, digits = 1): string => `${nf({ maximumFractionDigits: digits }).format(v)}%`;

/** 93784 -> "1d 2h 3m" (the largest two non-zero units). */
export function duration(sec: number): string {
  const s = Math.max(0, Math.floor(sec));
  const d = Math.floor(s / 86400);
  const h = Math.floor((s % 86400) / 3600);
  const m = Math.floor((s % 3600) / 60);
  const u = lang.value === 'en' ? ['d', 'h', 'm', 's'] : lang.value === 'ru' ? ['д', 'ч', 'м', 'с'] : ['д', 'г', 'х', 'с'];
  const parts: string[] = [];
  if (d) parts.push(`${d}${u[0]}`);
  if (h) parts.push(`${h}${u[1]}`);
  if (m && parts.length < 2) parts.push(`${m}${u[2]}`);
  if (!parts.length) parts.push(`${s}${u[3]}`);
  return parts.slice(0, 2).join(' ');
}

export const dateTime = (iso: string | number): string => new Date(iso).toLocaleString(lang.value, { dateStyle: 'medium', timeStyle: 'short' });
