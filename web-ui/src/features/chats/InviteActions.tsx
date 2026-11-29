import { useEffect, useRef, useState } from 'preact/hooks';
import { t } from '../../i18n';
import { IconCopy, IconShare } from '../../ui/Icons';

export async function copyText(text: string): Promise<boolean> {
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    /* fall through to the legacy path */
  }
  try {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.setAttribute('readonly', '');
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.select();
    const ok = document.execCommand('copy');
    ta.remove();
    return ok;
  } catch {
    return false;
  }
}

/** Share (native sheet, else copies the link) and Copy (brief "Copied" feedback). */
/** `shareIfSupported`: no Share button where the Web Share API does not exist (the list in Settings offers Copy there). */
export function InviteActions({ link, title, shareIfSupported }: { link: string; title?: string; shareIfSupported?: boolean }) {
  const [copied, setCopied] = useState(false);
  const timer = useRef(0);
  useEffect(() => () => clearTimeout(timer.current), []);
  const flash = () => {
    setCopied(true);
    clearTimeout(timer.current);
    timer.current = window.setTimeout(() => setCopied(false), 1600);
  };
  const copy = async () => {
    if (await copyText(link)) flash();
  };
  const share = async () => {
    if (typeof navigator.share === 'function') {
      try {
        await navigator.share({ title: title ?? t('invite.shareTitle'), url: link });
        return;
      } catch (e) {
        if ((e as { name?: string }).name === 'AbortError') return;
      }
    }
    await copy();
  };
  return (
    <div class="invite-actions" data-link={link}>
      {(!shareIfSupported || typeof navigator.share === 'function') && (
        <button type="button" class="btn primary" onClick={() => void share()}>
          <IconShare />
          {t('invite.share')}
        </button>
      )}
      <button type="button" class="btn secondary" onClick={() => void copy()} aria-live="polite">
        <IconCopy />
        {copied ? t('common.copied') : t('invite.copy')}
      </button>
    </div>
  );
}
