/**
 * AST -> Preact elements (ADR-015). Preact `h()` only: every string becomes a text node, no raw-HTML API is used and no image element exists anywhere
 * (an image is a chip "Image: alt", a link only when its address is https). Links carry `rel="noopener noreferrer nofollow"` and show the full
 * address in `title`. The AST is already validated by parse.ts; this file draws it.
 */
import type { ComponentChildren } from 'preact';
import { useState } from 'preact/hooks';
import { t } from '../../../i18n';
import { cs } from '../../cards/ui/strings';
import { MermaidBlock } from '../MermaidBlock';
import { type Block, type Inline, parseMarkdown, plainOf } from './parse';

/**
 * The real host of a link whose visible text itself looks like an address on ANOTHER host (`[https://bank.example](https://evil.example)`), else null.
 * The renderer shows it next to the link; the full address is always in the link's title.
 */
export function hostMismatch(text: string, href: string): string | null {
  const t = text.trim();
  if (t.length > 300 || /\s/.test(t) || !(t.startsWith('http') || t.startsWith('www.') || /^[\p{L}\p{N}-]+(\.[\p{L}\p{N}-]+)+([/?#:].*)?$/u.test(t))) return null;
  try {
    const shown = new URL(/^https?:\/\//i.test(t) ? t : `https://${t}`).hostname.replace(/^www\./, '');
    const real = new URL(href);
    if (real.protocol === 'mailto:') return null;
    const host = real.hostname.replace(/^www\./, '');
    return shown === host ? null : real.hostname;
  } catch {
    return null;
  }
}

export function renderInline(list: readonly Inline[], root?: { current: HTMLElement | null }): ComponentChildren {
  return list.map((n, i) => {
    switch (n.t) {
      case 'text':
        return n.s;
      case 'br':
        return <br key={i} />;
      case 'code':
        return (
          <code key={i} class="md-code">
            <bdi>{n.s}</bdi>
          </code>
        );
      case 'em':
        return <em key={i}>{renderInline(n.c, root)}</em>;
      case 'strong':
        return <strong key={i}>{renderInline(n.c, root)}</strong>;
      case 'del':
        return <del key={i}>{renderInline(n.c, root)}</del>;
      case 'a':
        return n.anchor ? (
          <a
            key={i}
            href="#"
            class="md-a"
            onClick={(e) => {
              e.preventDefault();
              e.stopPropagation();
              const el = [...(root?.current?.querySelectorAll<HTMLElement>('[data-slug]') ?? [])].find((x) => x.dataset.slug === n.href);
              el?.scrollIntoView({ block: 'start' });
            }}
          >
            <bdi>{renderInline(n.c, root)}</bdi>
          </a>
        ) : (
          <>
            <a key={i} class="md-a" href={n.href} title={n.href} target="_blank" rel="noopener noreferrer nofollow" onClick={(e) => e.stopPropagation()}>
              <bdi>{renderInline(n.c, root)}</bdi>
            </a>
            {hostMismatch(plainOf(n.c), n.href) && (
              <bdi class="md-host" title={n.href}>
                {' '}
                ({hostMismatch(plainOf(n.c), n.href)})
              </bdi>
            )}
          </>
        );
      case 'img': {
        const label = `${cs('image')}: ${n.alt || '…'}`;
        return n.href ? (
          <a key={i} class="md-img-chip" href={n.href} title={n.href} target="_blank" rel="noopener noreferrer nofollow" onClick={(e) => e.stopPropagation()}>
            {label}
          </a>
        ) : (
          <span key={i} class="md-img-chip">
            {label}
          </span>
        );
      }
    }
  });
}

function CodeBlock({ lang, s }: { lang: string; s: string }) {
  const [done, setDone] = useState(false);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(s);
      setDone(true);
      setTimeout(() => setDone(false), 1500);
    } catch {
      /* clipboard refused: nothing to do */
    }
  };
  return (
    <div class="md-pre">
      <button type="button" class="md-copy" onClick={(e) => { e.stopPropagation(); void copy(); }} aria-label={t('common.copy')}>
        {done ? t('common.copied') : t('common.copy')}
      </button>
      <pre tabIndex={0} data-lang={lang || undefined}>
        <code>{s}</code>
      </pre>
    </div>
  );
}

export function renderBlocks(list: readonly Block[], root?: { current: HTMLElement | null }, lazy = false): ComponentChildren {
  return list.map((b, i) => {
    const cv = lazy ? ' md-cv' : '';
    switch (b.t) {
      case 'h': {
        const H = (`h${b.level}`) as 'h2' | 'h3' | 'h4';
        return (
          <H key={i} class={`md-h${cv}`} data-slug={b.slug}>
            {renderInline(b.c, root)}
          </H>
        );
      }
      case 'p':
        return (
          <p key={i} class={`md-p${cv}`}>
            {renderInline(b.c, root)}
          </p>
        );
      case 'code':
        return b.lang === 'mermaid' ? <MermaidBlock key={i} s={b.s} code={<CodeBlock lang={b.lang} s={b.s} />} /> : <CodeBlock key={i} lang={b.lang} s={b.s} />;
      case 'quote':
        return (
          <blockquote key={i} class={`md-q${cv}`}>
            {renderBlocks(b.c, root)}
          </blockquote>
        );
      case 'hr':
        return <hr key={i} class="md-hr" />;
      case 'list': {
        const L = b.ordered ? 'ol' : 'ul';
        return (
          <L key={i} class={`md-l${cv}`} {...(b.ordered && b.start !== 1 ? { start: b.start } : {})}>
            {b.items.map((it, k) => (
              <li key={k} class={it.task === undefined ? undefined : 'md-task'}>
                {it.task !== undefined && <input type="checkbox" checked={it.task} disabled aria-label={it.task ? cs('done') : cs('open')} />}
                {renderBlocks(it.c, root)}
              </li>
            ))}
          </L>
        );
      }
      case 'table':
        return (
          <div key={i} class={`md-table-wrap${cv}`} role="region" tabIndex={0} aria-label={cs('table')}>
            <table class="md-table">
              <thead>
                <tr>
                  {b.head.map((c, k) => (
                    <th key={k} style={b.align[k] ? { textAlign: b.align[k] === 'l' ? 'start' : b.align[k] === 'r' ? 'end' : 'center' } : undefined}>
                      {renderInline(c, root)}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {b.rows.map((r, y) => (
                  <tr key={y}>
                    {r.map((c, k) => (
                      <td key={k} style={b.align[k] ? { textAlign: b.align[k] === 'l' ? 'start' : b.align[k] === 'r' ? 'end' : 'center' } : undefined}>
                        {renderInline(c, root)}
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        );
    }
  });
}

/**
 * Last parse results by key (LRU 20): reopening an article is instant. A hit counts only when the cached TEXT is the same text: the key is built from
 * sender-chosen ids, so two different messages may collide on it (a stale or hostile entry must never draw another message's body). null = a cap was hit.
 */
const cache = new Map<string, { md: string; ast: Block[] | null }>();
export function astOf(key: string, md: string): Block[] | null {
  const hit = cache.get(key);
  if (hit && hit.md === md) {
    cache.delete(key);
    cache.set(key, hit);
    return hit.ast;
  }
  const ast = parseMarkdown(md);
  cache.delete(key);
  cache.set(key, { md, ast });
  if (cache.size > 20) cache.delete(cache.keys().next().value as string);
  return ast;
}
export const clearAstCache = (): void => cache.clear();

/** The whole document, or its raw text when the parser refused it. */
export function Markdown({ md, ast, root, lazy }: { md: string; ast: Block[] | null; root?: { current: HTMLElement | null }; lazy?: boolean }) {
  return ast ? <>{renderBlocks(ast, root, lazy)}</> : <pre class="md-raw">{md}</pre>;
}
