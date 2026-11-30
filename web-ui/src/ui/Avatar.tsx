import { useState } from 'preact/hooks';

const COLORS = ['#e17076', '#eda86c', '#a695e7', '#7bc862', '#6ec9cb', '#65aadd', '#ee7aae'];

export function hash(s: string): number {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}
export const avatarColor = (id: string): string => COLORS[hash(id) % COLORS.length]!;

export function initials(name: string | null | undefined): string {
  const parts = (name ?? '').trim().split(/\s+/).filter(Boolean);
  if (!parts.length) return '?';
  const first = [...parts[0]!][0] ?? '?';
  const second = parts.length > 1 ? ([...parts[parts.length - 1]!][0] ?? '') : '';
  return (first + second).toUpperCase();
}

/**
 * Round avatar: initials on a colour by default; `src` (a `data:image/jpeg;base64,...` URL built by app/profile.avatarSrc from an engine-validated
 * string) shows the photo instead. The image is decorative (alt=""), not draggable, and falls back to the initials if it cannot be decoded.
 */
export function Avatar({ id, name, size = 48, src }: { id: string; name: string | null | undefined; size?: number; src?: string }) {
  const [bad, setBad] = useState<string | undefined>(undefined);
  const photo = src && bad !== src ? src : undefined;
  return (
    <span class={photo ? 'avatar has-photo' : 'avatar'} aria-hidden="true" style={{ '--c': avatarColor(id), '--s': `${size}px` }}>
      {photo ? <img class="avatar-img" src={photo} alt="" draggable={false} decoding="async" onError={() => setBad(photo)} /> : initials(name)}
    </span>
  );
}
