import { useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks';
import { attempt, engine } from '../../app/state';
import { toast } from '../../app/toast';
import { EngineError, MAX_BODY_BYTES, TEXT_MEASURE_MIN_CHARS, textBodyBytes } from '../../engine';
import { t } from '../../i18n';
import { composerLeft, composerPlugins, composerRight, composerTakeover, type ComposerCtx } from '../../ui/extensions';
import { IconSend } from '../../ui/Icons';
import { ReplyBar } from '../messages/ReplyBar';
import { clearReply, replyOf, replies } from '../messages/reply';
import { ms } from '../messages/strings';
import { autogrow, hasFinePointer, isEnterSend, maxHeightPx, supportsFieldSizing } from './autogrow';
import { EmojiButton } from './EmojiButton';
import './composer.css';
import { availableCommands, type Command } from '../actions/registry';
import { CommandPopup } from '../commands/CommandPopup';
import type { CmdMatch } from '../commands/parse';
import { LIST_ID, optionId, useCommands } from '../commands/useCommands';

/** Encoded size of the text as the engine will measure it (with the pending reply header); 0 for short text, which is never near the cap (no measuring per keystroke). */
export function measureText(text: string, chatId: string): number {
  if (text.length < TEXT_MEASURE_MIN_CHARS) return 0;
  const reply = replyOf(chatId);
  return textBodyBytes(text.trim(), reply ? { reply: reply.ref } : undefined);
}
/** The counter shows from 80 % of the cap. */
export const METER_FROM = MAX_BODY_BYTES * 0.8;

/** Message input pill. Per-chat drafts live in the engine. Slots: `composerLeft` (attach) and `composerRight` (mic, shown only while empty); an empty slot renders nothing. */
export function Composer({ chatId, initialDraft, onSent, focusOnOpen = false }: { chatId: string; initialDraft: string; onSent: () => void; focusOnOpen?: boolean }) {
  const ta = useRef<HTMLTextAreaElement>(null);
  const composing = useRef(false);
  const draftTimer = useRef(0);
  const [hasText, setHasText] = useState(initialDraft.trim().length > 0);
  const [bytes, setBytes] = useState(0);
  const [btn, setBtn] = useState<'hidden' | 'in' | 'out'>(hasText ? 'in' : 'hidden');
  const fieldSizing = useRef(supportsFieldSizing());
  const cmds = availableCommands(chatId); // reactive: /todo, /vote, /article appear when their feature registers
  const cmd = useCommands(cmds);
  const takeover = composerTakeover.value?.chatId === chatId ? composerTakeover.value : null;

  useLayoutEffect(() => {
    const el = ta.current!;
    el.value = initialDraft;
    setBytes(measureText(initialDraft, chatId));
    if (!fieldSizing.current) autogrow(el, maxHeightPx());
    cmd.sync(el);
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

  // the sheet that replaced the pill is gone: the field is ready again (desktop only: no keyboard pop-up on touch)
  const hadTakeover = useRef(false);
  useEffect(() => {
    if (hadTakeover.current && !takeover && hasFinePointer()) ta.current?.focus({ preventScroll: true });
    hadTakeover.current = !!takeover;
  }, [takeover]);

  const onInput = () => {
    const el = ta.current!;
    cmd.sync(el);
    for (const p of composerPlugins.list()) p.onInput?.(ctx);
    const has = el.value.trim().length > 0;
    if (has !== hasText) setHasText(has);
    setBytes(measureText(el.value, chatId));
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

  /** Replace the whole text, with the bookkeeping of typing (send button, autogrow, draft). */
  const setText = (s: string) => {
    const el = ta.current!;
    el.value = s;
    el.setSelectionRange(s.length, s.length);
    onInput();
  };
  const ctx: ComposerCtx = {
    chatId,
    get el() {
      return ta.current!;
    },
    clear: () => {
      setText('');
      clearTimeout(draftTimer.current);
      void attempt(() => engine.setDraft(chatId, '')).catch(() => undefined);
    },
    setText,
  };

  /** Running a command NEVER sends the `/cmd` text: the field and its draft are emptied first, then the action opens (inside this key press / tap). The reply bar stays: whatever the action sends carries it. */
  const runCommand = (m: CmdMatch<Command>, args: string) => {
    ctx.clear();
    m.action.run?.({ chatId, args, gesture: true });
  };

  const send = () => {
    const el = ta.current!;
    const text = el.value.trim();
    if (!text) return;
    if (measureText(text, chatId) > MAX_BODY_BYTES) return void toast(ms('tooLong')); // the text stays in the field
    const reply = replyOf(chatId);
    el.value = '';
    cmd.sync(el);
    setHasText(false);
    if (!fieldSizing.current) autogrow(el, maxHeightPx());
    el.focus(); // inside the user gesture: the on-screen keyboard stays open
    clearTimeout(draftTimer.current);
    void attempt(() => engine.setDraft(chatId, '')).catch(() => undefined);
    clearReply(chatId);
    onSent();
    attempt(() => (reply ? engine.sendText(chatId, text, { reply: reply.ref }) : engine.sendText(chatId, text))).catch((e: unknown) => {
      if (reply && !replyOf(chatId)) replies.value = { ...replies.peek(), [chatId]: reply };
      if (!el.value) {
        el.value = text;
        setHasText(true);
        if (!fieldSizing.current) autogrow(el, maxHeightPx());
      }
      setBytes(measureText(el.value, chatId));
      toast(e instanceof EngineError && e.code === 'MESSAGE_TOO_LARGE' ? ms('tooLong') : t('on.err.generic'));
    });
  };

  const onKeyDown = (e: KeyboardEvent) => {
    if (!(composing.current || e.isComposing || e.keyCode === 229)) {
      const el = ta.current!;
      for (const p of composerPlugins.list()) {
        if (p.onKeyDown?.(e, ctx)) {
          e.preventDefault();
          return;
        }
      }
      if (cmd.onKeyDown(e, el, runCommand)) {
        e.preventDefault();
        return;
      }
    }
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

  const open = !!cmd.parsed;
  const over = bytes > MAX_BODY_BYTES;
  return (
    <div class="composer">
      <ReplyBar chatId={chatId} />
      {takeover && (
        // outside the <form>: a button or Enter inside the sheet must never submit (= send) the message text that waits underneath
        <div class="takeover" role="group" data-testid="composer-takeover">
          {takeover.render(() => {
            if (composerTakeover.peek() === takeover) composerTakeover.value = null;
          })}
        </div>
      )}
      {bytes >= METER_FROM && !takeover && (
        <div class={over ? 'size-meter over' : 'size-meter'} role={over ? 'alert' : 'status'} data-testid="size-meter">
          <span>{ms('sizeMeter', { used: (bytes / 1000).toFixed(1), max: MAX_BODY_BYTES / 1000 })}</span>
          {over && <span>{ms('tooLong')}</span>}
        </div>
      )}
      <form
        class="composer-form"
        hidden={!!takeover}
        onSubmit={(e) => {
          e.preventDefault();
          send();
        }}
      >
        <div class="field">
          {composerLeft.list().map((e) => (
            <e.component key={e.id} chatId={chatId} hasText={hasText} />
          ))}
          <textarea
            ref={ta}
            rows={1}
            enterkeyhint="enter"
            role={(open ? 'combobox' : undefined) as 'textbox' | undefined} // a combobox only while the popup is open (the field is a plain textbox otherwise)
            aria-autocomplete={open ? 'list' : undefined}
            aria-expanded={open ? 'true' : undefined}
            aria-controls={open ? LIST_ID : undefined}
            aria-activedescendant={open ? optionId(cmd.index) : undefined}
            placeholder={t('chat.message')}
            aria-label={t('chat.message')}
            autocomplete="off"
            autocapitalize="sentences"
            onInput={onInput}
            onKeyDown={onKeyDown}
            onCompositionStart={() => (composing.current = true)}
            onCompositionEnd={() => setTimeout(() => (composing.current = false), 0)}
          />
          {open && (
            <CommandPopup
              matches={cmd.parsed!.matches}
              index={cmd.index}
              footer={hasFinePointer()}
              onHover={cmd.setIndex}
              onRun={(i) => runCommand(cmd.parsed!.matches[i]!, cmd.parsed!.args)}
            />
          )}
          {composerPlugins.list().map((p) => (p.Above ? <p.Above key={p.id} ctx={ctx} /> : null))}
          <EmojiButton field={ta} onInsert={insertAtCaret} />
          {btn === 'hidden' && !hasText && composerRight.list().map((e) => <e.component key={e.id} chatId={chatId} />)}
          {btn !== 'hidden' && (
            <button
              type="submit"
              class={`send ${btn}`}
              aria-label={t('chat.send')}
              aria-hidden={btn === 'out'}
              disabled={over}
              tabIndex={btn === 'out' ? -1 : 0}
              onMouseDown={(e) => e.preventDefault()}
              onPointerDown={(e) => e.preventDefault()}
            >
              <IconSend />
            </button>
          )}
        </div>
      </form>
    </div>
  );
}
