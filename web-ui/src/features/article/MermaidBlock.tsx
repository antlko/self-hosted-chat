import type { ComponentChildren } from 'preact';
import { useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks';
import { theme, themeKind } from '../../app/prefs';
import { MAX_SRC, drawDiagram } from './mermaidRender';
import { mermaidMode } from './mermaidMode';
import { mm } from './mermaidStrings';
import './mermaid.css';

const isDark = (): boolean => {
  const k = themeKind(theme.value);
  return k === 'system' ? !!globalThis.matchMedia?.('(prefers-color-scheme: dark)').matches : k === 'dark';
};

/** A ```mermaid block. `code` is the ordinary code block of the same source (shown per the mode, and as the fallback). */
export function MermaidBlock({ s, code }: { s: string; code: ComponentChildren }) {
  const mode = mermaidMode.value;
  const dark = isDark();
  const ref = useRef<HTMLDivElement>(null);
  const [preview, setPreview] = useState(false);
  const [src, setSrc] = useState(false);
  const [st, setSt] = useState<{ k: 'load' } | { k: 'err' } | { k: 'ok'; url: string; w: number; h: number }>({ k: 'load' });
  const big = s.length > MAX_SRC;
  // the card preview in a chat bubble is light: a placeholder, the diagram is drawn in the reader
  useLayoutEffect(() => setPreview(!!ref.current?.closest('.ab-prev')), []);
  const want = mode !== 'code' && !preview && !big;
  useEffect(() => {
    if (!want) return;
    let dead = false;
    let url = '';
    setSt({ k: 'load' });
    drawDiagram(s, dark).then(
      (d) => {
        if (dead) URL.revokeObjectURL(d.url);
        else {
          url = d.url;
          setSt({ k: 'ok', ...d });
        }
      },
      () => !dead && setSt({ k: 'err' }),
    );
    return () => {
      dead = true;
      if (url) URL.revokeObjectURL(url);
    };
  }, [want, s, dark]);

  if (mode === 'code' && !preview) return <div ref={ref}>{code}</div>;
  if (preview)
    return (
      <div ref={ref} class="mm-ph">
        {mm('preview')}
      </div>
    );
  if (big || st.k === 'err')
    return (
      <div ref={ref}>
        <div class="mm-err" role="note">
          {big ? mm('big') : mm('error')}
        </div>
        {code}
      </div>
    );
  const showCode = mode === 'both' || src;
  return (
    <div ref={ref} class="mm" data-testid="mermaid">
      {st.k === 'ok' ? (
        <div class="mm-fig">
          <img src={st.url} width={st.w} height={st.h} alt={mm('alt')} draggable={false} />
        </div>
      ) : (
        <div class="mm-ph" role="status">
          {mm('loading')}
        </div>
      )}
      {mode === 'diagram' && (
        <button type="button" class="mm-toggle" aria-expanded={src} onClick={(e) => { e.stopPropagation(); setSrc(!src); }}>
          {src ? mm('hideSrc') : mm('showSrc')}
        </button>
      )}
      {showCode && code}
    </div>
  );
}
