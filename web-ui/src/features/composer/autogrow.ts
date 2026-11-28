let mirror: HTMLTextAreaElement | null = null;

export const supportsFieldSizing = (): boolean => typeof CSS !== 'undefined' && typeof CSS.supports === 'function' && CSS.supports('field-sizing', 'content');

/** Content height of the textarea measured on an off-screen twin, so the real element's block-size can transition px -> px. */
function mirrorHeight(el: HTMLTextAreaElement): number {
  if (!mirror) {
    mirror = document.createElement('textarea');
    mirror.setAttribute('aria-hidden', 'true');
    mirror.tabIndex = -1;
    mirror.rows = 1;
    mirror.className = 'composer-mirror';
    document.body.appendChild(mirror);
  }
  const cs = getComputedStyle(el);
  mirror.style.inlineSize = `${el.clientWidth}px`;
  mirror.style.font = cs.font;
  mirror.style.padding = cs.padding;
  mirror.style.border = cs.border;
  mirror.style.boxSizing = cs.boxSizing;
  mirror.style.lineHeight = cs.lineHeight;
  mirror.value = el.value || ' ';
  return mirror.scrollHeight;
}

export function maxHeightPx(): number {
  const vv = typeof visualViewport !== 'undefined' ? visualViewport : null;
  return Math.round((vv?.height ?? innerHeight) * 0.4);
}

/**
 * Fallback auto-grow (browsers without `field-sizing: content`): sets the block-size to the content height, capped at `maxPx`
 * (then the textarea scrolls). One read (measure) and then writes only: no layout thrash.
 */
export function autogrow(el: HTMLTextAreaElement, maxPx: number, measure: (el: HTMLTextAreaElement) => number = mirrorHeight): number {
  const content = measure(el);
  const h = Math.min(content, maxPx);
  el.style.blockSize = `${h}px`;
  el.style.overflowY = content > maxPx ? 'auto' : 'hidden';
  return h;
}

export interface EnterEvent {
  key: string;
  shiftKey: boolean;
  isComposing?: boolean;
  keyCode?: number;
}

/** Enter sends only with a fine pointer (desktop), never with Shift and never during IME composition. Touch: Enter = newline. */
export function isEnterSend(e: EnterEvent, finePointer: boolean, composing = false): boolean {
  return e.key === 'Enter' && !e.shiftKey && !e.isComposing && e.keyCode !== 229 && !composing && finePointer;
}

export const hasFinePointer = (): boolean => typeof matchMedia === 'function' && matchMedia('(hover: hover) and (pointer: fine)').matches;
