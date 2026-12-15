import './cards.css';
import { useEffect, useState } from 'preact/hooks';
import type { MessageView, PollBody } from '../../../engine';
import { Avatar } from '../../../ui/Avatar';
import { cs } from './strings';
import { person, report, useCards } from './use';

type Res = { ok: true } | { ok: false; error: string };

/**
 * The poll bubble. Before you vote (and while it is open) the options are plain choices; after you vote, after the close, and always for the author
 * the options show bars, percentages and the voters (ADR-015: voters are visible, no fake anonymity). Single choice: a tap votes. Multiple: tick
 * options, then "Vote"; once voted a tap changes the ballot at once. "Take back vote" for everyone, "Close poll" for the author.
 */
export function PollCard({ msg }: { msg: MessageView }) {
  const cards = useCards(msg.chatId);
  const body = msg.body as PollBody | null;
  const v = cards?.poll(msg) ?? null;
  const [sel, setSel] = useState<number[]>([]);
  const [confirm, setConfirm] = useState(false);
  const mine = v?.mine.join(',') ?? '';
  useEffect(() => setSel(v?.mine ?? []), [mine]);
  if (!body || body.t !== 'poll') return <span class="muted-text">{cs('poll')}</span>;
  const sent = msg.seq !== null;
  const run = async (fn: (s: typeof import('../sync')) => Promise<Res>): Promise<boolean> => report(await fn(await import('../sync')));

  const voted = (v?.mine.length ?? 0) > 0;
  const results = !!v?.showResults;
  const choose = (i: number) => {
    if (!v || !v.canVote || !sent) return;
    if (!body.multi) return void run((s) => s.vote(msg.chatId, msg, [i]));
    const next = sel.includes(i) ? sel.filter((x) => x !== i) : [...sel, i];
    setSel(next);
    if (voted) void run((s) => s.vote(msg.chatId, msg, next));
  };
  const total = v?.voters ?? 0;
  const opts = v?.opts ?? body.opts.map((text) => ({ text, count: 0, voters: [] as string[], pct: 0, mine: false }));
  return (
    <div class={`pc${v?.pending ? ' pending' : ''}`} data-testid="poll-card">
      <div class="pc-q">
        <bdi>{body.q}</bdi>
      </div>
      <div class="pc-hint">{v?.closed ? cs('pollClosed') : body.multi ? cs('pollMultiHint') : cs('pollSingleHint')}</div>
      <ul class="pc-opts" role={body.multi ? 'group' : 'radiogroup'} aria-label={body.q}>
        {opts.map((o, i) => {
          const on = v ? (voted && !body.multi ? o.mine : sel.includes(i)) : false;
          return (
            <li key={i}>
              <button
                type="button"
                class={`pc-opt${on ? ' on' : ''}${results ? ' res' : ''}`}
                role={body.multi ? 'checkbox' : 'radio'}
                aria-checked={on}
                aria-disabled={!v?.canVote || !sent}
                onClick={() => choose(i)}
              >
                {results && <i class="pc-fill" style={{ transform: `scaleX(${o.pct / 100})` }} />}
                <span class={`pc-mark${body.multi ? ' sq' : ''}${on ? ' on' : ''}`} aria-hidden="true" />
                <span class="pc-text">
                  <bdi>{o.text}</bdi>
                </span>
                {results && (
                  <span class="pc-pct">
                    {o.count > 0 && (
                      <span class="pc-ppl" aria-label={cs('pollVoters', { names: o.voters.map((u) => person(msg.chatId, u).name).join(', ') })}>
                        {o.voters.slice(0, 3).map((u) => {
                          const p = person(msg.chatId, u);
                          return (
                            <span key={u} title={p.name}>
                              <Avatar id={u} name={p.name} size={16} {...(p.src ? { src: p.src } : {})} />
                            </span>
                          );
                        })}
                      </span>
                    )}
                    <span>{o.pct}%</span>
                  </span>
                )}
              </button>
            </li>
          );
        })}
      </ul>
      <div class="pc-foot">
        <span class="pc-n" aria-live="polite">
          {total === 0 ? cs('pollVotes0') : total === 1 ? cs('pollVotes1') : cs('pollVotes', { n: total })}
        </span>
        {body.multi && !voted && !v?.closed && v?.canVote && (
          <button type="button" class="btn primary small" disabled={!sel.length || !sent} onClick={() => void run((s) => s.vote(msg.chatId, msg, sel))}>
            {cs('pollVote')}
          </button>
        )}
        {voted && !v?.closed && (
          <button type="button" class="pc-link" onClick={() => void run((s) => s.vote(msg.chatId, msg, []))}>
            {cs('pollTake')}
          </button>
        )}
        {v?.canEnd && sent && !confirm && (
          <button type="button" class="pc-link danger" onClick={() => setConfirm(true)}>
            {cs('pollClose')}
          </button>
        )}
      </div>
      {confirm && (
        <div class="pc-ask" role="alertdialog" aria-label={cs('pollClose')}>
          <span>{cs('pollCloseAsk')}</span>
          <div>
            <button type="button" class="btn danger small" onClick={() => void run((s) => s.endPoll(msg.chatId, msg)).then(() => setConfirm(false))}>
              {cs('pollClose')}
            </button>
            <button type="button" class="btn secondary small" onClick={() => setConfirm(false)}>
              {cs('keep')}
            </button>
          </div>
        </div>
      )}
      {v?.failed && (
        <button type="button" class="tc-retry" onClick={() => void import('../sync').then((s) => s.retry(msg.chatId))}>
          {cs('notSent')}
        </button>
      )}
    </div>
  );
}
