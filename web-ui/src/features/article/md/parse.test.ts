import { describe, expect, it } from 'vitest';
import { type Block, type Inline, LIMITS, parseMarkdown, plainOf, safeHref } from './parse';

const parse = (md: string): Block[] => {
  const r = parseMarkdown(md);
  if (!r) throw new Error('aborted');
  return r;
};
const para = (md: string): Inline[] => (parse(md)[0] as Extract<Block, { t: 'p' }>).c;
const walk = (list: readonly Inline[], f: (n: Inline) => void): void => {
  for (const n of list) {
    f(n);
    if ('c' in n) walk(n.c, f);
  }
};
const allInline = (blocks: Block[], f: (n: Inline) => void): void => {
  for (const b of blocks) {
    if (b.t === 'h' || b.t === 'p') walk(b.c, f);
    else if (b.t === 'quote') allInline(b.c, f);
    else if (b.t === 'list') b.items.forEach((i) => allInline(i.c, f));
    else if (b.t === 'table') [b.head, ...b.rows.flat()].forEach((c) => walk(c as Inline[], f));
  }
};

describe('blocks', () => {
  const cases: [string, string, (b: Block[]) => void][] = [
    ['heading levels (h1 shown as h2, h5/h6 as h4)', '# a\n## b\n### c\n#### d\n##### e', (b) => expect(b.map((x) => (x as { level: number }).level)).toEqual([2, 2, 3, 4, 4])],
    ['paragraph', 'one\ntwo\n\nthree', (b) => expect(b.map((x) => x.t)).toEqual(['p', 'p'])],
    ['fenced code keeps text verbatim', '```js\n**not bold**\n<b>x</b>\n```', (b) => expect(b[0]).toEqual({ t: 'code', lang: 'js', s: '**not bold**\n<b>x</b>' })],
    ['unclosed fence runs to the end', '```\nabc', (b) => expect((b[0] as { s: string }).s).toBe('abc')],
    ['blockquote with nested content', '> a\n> - b', (b) => expect(b[0]!.t).toBe('quote')],
    ['hr', 'a\n\n---\n\nb', (b) => expect(b.map((x) => x.t)).toEqual(['p', 'hr', 'p'])],
    ['bullet list', '- a\n- b\n- c', (b) => expect((b[0] as { items: unknown[] }).items).toHaveLength(3)],
    ['ordered list keeps the start', '3. a\n4. b', (b) => expect((b[0] as { start: number; ordered: boolean }).start).toBe(3)],
    ['task boxes are read-only data', '- [ ] a\n- [x] b', (b) => expect((b[0] as { items: { task?: boolean }[] }).items.map((i) => i.task)).toEqual([false, true])],
    ['table with alignment', '| a | b |\n|:--|--:|\n| 1 | 2 |', (b) => expect((b[0] as { align: unknown[] }).align).toEqual(['l', 'r'])],
    ['a pipe line without a delimiter row is a paragraph', 'a | b\nc | d', (b) => expect(b[0]!.t).toBe('p')],
  ];
  for (const [name, md, check] of cases) it(name, () => check(parse(md)));

  it('lists nest at most 3 deep, deeper markers stay text', () => {
    const b = parse('- a\n  - b\n    - c\n      - d');
    const depth = (x: Block, n = 0): number => (x.t === 'list' ? Math.max(...x.items.flatMap((i) => i.c.map((y) => depth(y, n + 1))), n + 1) : n);
    expect(depth(b[0]!)).toBeLessThanOrEqual(3);
  });
  it('heading slugs are unique', () => {
    const b = parse('# Same\n\n# Same') as Extract<Block, { t: 'h' }>[];
    expect(b[0]!.slug).toBe('same');
    expect(b[1]!.slug).toBe('same-1');
  });
});

describe('inline', () => {
  it('bold, italic, strike, code', () => {
    const c = para('**b** *i* ~~s~~ `c` __b2__ _i2_');
    expect(c.filter((n) => n.t !== 'text').map((n) => n.t)).toEqual(['strong', 'em', 'del', 'code', 'strong', 'em']);
  });
  it('nesting and runs of three', () => {
    const c = para('***both***');
    expect(c[0]).toMatchObject({ t: 'em', c: [{ t: 'strong' }] });
  });
  it('snake_case and a * b * c stay text', () => {
    expect(plainOf(para('snake_case_word and a * b * c'))).toBe('snake_case_word and a * b * c');
    expect(para('snake_case_word').every((n) => n.t === 'text')).toBe(true);
  });
  it('unclosed delimiters become text', () => {
    expect(plainOf(para('**open and `tick'))).toBe('**open and `tick');
  });
  it('backslash escapes', () => {
    expect(plainOf(para('\\*not em\\*'))).toBe('*not em*');
  });
  it('code span content is literal', () => {
    expect(para('`<script>**x**</script>`')[0]).toEqual({ t: 'code', s: '<script>**x**</script>' });
  });
  it('a line break inside a paragraph is a br', () => {
    expect(para('a\nb').map((n) => n.t)).toEqual(['text', 'br', 'text']);
  });
  it('entities decode to text only', () => {
    expect(plainOf(para('a &amp; b &lt;script&gt; &#65; &nope;'))).toBe('a & b <script> A &nope;');
  });
  it('bare https URLs become links, punctuation stays outside', () => {
    const c = para('see https://example.com/a?b=1.');
    expect(c[1]).toMatchObject({ t: 'a', href: 'https://example.com/a?b=1' });
    expect(plainOf(c).endsWith('.')).toBe(true);
  });
  it('in-article anchors', () => {
    expect(para('[go](#intro)')[0]).toMatchObject({ t: 'a', href: 'intro', anchor: true });
  });
});

describe('links and images (security)', () => {
  const links = (md: string): string[] => {
    const out: string[] = [];
    allInline(parse(md), (n) => n.t === 'a' && !n.anchor && out.push(n.href));
    return out;
  };
  it('only http, https and mailto survive', () => {
    expect(links('[a](http://x.io) [b](https://x.io/p) [c](mailto:me@x.io)')).toEqual(['http://x.io/', 'https://x.io/p', 'mailto:me@x.io']);
  });
  const bad = ['javascript:alert(1)', 'JaVaScRiPt:alert(1)', ' javascript:alert(1)', 'java\tscript:alert(1)', 'data:text/html,<script>alert(1)</script>', 'vbscript:x', 'file:///etc/passwd', 'blob:https://x/1', '/relative/path', '//evil.com', 'relative.html', '?q=1', 'ftp://x.io', 'https://', '‮https://x.io', 'https://x.io/\u0000', 'tel:123'];
  for (const u of bad) {
    it(`rejects ${JSON.stringify(u)}`, () => {
      expect(safeHref(u)).toBeNull();
      expect(links(`[x](<${u}>)`)).toEqual([]);
      expect(links(`[x](${u.replace(/[\s()]/g, '')})`)).toEqual([]);
    });
  }
  it('an unsafe link keeps its text', () => {
    expect(plainOf(para('[click](javascript:alert(1))'))).toBe('click');
  });
  it('images never become elements: alt only, link only for https', () => {
    const imgs: Inline[] = [];
    allInline(parse('![cat](https://x.io/c.png) ![dog](http://x.io/d.png) ![js](javascript:alert(1)) ![rel](a.png)'), (n) => n.t === 'img' && imgs.push(n));
    expect(imgs).toEqual([
      { t: 'img', alt: 'cat', href: 'https://x.io/c.png' },
      { t: 'img', alt: 'dog' },
      { t: 'img', alt: 'js' },
      { t: 'img', alt: 'rel' },
    ]);
  });
  it('raw HTML tags are removed, the text stays', () => {
    const p = para('a <script>alert(1)</script> b <img src=x onerror=alert(1)> <a href="javascript:x">l</a> <!-- c --> <3 a < b');
    expect(plainOf(p)).toBe('a alert(1) b  l  <3 a < b');
    expect(JSON.stringify(p)).not.toContain('onerror=');
  });
  it('autolink <https://..> and refuses <javascript:..>', () => {
    expect(links('<https://x.io> <javascript:alert(1)>')).toEqual(['https://x.io/']);
  });
  it('links do not nest', () => {
    const c = para('[a [b](https://b.io) c](https://a.io)');
    let nested = false;
    walk(c, (n) => n.t === 'a' && n.c.some((k) => k.t === 'a') && (nested = true));
    expect(nested).toBe(false);
  });
});

describe('caps', () => {
  it('quote nesting past 8 aborts', () => {
    expect(parseMarkdown('> '.repeat(LIMITS.depth + 2) + 'x')).toBeNull();
    expect(parseMarkdown('> '.repeat(LIMITS.depth - 1) + 'x')).not.toBeNull();
  });
  it('inline nesting past 8 aborts', () => {
    expect(parseMarkdown('*a '.repeat(12) + 'b' + ' a*'.repeat(12))).toBeNull();
  });
  it('a node bomb aborts', () => {
    expect(parseMarkdown('*a* '.repeat(25_000))).toBeNull();
    expect(parseMarkdown('# h\n'.repeat(21_000))).toBeNull();
  });
  it('oversized input aborts', () => {
    expect(parseMarkdown('a'.repeat(LIMITS.chars + 1))).toBeNull();
  });
});
