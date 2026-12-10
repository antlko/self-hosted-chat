import { useEffect, useRef, useState } from 'preact/hooks';
import { toast } from '../../app/toast';
import type { MessageView } from '../../engine';
import type { XferBody } from '../../engine/body';
import { currentLang, t } from '../../i18n';
import { openSaveSink } from '../../media/filesink';
import { MediaError } from '../../media/errors';
import { formatBytes, sanitizeFileName } from '../../media/filename';
import { loadSaved } from '../../transfer/saved';
import { IconAlert, IconCheck, IconFileKind, Ring } from '../media/icons';
import { acceptOffer, canServe, cancelTransfer, declineOffer, xferViews } from './runtime';
import './transfer.css';

/** An offer is good for a day at most (the sender's tab has to be open to serve it). */
const OFFER_TTL_MS = 24 * 3600 * 1000;

export function XferBubble({ msg }: { msg: MessageView }) {
  const b = msg.body as XferBody | null;
  const [, tick] = useState(0);
  const opening = useRef(false);
  useEffect(() => {
    const id = setInterval(() => tick((n) => n + 1), 2000); // canServe / saved state are not reactive
    return () => clearInterval(id);
  }, []);
  if (!b || b.t !== 'xfer') return <span class="muted-text">{t('msg.unsupported')}</span>;
  const v = xferViews.value[b.xferId];
  const name = sanitizeFileName(b.name);
  const size = formatBytes(b.size, currentLang());
  const saved = loadSaved(b.xferId);
  const out = msg.outgoing;
  const active = v && (v.phase === 'waiting' || v.phase === 'connecting' || v.phase === 'transferring');
  const old = Date.now() - msg.ts > OFFER_TTL_MS;
  const pct = v && v.size > 0 ? Math.floor((v.bytes / v.size) * 100) : 0;

  const accept = async () => {
    if (opening.current) return; // a second tap while the save dialog is open
    opening.current = true;
    // the save target is opened inside this tap (file picker / download need the gesture)
    let sink;
    try {
      sink = await openSaveSink(name, b.size);
    } catch (e) {
      opening.current = false;
      if (!(e instanceof MediaError && e.code === 'canceled')) toast(t(e instanceof MediaError && e.code === 'unsupported' ? 'media.cantSaveBig' : 'xfer.err.disk'));
      return;
    }
    opening.current = false;
    if (!acceptOffer({ body: b, senderUserId: msg.senderUserId }, sink)) toast(t('xfer.err.busy'));
  };

  let status = '';
  let note = '';
  let buttons: preact.ComponentChildren = null;
  let phase: 'idle' | 'active' | 'done' | 'bad' = 'idle';
  const cancelBtn = (
    <button type="button" class="xf-btn" onClick={() => cancelTransfer(b.xferId)}>
      {t('xfer.cancel')}
    </button>
  );
  if (active) {
    phase = 'active';
    if (v.phase === 'waiting') status = t('xfer.waitSender');
    else if (v.phase === 'connecting') status = t('xfer.connecting');
    else {
      status = t(out ? 'xfer.sending' : 'xfer.receiving', { pct: String(pct) });
      if (v.speed > 0) note = `${formatBytes(v.speed, currentLang())}/s`;
      if (v.via) note = `${note ? note + ' · ' : ''}${t(v.via === 'relay' ? 'xfer.viaRelay' : 'xfer.viaDirect')}`;
    }
    buttons = cancelBtn;
  } else if (v?.phase === 'done' || saved === 'done') {
    phase = 'done';
    status = t(out ? 'xfer.sentDone' : 'xfer.savedDone');
  } else if (v?.phase === 'declined' || saved === 'declined') {
    phase = 'bad';
    status = t('xfer.declined');
  } else if (v?.phase === 'failed' || v?.phase === 'canceled' || saved === 'canceled') {
    phase = 'bad';
    status = v?.phase === 'failed' ? t(`xfer.err.${v.error ?? 'protocol'}`) : t('xfer.canceled');
    if (!out && !old) {
      buttons = (
        <button type="button" class="xf-btn primary" onClick={() => void accept()}>
          {t('xfer.retry')}
        </button>
      );
    } else if (out && canServe(b.xferId)) status += ` ${t('xfer.waitAccept')}`;
  } else if (old) {
    phase = 'bad';
    status = t('xfer.expired');
  } else if (out) {
    if (canServe(b.xferId)) {
      status = t('xfer.waitAccept');
      buttons = cancelBtn;
    } else {
      phase = 'bad';
      status = t('xfer.gone');
    }
  } else {
    buttons = (
      <>
        <button type="button" class="xf-btn primary" onClick={() => void accept()}>
          {t('xfer.accept')}
        </button>
        <button type="button" class="xf-btn" onClick={() => declineOffer({ body: b, senderUserId: msg.senderUserId })}>
          {t('xfer.decline')}
        </button>
      </>
    );
  }

  return (
    <div class={`xf xf-${phase}`}>
      <div class="xf-row">
        <span class="fb-icon">
          {phase === 'active' && v?.phase === 'transferring' && <Ring value={pct / 100} size={48} />}
          {phase === 'active' && v?.phase !== 'transferring' && <Ring value={0} size={48} spin />}
          <span class="fb-glyph">{phase === 'done' ? <IconCheck /> : phase === 'bad' ? <IconAlert /> : <IconFileKind kind="other" />}</span>
        </span>
        <span class="fb-text">
          <span class="fb-name">
            <bdi>{name}</bdi>
          </span>
          <span class="fb-size">{size}</span>
        </span>
      </div>
      <div class="xf-sub">{phase === 'idle' && !out ? t('xfer.sub') : ''}</div>
      {status && <div class="xf-status" role="status">{status}</div>}
      {note && <div class="xf-note">{note}</div>}
      {buttons && <div class="xf-actions">{buttons}</div>}
    </div>
  );
}
