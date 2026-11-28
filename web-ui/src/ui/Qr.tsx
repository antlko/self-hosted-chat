import { useEffect, useState } from 'preact/hooks';
import { t } from '../i18n';

/** SVG path for a QR code of `text` (qrcode-generator is loaded on demand). */
export async function qrPath(text: string): Promise<{ d: string; size: number }> {
  const mod = (await import('qrcode-generator')) as unknown as { default: (type: number, level: string) => { addData(s: string): void; make(): void; getModuleCount(): number; isDark(r: number, c: number): boolean } };
  const q = mod.default(0, 'M');
  q.addData(text);
  q.make();
  const n = q.getModuleCount();
  let d = '';
  for (let r = 0; r < n; r++) {
    let run = -1;
    for (let c = 0; c <= n; c++) {
      const dark = c < n && q.isDark(r, c);
      if (dark && run < 0) run = c;
      if (!dark && run >= 0) {
        d += `M${run + 4} ${r + 4}h${c - run}v1h-${c - run}z`;
        run = -1;
      }
    }
  }
  return { d, size: n + 8 };
}

export function Qr({ text, label }: { text: string; label?: string }) {
  const [q, setQ] = useState<{ d: string; size: number } | null>(null);
  useEffect(() => {
    let live = true;
    setQ(null);
    if (!text) return;
    qrPath(text).then((r) => live && setQ(r), () => undefined);
    return () => {
      live = false;
    };
  }, [text]);
  return (
    <div class="qr" aria-label={label ?? t('invite.qr')} role="img">
      {q && (
        <svg viewBox={`0 0 ${q.size} ${q.size}`} shape-rendering="crispEdges">
          <rect width={q.size} height={q.size} fill="#fff" />
          <path d={q.d} fill="#000" />
        </svg>
      )}
    </div>
  );
}
