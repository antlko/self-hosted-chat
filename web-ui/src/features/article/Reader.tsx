import { useEffect, useRef, useState } from 'preact/hooks';
import { toast } from '../../app/toast';
import { t } from '../../i18n';
import { IconBack, IconCopy } from '../../ui/Icons';
import { cs } from '../cards/ui/strings';
import { Markdown, astOf } from './md/render';
import './article.css';

/** Full-screen reader (opened with openOverlay): a 72ch column, blocks are content-visibility:auto, the parse is cached (LRU 20). */
export function Reader({ title, md, cacheKey, close }: { title: string; md: string; cacheKey: string; close: () => void }) {
  const ast = astOf(cacheKey, md);
  const root = useRef<HTMLElement | null>(null);
  const back = useRef<HTMLButtonElement>(null);
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    const id = setTimeout(() => back.current?.focus({ preventScroll: true }), 0);
    return () => clearTimeout(id);
  }, []);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(md);
      setCopied(true);
      toast(t('common.copied'));
      setTimeout(() => setCopied(false), 1500);
    } catch {
      toast(t('on.err.generic'));
    }
  };
  return (
    <div class="rd">
      <div class="rd-bar">
        <button ref={back} type="button" class="icon-btn" aria-label={cs('artBack')} onClick={close}>
          <IconBack />
        </button>
        <span class="rd-bar-title">
          <bdi>{title}</bdi>
        </span>
        <button type="button" class="icon-btn" aria-label={cs('artCopy')} aria-pressed={copied} onClick={() => void copy()}>
          <IconCopy />
        </button>
      </div>
      <div class="rd-scroll">
        <article class="md-doc" ref={root} dir="auto">
          <h1 class="md-title">
            <bdi>{title}</bdi>
          </h1>
          {!ast && <p class="md-note">{cs('artRaw')}</p>}
          <Markdown md={md} ast={ast} root={root} lazy />
        </article>
      </div>
    </div>
  );
}
