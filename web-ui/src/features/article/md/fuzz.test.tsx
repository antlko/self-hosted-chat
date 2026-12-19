import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { render } from '@testing-library/preact';
import { describe, expect, it } from 'vitest';
import { type Block, type Inline, parseMarkdown } from './parse';
import { Markdown } from './render';

/** Deterministic PRNG so a failure is reproducible. */
function rng(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return s / 4294967296;
  };
}
const TOKENS = ['*', '**', '_', '__', '~~', '`', '```', '[', ']', '(', ')', '![', '](', '<', '>', '<script>', '</b>', '<img src=x onerror=alert(1)>', '&amp;', '&#x3c;', '\\', '\n', '\n\n', '> ', '- ', '1. ', '# ', '| a |', '|---|', ' ', '    ', 'javascript:alert(1)', 'https://x.io', 'data:text/html,x', '#anchor', 'text', '‮', '\u0000'];
const gen = (r: () => number, n: number): string => {
  let s = '';
  for (let i = 0; i < n; i++) s += TOKENS[Math.floor(r() * TOKENS.length)]!;
  return s;
};
const kinds = new Set<string>();
const visitInline = (list: readonly Inline[]): void => {
  for (const n of list) {
    kinds.add(n.t);
    if (n.t === 'a') expect(/^(https?:|mailto:)/.test(n.href) || n.anchor).toBe(true);
    if (n.t === 'img' && n.href) expect(n.href.startsWith('https://')).toBe(true);
    if ('c' in n) visitInline(n.c);
  }
};
const visit = (bs: readonly Block[]): void => {
  for (const b of bs) {
    if (b.t === 'h' || b.t === 'p') visitInline(b.c);
    else if (b.t === 'quote') visit(b.c);
    else if (b.t === 'list') b.items.forEach((i) => visit(i.c));
    else if (b.t === 'table') [b.head, ...b.rows.flat()].forEach((c) => visitInline(c as Inline[]));
  }
};

describe('fuzz: random token soup', () => {
  it('never throws, every link is safe, rendering has no img / script / on* / javascript: hrefs', () => {
    const r = rng(42);
    for (let k = 0; k < 400; k++) {
      const md = gen(r, 1 + Math.floor(r() * 60));
      const ast = parseMarkdown(md);
      if (ast) visit(ast);
      const { container, unmount } = render(<Markdown md={md} ast={ast} />);
      expect(container.querySelector('img,script,iframe,object,embed,style,svg,form,input:not([type=checkbox])')).toBeNull();
      for (const el of container.querySelectorAll('*')) {
        for (const a of el.getAttributeNames()) {
          if (a.startsWith('on')) throw new Error(`event attribute ${a} for ${JSON.stringify(md)}`);
        }
      }
      for (const a of container.querySelectorAll('a[href]')) {
        const h = a.getAttribute('href')!;
        expect(h === '#' || /^(https?:|mailto:)/i.test(h)).toBe(true);
        if (h !== '#') expect(a.getAttribute('rel')).toBe('noopener noreferrer nofollow');
      }
      unmount();
    }
    expect(kinds.size).toBeGreaterThan(4);
  });
});

describe('XSS payloads', () => {
  const payloads = [
    '<script>alert(1)</script>',
    '<img src=x onerror=alert(1)>',
    '<svg/onload=alert(1)>',
    '[x](javascript:alert(1))',
    '[x](JAVASCRIPT:alert(1))',
    '[x]( javascript:alert(1))',
    '[x](&#106;avascript:alert(1))',
    '[x](java&#x09;script:alert(1))',
    '![x](javascript:alert(1))',
    '![x](x"onerror="alert(1))',
    '<a href="javascript:alert(1)">x</a>',
    '<iframe src="https://evil"></iframe>',
    '<style>*{display:none}</style>',
    '[x](data:text/html;base64,PHNjcmlwdD5hbGVydCgxKTwvc2NyaXB0Pg==)',
    '<https://x.io"onmouseover="alert(1)>',
    '[x](https://x.io "t" onclick="alert(1)")',
    '`<img src=x onerror=alert(1)>`',
    '```\n<script>alert(1)</script>\n```',
    '| <img src=x onerror=alert(1)> |\n|---|\n| x |',
    '> <script>alert(1)</script>',
    '[a](#"><img src=x onerror=alert(1)>)',
  ];
  for (const p of payloads) {
    it(`is inert: ${p.slice(0, 40)}`, () => {
      const ast = parseMarkdown(p);
      const { container } = render(<Markdown md={p} ast={ast} />);
      expect(container.querySelector('img,script,iframe,style,svg,object,embed')).toBeNull();
      for (const a of container.querySelectorAll('a[href]')) expect(a.getAttribute('href')!).toMatch(/^(#|https?:|mailto:)/i);
      for (const el of container.querySelectorAll('*')) for (const n of el.getAttributeNames()) expect(n.startsWith('on')).toBe(false);
    });
  }
});

describe('bombs and speed', () => {
  const t = (md: string): number => {
    const s = performance.now();
    parseMarkdown(md);
    return performance.now() - s;
  };
  it('depth and node bombs end quickly (aborted or parsed)', () => {
    for (const md of ['> '.repeat(5000), '- '.repeat(5000), '*'.repeat(50_000), '['.repeat(25_000), '[a]('.repeat(10_000), '`'.repeat(40_000), '`a'.repeat(20_000), '*a '.repeat(16_000), '<a'.repeat(25_000), '<'.repeat(50_000), '![a](' + 'x'.repeat(40_000), '|a|\n|-|\n'.repeat(5000), '  - a\n'.repeat(8000), '_a'.repeat(25_000), '~~a'.repeat(16_000), '\\'.repeat(50_000), '&'.repeat(50_000), 'https://'.repeat(6000)]) {
      expect(t(md)).toBeLessThan(4000) // a quadratic scan of 50 KB would take minutes; the bound only has to survive a loaded CI machine;
    }
  });
  it('50 KB of ordinary Markdown parses in under 50 ms', () => {
    const para = '# Title\n\nLorem *ipsum* **dolor** `sit` [amet](https://x.io/a) consectetur, adipiscing elit.\n\n- one\n- two with `code`\n\n> quote\n\n| a | b |\n|---|---|\n| 1 | 2 |\n\n```\ncode block\n```\n\n';
    const md = para.repeat(Math.ceil(50_000 / para.length)).slice(0, 50_000);
    parseMarkdown(md); // warm up
    const best = Math.min(t(md), t(md), t(md));
    expect(best).toBeLessThan(50);
  });
  it('long runs of one character stay linear (spaces before a newline, tabs, backticks, brackets, ...)', () => {
    const N = 50_000;
    const docs = ['a' + ' '.repeat(N) + 'b\nc', 'a' + '\t'.repeat(N) + '\nb', 'a ' + '`'.repeat(N) + ' b\n`c', '['.repeat(N / 2) + ']'.repeat(N / 2), '[a](' + ' '.repeat(N) + ')', '```' + ' '.repeat(N) + '\nx\n```', '# ' + ' '.repeat(N) + 'x ' + '#'.repeat(1000), '- ' + ' '.repeat(N) + 'x', '|' + ' '.repeat(N) + '|\n|-|\n|x|', '*' + ' '.repeat(N) + '*', '\n'.repeat(N), ' \n'.repeat(N / 2), 'a  \n'.repeat(N / 4), '[' + 'a '.repeat(N / 2) + '](x', '<' + 'a '.repeat(N / 2), '&' + 'a'.repeat(N), 'https://x.io/' + 'a'.repeat(N), '1.'.repeat(N / 2)];
    for (const d of docs) {
      expect(Math.min(t(d), t(d))).toBeLessThan(200);
    }
  });
  it('parse time grows linearly with the input', () => {
    const unit = 'a **b** [c](https://x.io) `d` *e* ~~f~~ <g> &amp; \n\n';
    const small = unit.repeat(500);
    const big = unit.repeat(2000);
    parseMarkdown(small);
    const best = (md: string): number => Math.min(...Array.from({ length: 7 }, () => t(md)));
    const a = Math.max(best(small), 0.5);
    const b = best(big);
    expect(b / a).toBeLessThan(10); // 4x input: linear = 4, quadratic = 16
  });
});

describe('tables', () => {
  it('empty cells are counted: a 20-column, 300-row table of empty cells is fine, more rows abort, and a 50 KB cell bomb aborts quickly', () => {
    const row = '|'.repeat(20) + '\n';
    const ok = '|a'.repeat(20) + '|\n' + '|-'.repeat(20) + '|\n' + row.repeat(300);
    expect(parseMarkdown(ok)).not.toBeNull();
    const over = '|a'.repeat(20) + '|\n' + '|-'.repeat(20) + '|\n' + row.repeat(301);
    expect(parseMarkdown(over)).toBeNull();
    const bomb = '|a'.repeat(20) + '|\n' + '|-'.repeat(20) + '|\n' + row.repeat(2400); // 50 KB
    const s = performance.now();
    expect(parseMarkdown(bomb)).toBeNull();
    expect(performance.now() - s).toBeLessThan(500);
  });
  it('the rendered cell count never exceeds the cap, whatever the input', () => {
    const md = '|a'.repeat(20) + '|\n' + '|-'.repeat(20) + '|\n' + ('|'.repeat(20) + '\n').repeat(300);
    const { container } = render(<Markdown md={md} ast={parseMarkdown(md)} />);
    expect(container.querySelectorAll('td').length).toBeLessThanOrEqual(6000);
  });
});

describe('source rules', () => {
  const files = (dir: string): string[] =>
    readdirSync(dir).flatMap((f) => {
      const p = join(dir, f);
      return statSync(p).isDirectory() ? files(p) : /\.(ts|tsx)$/.test(f) && !/\.test\./.test(f) ? [p] : [];
    });
  const roots = [join(__dirname, '..'), join(__dirname, '../../cards')];
  it('no raw-HTML API, image, iframe, link or ping in the article and cards feature code', () => {
    for (const f of roots.flatMap(files)) {
      const src = readFileSync(f, 'utf8');
      expect(src, f).not.toMatch(/dangerouslySetInnerHTML|innerHTML|outerHTML|insertAdjacentHTML|document\.write/);
      // the one exception: MermaidBlock shows its own generated SVG through a blob: URL (ADR-017); the author controls no address
      if (f.endsWith('MermaidBlock.tsx')) expect(src, f).not.toMatch(/src=["'{]\s*["']?(https?:|\/\/)/);
      else expect(src, f).not.toMatch(/<img[\s>]/);
      expect(src, f).not.toMatch(/createElement\(['"]img['"]\)/);
      expect(src, f).not.toMatch(/srcdoc|setHTML|DOMParser|new Image\(|<link[\s>]|<iframe|<object\s|<embed\s|\bping=|createContextualFragment/);
    }
  });
});
