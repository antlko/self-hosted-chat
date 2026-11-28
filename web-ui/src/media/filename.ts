/** Sanitises a file name from an untrusted sender (and from our own picker) for display and for `a[download]`. */
const RESERVED = /^(con|prn|aux|nul|com[0-9]|lpt[0-9])(\..*)?$/i;
// path separators, control chars, bidi overrides/isolates, zero-width, BOM, line/paragraph separators
// eslint-disable-next-line no-control-regex
const BAD = new RegExp('[\\\\/\\u0000-\\u001f\\u007f-\\u009f\\u200b-\\u200f\\u2028-\\u202e\\u2060-\\u206f\\ufeff:*?"<>|]', 'g');

export function sanitizeFileName(raw: string, max = 120): string {
  let s = (raw ?? '').normalize('NFC').replace(BAD, '_').replace(/\s+/g, ' ').trim();
  s = s.replace(/^\.+/, '').replace(/[. ]+$/, '');
  if (!s || /^_+$/.test(s)) return 'file';
  if (RESERVED.test(s)) s = `_${s}`;
  if ([...s].length > max) {
    const dot = s.lastIndexOf('.');
    const ext = dot > 0 && s.length - dot <= 12 ? s.slice(dot) : '';
    s = [...s.slice(0, ext ? dot : s.length)].slice(0, max - [...ext].length).join('') + ext;
  }
  return s;
}

export type FileKind = 'image' | 'video' | 'audio' | 'pdf' | 'archive' | 'doc' | 'sheet' | 'text' | 'other';

export function fileKind(mime: string, name: string): FileKind {
  const m = mime.toLowerCase();
  const ext = name.toLowerCase().split('.').pop() ?? '';
  if (m.startsWith('image/')) return 'image';
  if (m.startsWith('video/')) return 'video';
  if (m.startsWith('audio/')) return 'audio';
  if (m === 'application/pdf' || ext === 'pdf') return 'pdf';
  if (/zip|rar|7z|tar|gzip/.test(m) || ['zip', 'rar', '7z', 'tar', 'gz', 'tgz'].includes(ext)) return 'archive';
  if (/word|document|rtf|opendocument\.text/.test(m) || ['doc', 'docx', 'odt', 'rtf', 'pages'].includes(ext)) return 'doc';
  if (/sheet|excel|csv|opendocument\.spreadsheet/.test(m) || ['xls', 'xlsx', 'ods', 'csv', 'numbers'].includes(ext)) return 'sheet';
  if (m.startsWith('text/') || ['txt', 'md', 'log', 'json', 'xml'].includes(ext)) return 'text';
  return 'other';
}

/** "1.2 MB" with 1 decimal at most; locale-aware digits. */
export function formatBytes(n: number, locale?: string): string {
  const units = ['B', 'KB', 'MB', 'GB'];
  let v = n;
  let i = 0;
  while (v >= 1000 && i < units.length - 1) {
    v /= 1000;
    i++;
  }
  const fmt = new Intl.NumberFormat(locale, { maximumFractionDigits: v >= 100 || i === 0 ? 0 : 1 });
  return `${fmt.format(v)} ${units[i]}`;
}

export function formatDuration(sec: number): string {
  const s = Math.max(0, Math.floor(sec));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}
