import '../cards/ui/cards.css';
import { useEffect, useMemo, useRef, useState } from 'preact/hooks';
import type { MessageView } from '../../engine';
import { engine } from '../../app/state';
import { toast } from '../../app/toast';
import { MAX_ARTICLE_MD, MAX_ARTICLE_TITLE } from '../../engine';
import { MAX_BODY_BYTES, encodeBody } from '../../engine/body';
import { IconClose } from '../../ui/Icons';
import { openOverlay } from '../../ui/overlays';
import { cs } from '../cards/ui/strings';
import { takeReply } from '../messages/reply';
import { parseMarkdown } from './md/parse';
import { Markdown } from './md/render';
import './article.css';

const IMPORT_MAX = 48 * 1024;

function bytesOf(title: string, md: string): number {
  try {
    return encodeBody({ v: 1, t: 'article', title: title || 'x', md: md || 'x' }).length;
  } catch {
    return new TextEncoder().encode(title + md).length + 40;
  }
}

/** Editing the author's own article: the card and the current text (the title comes as `title`). Save sends an `article_op` set. */
export interface ArticleEdit {
  msg: MessageView;
  md: string;
}

/** Article editor (full overlay): title, Markdown textarea, Write / Preview tabs (side by side from 900 px), Import .md, byte meter, "send as .md". */
export function ArticleEditor({ chatId, title: t0 = '', edit, close }: { chatId: string; title?: string; edit?: ArticleEdit; close: () => void }) {
  const [title, setTitle] = useState(t0);
  const [md, setMd] = useState(edit ? edit.md : '');
  const [tab, setTab] = useState<'write' | 'preview'>('write');
  const [pv, setPv] = useState(md);
  const [busy, setBusy] = useState(false);
  const [ask, setAsk] = useState(false);
  const file = useRef<HTMLInputElement>(null);
  const keep = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    const id = setTimeout(() => setPv(md), 180);
    return () => clearTimeout(id);
  }, [md]);
  useEffect(() => {
    if (ask) keep.current?.focus();
  }, [ask]);
  const ast = useMemo(() => parseMarkdown(pv), [pv]);
  const bytes = useMemo(() => bytesOf(title.trim(), md), [title, md]);
  const tooLong = bytes > MAX_BODY_BYTES || md.length > MAX_ARTICLE_MD;
  const canSend = !!title.trim() && !!md.trim() && !tooLong;
  const dirty = edit ? title.trim() !== t0 || md !== edit.md : !!title.trim() || !!md.trim();
  const ratio = bytes / MAX_BODY_BYTES;

  const send = async () => {
    if (!canSend || busy) return;
    setBusy(true);
    if (edit) {
      const { setArticle } = await import('../cards/sync');
      const r = await setArticle(chatId, edit.msg, { title: title.trim(), md });
      if (r.ok) return close();
      toast(r.error === 'MESSAGE_TOO_LARGE' ? cs('artTooLong') : cs('failed'));
      return setBusy(false);
    }
    const { extras, restore } = takeReply(chatId);
    try {
      await engine.sendArticle(chatId, { title: title.trim(), md }, extras);
      close();
    } catch {
      restore();
      toast(cs('failed'));
      setBusy(false);
    }
  };
  const asFile = () => {
    const name = [...(title.trim() || cs('artUntitled'))].map((c) => (c.charCodeAt(0) < 32 || '\\/:*?"<>|'.includes(c) ? ' ' : c)).join('').trim().slice(0, 60) || 'article';
    const f = new File([md], `${name}.md`, { type: 'text/markdown' });
    close();
    void import('../media/Preview').then((m) => m.openPreview({ chatId, files: [f], mode: 'file' }));
  };
  const onImport = async (f: File | undefined) => {
    if (!f) return;
    if (f.size > IMPORT_MAX) return void toast(cs('artImportBig'));
    try {
      const text = await f.text();
      setMd((cur) => (cur.trim() ? `${cur}\n\n${text}` : text).slice(0, MAX_ARTICLE_MD));
      if (!title.trim()) {
        const m = /^#{1,2}[ \t]+(.+)$/m.exec(text.slice(0, 2000));
        setTitle((m?.[1] ?? f.name.replace(/\.(md|markdown|txt)$/i, '')).trim().slice(0, MAX_ARTICLE_TITLE));
      }
    } catch {
      toast(cs('artImportBad'));
    }
  };
  const wantClose = () => (dirty ? setAsk(true) : close());
  const prevEl = <div class="ae-prev md-doc" dir="auto">{pv.trim() ? <Markdown md={pv} ast={ast} /> : <p class="muted-text">{cs('artEmptyPrev')}</p>}</div>;
  return (
    <div
      class="ae"
      onKeyDown={(e) => {
        if (e.key === 'Escape') {
          e.preventDefault();
          e.stopPropagation();
          if (ask) setAsk(false);
          else wantClose();
        } else if (e.key === 'Enter' && (e.ctrlKey || e.metaKey) && !e.isComposing) {
          e.preventDefault();
          void send();
        }
      }}
    >
      <div class="ae-bar">
        <button type="button" class="icon-btn" aria-label={cs('close')} onClick={wantClose}>
          <IconClose />
        </button>
        <h2 class="ae-h">{cs('article')}</h2>
        <button type="button" class="btn primary small" disabled={!canSend || busy} onClick={() => void send()}>
          {edit ? cs('editSave') : cs('artSend')}
        </button>
      </div>
      <div class="ae-main" hidden={ask}>
        <input class="ae-title" type="text" value={title} maxLength={MAX_ARTICLE_TITLE} autocomplete="off" aria-label={cs('artTitle')} placeholder={cs('artTitle')} onInput={(e) => setTitle((e.currentTarget as HTMLInputElement).value)} />
        <div class="ae-tools">
          <div class="ae-tabs" role="tablist" aria-label={cs('article')}>
            {(['write', 'preview'] as const).map((k) => (
              <button key={k} type="button" role="tab" aria-selected={tab === k} class={tab === k ? 'on' : ''} onClick={() => setTab(k)}>
                {k === 'write' ? cs('artWrite') : cs('artPreview')}
              </button>
            ))}
          </div>
          <button type="button" class="btn text small" onClick={() => file.current?.click()}>
            {cs('artImport')}
          </button>
          <input ref={file} type="file" hidden accept=".md,.markdown,text/markdown,text/plain" onChange={(e) => { const i = e.currentTarget as HTMLInputElement; void onImport(i.files?.[0]); i.value = ''; }} />
          {ratio > 0.8 && (
            <span class={`ae-meter${tooLong ? ' over' : ''}`} role="status">
              {cs('artMeter', { used: (bytes / 1000).toFixed(1), max: MAX_BODY_BYTES / 1000 })}
            </span>
          )}
        </div>
        {tooLong && !edit && (
          <div class="ae-long" role="alert">
            <span>{cs('artTooLong')}</span>
            <button type="button" class="btn secondary small" onClick={asFile}>
              {cs('artAsFile')}
            </button>
          </div>
        )}
        <div class={`ae-panes tab-${tab}`}>
          <textarea class="ae-text" value={md} aria-label={cs('artBody')} placeholder={cs('artBody')} spellcheck maxLength={MAX_ARTICLE_MD} onInput={(e) => setMd((e.currentTarget as HTMLTextAreaElement).value.slice(0, MAX_ARTICLE_MD))} />
          {prevEl}
        </div>
      </div>
      {ask && (
        <div class="cd-ask" role="alertdialog" aria-label={cs('discardTitle')}>
          <p>{cs('discardTitle')}</p>
          <div class="cd-ask-btns">
            <button type="button" class="btn danger small" onClick={close}>
              {cs('discard')}
            </button>
            <button ref={keep} type="button" class="btn secondary small" onClick={() => setAsk(false)}>
              {cs('keep')}
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

export function openArticleEditor(chatId: string, title: string, edit?: ArticleEdit): void {
  const opener = document.activeElement as HTMLElement | null;
  openOverlay({
    id: 'article-editor',
    label: cs('article'),
    render: (close) => <ArticleEditor chatId={chatId} title={title} {...(edit ? { edit } : {})} close={close} />,
    onClose: () => setTimeout(() => opener?.isConnected && opener.focus({ preventScroll: true }), 0),
  });
}
