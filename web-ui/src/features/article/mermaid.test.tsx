import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/preact';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { setDict } from '../../i18n';
import en from '../../i18n/en.json';
import { mermaidChunks } from '../../sw/buildPlugin';
import { MermaidModeRow } from './MermaidModeRow';
import { chooseMermaidMode, mermaidMode } from './mermaidMode';
import { clearDiagramCache } from './mermaidRender';
import { Markdown } from './md/render';
import { parseMarkdown } from './md/parse';

const lib = vi.hoisted(() => ({ render: vi.fn(), initialize: vi.fn() }));
vi.mock('mermaid', () => ({ default: lib }));

const MD = 'before\n\n```mermaid\ngraph TD; A-->B\n```\n\nafter';
const draw = (md = MD) => render(<Markdown md={md} ast={parseMarkdown(md)} />);
const SVG = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 120 60"><rect width="120" height="60"/></svg>';

beforeEach(() => {
  setDict(en, 'en');
  localStorage.clear();
  clearDiagramCache();
  chooseMermaidMode('diagram');
  lib.render.mockReset().mockResolvedValue({ svg: SVG });
  lib.initialize.mockReset();
  let n = 0;
  URL.createObjectURL = vi.fn(() => `blob:t/${++n}`);
  URL.revokeObjectURL = vi.fn();
});
afterEach(cleanup);

describe('mermaid blocks', () => {
  it('diagram mode draws an <img> from a blob, with strict security level, and a show-source toggle', async () => {
    const { container } = draw();
    const img = await waitFor(() => {
      const i = container.querySelector('img');
      expect(i).toBeTruthy();
      return i!;
    });
    expect(img.getAttribute('src')).toMatch(/^blob:/);
    expect(img.getAttribute('alt')).toBe('Diagram');
    expect(lib.initialize.mock.calls.at(-1)![0]).toMatchObject({ securityLevel: 'strict', startOnLoad: false });
    expect(container.querySelector('pre')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Show source' }));
    expect(container.querySelector('pre code')?.textContent).toBe('graph TD; A-->B');
    fireEvent.click(screen.getByRole('button', { name: 'Hide source' }));
    expect(container.querySelector('pre')).toBeNull();
  });
  it('code mode never loads the library', () => {
    chooseMermaidMode('code');
    const { container } = draw();
    expect(container.querySelector('pre code')?.textContent).toBe('graph TD; A-->B');
    expect(container.querySelector('img')).toBeNull();
    expect(lib.render).not.toHaveBeenCalled();
  });
  it('both mode shows the diagram and the source, without a toggle', async () => {
    chooseMermaidMode('both');
    const { container } = draw();
    await waitFor(() => expect(container.querySelector('img')).toBeTruthy());
    expect(container.querySelector('pre code')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Show source' })).toBeNull();
  });
  it('a render error falls back to the code block with a short label', async () => {
    lib.render.mockRejectedValue(new Error('Parse error'));
    const { container } = draw();
    await waitFor(() => expect(screen.getByText('The diagram could not be drawn')).toBeTruthy());
    expect(container.querySelector('pre code')?.textContent).toBe('graph TD; A-->B');
    expect(container.querySelector('img')).toBeNull();
  });
  it('a source over 4 KB is not drawn', () => {
    const md = '```mermaid\ngraph TD\n' + 'A-->B\n'.repeat(900) + '```';
    const { container } = draw(md);
    expect(screen.getByText('The diagram is too large to draw')).toBeTruthy();
    expect(container.querySelector('pre')).toBeTruthy();
    expect(lib.render).not.toHaveBeenCalled();
  });
  it('the object URL is revoked on unmount', async () => {
    const { container, unmount } = draw();
    await waitFor(() => expect(container.querySelector('img')).toBeTruthy());
    unmount();
    await waitFor(() => expect(URL.revokeObjectURL).toHaveBeenCalledWith(expect.stringMatching(/^blob:/)));
  });
  it('the chat-bubble preview shows a placeholder and does not draw', () => {
    const { container } = render(
      <div class="ab-prev">
        <Markdown md={MD} ast={parseMarkdown(MD)} />
      </div>,
    );
    expect(container.querySelector('.mm-ph')?.textContent).toBe('Diagram');
    expect(container.querySelector('img')).toBeNull();
    expect(lib.render).not.toHaveBeenCalled();
  });
  it('other languages stay ordinary code blocks', () => {
    const { container } = draw('```js\n1\n```');
    expect(container.querySelector('pre')).toBeTruthy();
    expect(container.querySelector('.mm')).toBeNull();
  });
});

describe('mode setting', () => {
  it('defaults to diagram, persists, ignores junk', () => {
    expect(mermaidMode.value).toBe('diagram');
    chooseMermaidMode('both');
    expect(localStorage.getItem('md-mermaid')).toBe('both');
  });
  it('the settings row switches the mode', () => {
    render(<MermaidModeRow />);
    fireEvent.click(screen.getByRole('radio', { name: 'Code' }));
    expect(mermaidMode.value).toBe('code');
    expect(screen.getByRole('radio', { name: 'Code' }).getAttribute('aria-checked')).toBe('true');
  });
});

describe('precache of the mermaid chunks', () => {
  const c = (fileName: string, imports: string[], dynamicImports: string[] = [], moduleIds: string[] = []) => ({ type: 'chunk' as const, fileName, imports, dynamicImports, moduleIds });
  it('excludes chunks only mermaid reaches, keeps shared ones', () => {
    const chunks = {
      'assets/index.js': c('assets/index.js', [], ['assets/Reader.js']),
      'assets/Reader.js': c('assets/Reader.js', ['assets/shared.js'], ['assets/dist-1.js']),
      'assets/shared.js': c('assets/shared.js', []),
      'assets/dist-1.js': c('assets/dist-1.js', ['assets/index.js', 'assets/shared.js'], ['assets/layout-2.js'], ['/x/node_modules/mermaid/dist/a.mjs']),
      'assets/layout-2.js': c('assets/layout-2.js', ['assets/dist-1.js']),
    };
    const h = mermaidChunks('<script src="/assets/index.js">', chunks);
    expect([...h].sort()).toEqual(['assets/dist-1.js', 'assets/layout-2.js']);
  });
});
