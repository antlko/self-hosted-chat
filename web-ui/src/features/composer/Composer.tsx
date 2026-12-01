import { useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks';
import { attempt, engine } from '../../app/state';
import { toast } from '../../app/toast';
import { t } from '../../i18n';
import { composerLeft, composerRight } from '../../ui/extensions';
import { IconSend } from '../../ui/Icons';
import { ReplyBar } from '../messages/ReplyBar';
import { clearReply, replyOf, replies } from '../messages/reply';
import { autogrow, hasFinePointer, isEnterSend, maxHeightPx, supportsFieldSizing } from './autogrow';
import { EmojiButton } from './EmojiButton';

/** Message input pill. Per-chat drafts live in the engine. Slots: `composerLeft` (attach) and `composerRight` (mic, shown only while empty); an empty slot renders nothing. */
export function Composer({ chatId, initialDraft, onSent, focusOnOpen = false }: { chatId: string; initialDraft: string; onSent: () => void; focusOnOpen?: boolean }) {
  const ta = useRef<HTMLTextAreaElement>(null);
  const composing = useRef(false);
  const draftTimer = useRef(0);
  const [hasText, setHasText] = useState(initialDraft.trim().length > 0);
  const [btn, setBtn] = useState<'hidden' | 'in' | 'out'>(hasText ? 'in' : 'hidden');
  const fieldSizing = useRef(supportsFieldSizing());

  useLayoutEffect(() => {
    const el = ta.current!;
    el.value = initialDraft;
    if (!fieldSizing.current) autogrow(el, maxHeightPx());
    return () => {
      // flush the draft when leaving the chat
      clearTimeout(draftTimer.current);
      void attempt(() => engine.setDraft(chatId, el.value)).catch(() => undefined);
    };
  }, [chatId]);

  // Desktop (mouse / trackpad): the field is ready to type as soon as the chat is shown. Never on a touch device: it would pop the keyboard up.
  useEffect(() => {
    if (!focusOnOpen || !hasFinePointer()) return;
    const el = ta.current!;
    el.focus({ preventScroll: true });
    el.setSelectionRange(el.value.length, el.value.length);
  }, [chatId, focusOnOpen]);

  // Typing anywhere (nothing editable focused, no dialog / side screen open) goes into the open chat's field.
  useEffect(() => {
    if (!hasFinePointer()) return;
    const onKey = (e: KeyboardEvent) => {
      const el = ta.current;
      if (!el || e.defaultPrevented || e.isComposing || e.ctrlKey || e.metaKey || e.altKey) return;
      if (e.key.length !== 1 && e.key !== 'Process') return;
      const a = document.activeElement as HTMLElement | null;
      if (a && (a === el || /^(INPUT|TEXTAREA|SELECT)$/.test(a.tagName) || a.isContentEditable || a.closest('button,a,[role="dialog"],[role="menu"]'))) return;
      if (document.querySelector('[role="dialog"],.screen-body') || !el.offsetParent) return;
      el.focus({ preventScroll: true });
    };
    addEventListener('keydown', onKey);
    return () => removeEventListener('keydown', onKey);
  }, []);

  useEffect(() => {
    if (hasText) setBtn('in');
    else if (btn === 'in') {
      setBtn('out');
      const id = setTimeout(() => setBtn('hidden'), 160);
      return () => clearTimeout(id);
    }
  }, [hasText]);

  // the page may be killed without an unmount: flush the draft when it is hidden
  useEffect(() => {
    const el = ta.current!;
    const flush = () => {
      clearTimeout(draftTimer.current);
      void attempt(() => engine.setDraft(chatId, el.value)).catch(() => undefined);
    };
    const onVis = () => document.visibilityState === 'hidden' && flush();
    addEventListener('pagehide', flush);
    document.addEventListener('visibilitychange', onVis);
    return () => {
      removeEventListener('pagehide', flush);
      document.removeEventListener('visibilitychange', onVis);
    };
  }, [chatId]);

  // re-measure when the viewport (keyboard, rotation) changes the cap
  useEffect(() => {
    if (fieldSizing.current) return;
    const el = ta.current!;
    const on = () => autogrow(el, maxHeightPx());
    const vv = window.visualViewport;
    vv?.addEventListener('resize', on);
    return () => vv?.removeEventListener('resize', on);
  }, []);

  const onInput = () => {
    const el = ta.current!;
    const has = el.value.trim().length > 0;
    if (has !== hasText) setHasText(has);
    if (has && typeof engine.notifyTyping === 'function') engine.notifyTyping(chatId);
    if (!fieldSizing.current) autogrow(el, maxHeightPx());
    clearTimeout(draftTimer.current);
    draftTimer.current = window.setTimeout(() => void attempt(() => engine.setDraft(chatId, el.value)).catch(() => undefined), 500);
  };

  /** Emoji at the caret (replacing a selection), same bookkeeping as typing: send button, autogrow, draft. The field keeps its focus. */
  const insertAtCaret = (s: string) => {
    const el = ta.current!;
    const a = el.selectionStart ?? el.value.length;
    const b = el.selectionEnd ?? a;
    el.setRangeText(s, a, b, 'end');
    onInput();
  };

  const send = () => {
    const el = ta.current!;
    const text = el.value.trim();
    if (!text) return;
    const reply = replyOf(chatId);
    el.value = '';
    setHasText(false);
    if (!fieldSizing.current) autogrow(el, maxHeightPx());
    el.focus(); // inside the user gesture: the on-screen keyboard stays open
    clearTimeout(draftTimer.current);
    void attempt(() => engine.setDraft(chatId, '')).catch(() => undefined);
    clearReply(chatId);
    onSent();
    attempt(() => (reply ? engine.sendText(chatId, text, { reply: reply.ref }) : engine.sendText(chatId, text))).catch(() => {
      if (reply && !replyOf(chatId)) replies.value = { ...replies.peek(), [chatId]: reply };
      if (!el.value) {
        el.value = text;
        setHasText(true);
        if (!fieldSizing.current) autogrow(el, maxHeightPx());
      }
      toast(t('on.err.generic'));
    });
  };

  const onKeyDown = (e: KeyboardEvent) => {
    if (e.key === 'Escape' && !e.defaultPrevented && replyOf(chatId)) {
      e.preventDefault();
      clearReply(chatId);
      return;
    }
    if (isEnterSend(e, hasFinePointer(), composing.current)) {
      e.preventDefault();
      send();
    }
  };

  return (
    <form
      class="composer"
      onSubmit={(e) => {
        e.preventDefault();
        send();
      }}
    >
      <ReplyBar chatId={chatId} />
      <div class="field">
        {composerLeft.list().map((e) => (
          <e.component key={e.id} chatId={chatId} hasText={hasText} />
        ))}
        <textarea
          ref={ta}
          rows={1}
          enterkeyhint="enter"
          placeholder={t('chat.message')}
          aria-label={t('chat.message')}
          autocomplete="off"
          autocapitalize="sentences"
          onInput={onInput}
          onKeyDown={onKeyDown}
          onCompositionStart={() => (composing.current = true)}
          onCompositionEnd={() => setTimeout(() => (composing.current = false), 0)}
        />
        <EmojiButton field={ta} onInsert={insertAtCaret} />
        {btn === 'hidden' && !hasText && composerRight.list().map((e) => <e.component key={e.id} chatId={chatId} />)}
        {btn !== 'hidden' && (
          <button
            type="submit"
            class={`send ${btn}`}
            aria-label={t('chat.send')}
            aria-hidden={btn === 'out'}
            tabIndex={btn === 'out' ? -1 : 0}
            onMouseDown={(e) => e.preventDefault()}
            onPointerDown={(e) => e.preventDefault()}
          >
            <IconSend />
          </button>
        )}
      </div>
    </form>
  );
}
