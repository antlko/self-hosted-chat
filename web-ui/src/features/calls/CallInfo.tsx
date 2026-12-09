import { useEffect, useRef, useState } from 'preact/hooks';
import { type CallSummary, quality } from '../../calls/callinfo';
import { chats } from '../../app/state';
import { t } from '../../i18n';
import { openOverlay } from '../../ui/overlays';
import { callState, manager } from './core';
import { hintFor } from './Diagnostics';
import { IconInfo, IconLock, IconWarn } from './infoIcons';
import { callInfo } from './infoinstance';
import { ci } from './info.strings';
import { fmtDuration, outcomeOf } from './log';
import { ct } from './strings';
import './calls.css';

/**
 * Call details (ADR-009): a friendly summary on top (encryption, path, ping + a quality word, duration) and a closed "Technical details"
 * disclosure below. Shown for the running call (refreshed every second while open) and, after the call, for the summary stored on this
 * device. Everything is local; no address, port, candidate text, id or name is ever shown (the summary type cannot hold them).
 */
export interface InfoTarget {
  chatId: string;
  callId: string;
  video: boolean;
  outgoing: boolean;
}

const LIVE_MS = 1000;
const alive = (p: string): boolean => p !== 'idle' && p !== 'ended';

const secs = (ms: number | null): string | null => (ms === null ? null : ms < 1000 ? `${ms} ${ci('ms')}` : `${(ms / 1000).toFixed(1)} ${ci('s')}`);

function rows(s: CallSummary): [string, string][] {
  const out: [string, string | null][] = [
    [ci('tProto'), s.proto ? s.proto.toUpperCase() : null],
    [ci('tLocal'), s.local],
    [ci('tRemote'), s.remote],
    [ci('tFallback'), s.fb],
    [ci('tPing'), s.rtt ? `${s.rtt.min} / ${s.rtt.avg} / ${s.rtt.max} ${ci('ms')}` : null],
    [ci('tJitter'), s.jit === null ? null : `${s.jit} ${ci('ms')}`],
    [ci('tLoss'), s.loss === null ? null : `${s.loss} %`],
    [ci('tAudio'), s.ca],
    [ci('tVideo'), s.cv],
    [ci('tRes'), s.res ? `${s.res}${s.fps ? ` @ ${s.fps}` : ''}` : null],
    [ci('tIn'), s.inKbps === null ? null : `${s.inKbps} ${ci('kbps')}`],
    [ci('tOut'), s.outKbps === null ? null : `${s.outKbps} ${ci('kbps')}`],
    [ci('tDtls'), [s.dtls, s.cipher].filter(Boolean).join(' ') || null],
    [ci('tSrtp'), s.srtp],
    [ci('tPinned'), s.connected ? ci(s.pinned ? 'yes' : 'no') : null],
    [ci('tSig'), ci('sigVal')],
    [ci('tRestarts'), String(s.restarts)],
    [ci('tConn'), secs(s.connMs)],
    [ci('tMedia'), secs(s.mediaMs)],
    [ci('tEnd'), s.end],
  ];
  return out.filter((r): r is [string, string] => r[1] !== null && r[1] !== '');
}

/** Safety state of the one other person of a direct chat (public chat list; no extra work), null when unknown or a group. */
export function contactVerified(chatId: string): boolean | null {
  const c = chats.value.find((x) => x.chatId === chatId);
  const others = c?.members.filter((m) => !m.self && !m.left) ?? [];
  if (!c || c.kind !== 'direct' || others.length !== 1) return null;
  const m = others[0]!;
  return (m.trust === 'verified' || m.trust === 'vouched') && !m.keyChanged;
}

export function SummaryView({ s, live, verified = null }: { s: CallSummary; live: boolean; verified?: boolean | null }) {
  const q = s.rtt ? quality(s.rtt.avg, s.loss) : null;
  const enc = s.enc;
  const head = enc === 'yes' ? ci('encYes') : enc === 'unconfirmed' ? ci('encUnconfirmed') : ci('notConnected');
  const sub = enc === 'yes' ? ci('encYesSub') : enc === 'unconfirmed' ? ci('encUnconfirmedSub') : s.end ? hintFor(s.end) : ci('notConnectedSub');
  return (
    <>
      <div class="ci-enc" data-enc={enc}>
        {enc === 'yes' ? <IconLock /> : <IconWarn />}
        <div>
          <strong>{head}</strong>
          <span>{sub}</span>
        </div>
      </div>
      <ul class="ci-facts">
        {s.path && (
          <li>
            <span>{s.path === 'relay' ? ci('pathRelay') : ci('pathDirect')}</span>
          </li>
        )}
        {s.connected && (
          <li>
            <span>{s.rtt ? `${ci('ping')} ${s.rtt.avg} ${ci('ms')}` : live ? ci('measuring') : `${ci('ping')}: ${ci('unknown')}`}</span>
            {q && (
              <span class="ci-q" data-q={q}>
                {ci(`q_${q}`)}
              </span>
            )}
          </li>
        )}
        {s.connected && (
          <li>
            <span>{ci('duration')}</span>
            <span>{fmtDuration(s.dur)}</span>
          </li>
        )}
      </ul>
      {verified !== null && s.connected && (
        <p class="ci-note" data-verified={verified ? '1' : '0'}>
          {ci(verified ? 'cVerified' : 'cUnverified')}
        </p>
      )}
      <details class="ci-tech">
        <summary>{ci('tech')}</summary>
        <dl>
          {rows(s).map(([k, v]) => (
            <div key={k}>
              <dt>{k}</dt>
              <dd>{v}</dd>
            </div>
          ))}
        </dl>
      </details>
    </>
  );
}

/** No stored summary: the little this device knows (kind and outcome from the history) and the calm note. */
function NoDetails({ target }: { target: InfoTarget }) {
  const o = outcomeOf(target.callId);
  return (
    <>
      <p class="ci-enc" data-enc="none" style={{ margin: 0 }}>
        <IconInfo />
        <span style={{ color: 'var(--text)' }}>
          <strong>{ct(target.video ? 'video' : 'audio')}</strong>
          {o && o.d > 0 ? `${ci('duration')}: ${fmtDuration(o.d)}` : ci('none')}
        </span>
      </p>
      <p class="ci-note">{ci('local')}</p>
    </>
  );
}

export function CallInfoCard({ target, close, store = callInfo, liveMs = LIVE_MS }: { target: InfoTarget; close: () => void; store?: Pick<typeof callInfo, 'get'>; liveMs?: number }) {
  const s = callState.value;
  const isLive = s.callId === target.callId && alive(s.phase);
  const [sum, setSum] = useState<CallSummary | null>(null);
  const [loaded, setLoaded] = useState(false);
  const wasLive = useRef(false);
  useEffect(() => {
    let off = false;
    const keep = (x: CallSummary | null) => !off && x && setSum(x);
    if (isLive) {
      wasLive.current = true;
      const tick = (): void => {
        const m = manager();
        void m.sample().then(() => keep(m.liveSummary()));
      };
      keep(manager().liveSummary());
      tick();
      const id = setInterval(tick, liveMs);
      return () => {
        off = true;
        clearInterval(id);
      };
    }
    // not live (a finished call, or the live call just ended): the stored summary; right after the end it is written a moment later
    let tries = wasLive.current ? 6 : 1;
    let h: ReturnType<typeof setTimeout> | undefined;
    const load = (): void => {
      void store.get(target.chatId, target.callId).then((x) => {
        if (off) return;
        if (x) setSum(x);
        else if (--tries > 0) h = setTimeout(load, 300);
        setLoaded(true);
      });
    };
    load();
    return () => {
      off = true;
      clearTimeout(h);
    };
  }, [isLive, target.chatId, target.callId]);
  return (
    <section class="ci">
      <header class="ci-head">
        <h2>{ci('title')}</h2>
        <button type="button" class="icon-btn" aria-label={t('common.close')} onClick={close}>
          ×
        </button>
      </header>
      {sum ? <SummaryView s={sum} live={isLive} verified={contactVerified(target.chatId)} /> : loaded ? <NoDetails target={target} /> : null}
      {sum && isLive && <p class="ci-note">{ci('live')}</p>}
      {sum && !isLive && <p class="ci-note">{ci('local')}</p>}
    </section>
  );
}

export function openCallInfo(target: InfoTarget): void {
  openOverlay({ id: 'call-info', kind: 'dialog', label: ci('title'), render: (close) => <CallInfoCard target={target} close={close} /> });
}
