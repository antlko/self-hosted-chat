import { useState } from 'preact/hooks';
import { callLog, type CallLog, type CallRecord } from '../../calls/calllog';
import { copyText } from '../chats/InviteActions';
import { t } from '../../i18n';
import { IconBack } from '../../ui/Icons';
import { type LazyStr, ctl } from './strings.lazy';
import './calls.css';

/**
 * Settings > Calls > "Call diagnostics": the last calls of this session from the in-memory recorder (calls/calllog.ts).
 * Everything shown comes from the recorder's whitelisted fields (times, state names, counts, ICE URL kinds, candidate types);
 * it never holds IPs, ports, candidate strings, SDP, names or ids. Nothing is stored or sent from here.
 */
const HINTS: Record<string, LazyStr> = {
  'no-relay': 'hint_no_relay',
  'dtls-stuck': 'hint_dtls_stuck',
  'ice-failed': 'hint_ice_failed',
  timeout: 'hint_timeout',
  'no-media': 'hint_no_media',
  declined: 'hint_declined',
  busy: 'hint_busy',
  hangup: 'hint_hangup',
  noanswer: 'hint_noanswer',
  missed: 'hint_missed',
  failed: 'hint_failed',
  denied: 'hint_denied',
  unavailable: 'hint_unavailable',
  glare: 'hint_glare',
};

export function hintFor(end: string | null): string {
  return end ? ctl(HINTS[end] ?? 'hint_other') : '';
}

function secs(ms: number | null): string {
  return ms === null ? ctl('never') : ms < 1000 ? `${ms} ms` : `${(ms / 1000).toFixed(1)} s`;
}
const counts = (m: Record<string, number>): string => Object.entries(m).map(([k, n]) => `${k} x${n}`).join(', ') || '-';

const STATE_KINDS = new Set(['ice', 'gather', 'conn', 'dtls']);
function steps(r: CallRecord): string {
  const out: string[] = [];
  for (const e of r.events) if (STATE_KINDS.has(e.k)) out.push(`${secs(e.at)} ${e.k}:${e.v}`);
  return out.join(' > ') || '-';
}
function resent(r: CallRecord): string {
  const out: string[] = [];
  for (const k of ['accept', 'offer', 'answer']) {
    const n = (r.tx[k] ?? 0) - 1;
    if (n > 0) out.push(`${k} x${n}`);
  }
  return out.join(', ') || '-';
}

function CallCard({ r }: { r: CallRecord }) {
  const proto = r.pair?.relayProtocol ?? (r.pair ? r.pair.local : null);
  const rows: [string, string][] = [
    [ctl('fEnd'), r.end ? `${r.end}${r.endMs !== null ? ` (${secs(r.endMs)})` : ''}` : ctl('running')],
    [ctl('fRelay'), secs(r.relayAtMs)],
    [ctl('fProto'), proto ?? ctl('na')],
    [ctl('fRtt'), r.rttMs === null ? ctl('na') : `${r.rttMs} ms`],
    [ctl('fMedia'), secs(r.firstByteMs)],
    [ctl('fUrls'), r.urls.join(', ') || '-'],
    [ctl('fStates'), steps(r)],
    [ctl('fSent'), counts(r.tx)],
    [ctl('fRecv'), counts(r.rx)],
    [ctl('fResent'), resent(r)],
  ];
  if (r.fallback) rows.splice(1, 0, [ctl('fFallback'), r.fallback]);
  return (
    <article class="diag-call">
      <h3>
        {r.outgoing ? ctl('outgoing') : ctl('incoming')}, {r.video ? ctl('video') : ctl('audio')}
      </h3>
      {r.end && <p class="diag-hint">{hintFor(r.end)}</p>}
      <dl>
        {rows.map(([k, v]) => (
          <div key={k}>
            <dt>{k}</dt>
            <dd>{v}</dd>
          </div>
        ))}
      </dl>
    </article>
  );
}

export function Diagnostics({ close, log = callLog }: { close: () => void; log?: CallLog }) {
  const [copied, setCopied] = useState(false);
  const calls = log.recent;
  const title = ctl('diagTitle');
  return (
    <section class="screen-body diag">
      <header class="bar">
        <button type="button" class="icon-btn" aria-label={t('common.back')} onClick={close}>
          <IconBack />
        </button>
        <h2>{title}</h2>
        {calls.length > 0 && (
          <button
            type="button"
            class="btn"
            onClick={() => void copyText(log.formatDiagnostics()).then((ok) => ok && setCopied(true))}
          >
            {copied ? ctl('diagCopied') : ctl('diagCopy')}
          </button>
        )}
      </header>
      <div class="screen-scroll">
        <p class="muted">{ctl('diagIntro')}</p>
        {calls.length === 0 ? (
          <p role="status">{ctl('diagEmpty')}</p>
        ) : (
          <section aria-label={ctl('diagCalls')}>
            {calls.map((r, i) => (
              <CallCard key={i} r={r} />
            ))}
          </section>
        )}
      </div>
    </section>
  );
}
