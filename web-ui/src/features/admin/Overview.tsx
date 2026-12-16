import type { ComponentChildren } from 'preact';
import { useEffect, useRef, useState } from 'preact/hooks';
import { Group, Segmented } from '../settings/ui';
import { api, type Sample, type Stats } from './api';
import { bytes, dateTime, duration, num, pct } from './format';
import { Spark } from './Spark';
import { ad, type AdKey } from './strings';

const POLL_MS = 5000;

/** Polls GET /api/admin/stats every 5 s, only while the page is visible (a hidden tab does not poll; it refreshes at once when shown again). */
export function useStats(pollMs = POLL_MS): { stats: Stats | null; failed: boolean; retry: () => void } {
  const [stats, setStats] = useState<Stats | null>(null);
  const [failed, setFailed] = useState(false);
  const retryRef = useRef<() => void>(() => undefined);
  useEffect(() => {
    let live = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let ctl: AbortController | undefined;
    const visible = () => typeof document === 'undefined' || document.visibilityState !== 'hidden';
    const load = async () => {
      clearTimeout(timer);
      if (!live || !visible()) return;
      ctl?.abort();
      ctl = new AbortController();
      try {
        const s = await api<Stats>('GET', '/api/admin/stats', undefined, ctl.signal);
        if (!live) return;
        setStats(s);
        setFailed(false);
      } catch (e) {
        if (!live || (e as { name?: string }).name === 'AbortError') return;
        setFailed(true);
      }
      if (live) timer = setTimeout(() => void load(), pollMs);
    };
    const onVis = () => {
      if (visible()) void load();
      else {
        clearTimeout(timer);
        ctl?.abort();
      }
    };
    retryRef.current = () => void load();
    document.addEventListener('visibilitychange', onVis);
    void load();
    return () => {
      live = false;
      clearTimeout(timer);
      ctl?.abort();
      document.removeEventListener('visibilitychange', onVis);
    };
  }, [pollMs]);
  return { stats, failed, retry: () => retryRef.current() };
}

type Range = '60' | '24';

function KV({ label, value, sub }: { label: ComponentChildren; value: ComponentChildren; sub?: ComponentChildren }) {
  return (
    <div class="ad-kv">
      <span class="ad-kv-l">
        {label}
        {sub && <span class="ad-kv-sub">{sub}</span>}
      </span>
      <b class="ad-kv-v">{value}</b>
    </div>
  );
}

function StatTile({ label, value, sub, spark, tone }: { label: string; value: string; sub?: string; spark?: { values: number[]; tone?: 'accent' | 'ok' | 'warn' }; tone?: string }) {
  return (
    <div class="ad-tile" data-tone={tone}>
      <span class="ad-tile-l">{label}</span>
      <b class="ad-tile-v">{value}</b>
      {sub && <span class="ad-tile-sub">{sub}</span>}
      {spark && <Spark values={spark.values} tone={spark.tone} label={`${label}: ${value}`} />}
    </div>
  );
}

const ratio = (a: number, b: number): string => (b > 0 ? pct((a / b) * 100) : ad('na'));

export function Overview() {
  const { stats: s, failed, retry } = useStats();
  const [range, setRange] = useState<Range>('60');
  if (!s) {
    return failed ? (
      <div class="ad-state" role="alert">
        <p>{ad('failed')}</p>
        <button type="button" class="btn secondary" onClick={retry}>
          {ad('retry')}
        </button>
      </div>
    ) : (
      <p class="ad-state muted" role="status">
        {ad('loading')}
      </p>
    );
  }
  const pts: Sample[] = range === '60' ? s.series.minutes : s.series.hours;
  const col = (f: (x: Sample) => number) => pts.map(f);
  const bucket = range === '60' ? 1 : 60; // a sample covers one minute, an hour bucket 60
  const perMin = (f: (x: Sample) => number) => pts.map((x) => f(x) / bucket);
  const c = s.counts;
  const r = s.rates;
  const t = s.traffic;
  const memNow = s.process.rssBytes ?? s.process.heapBytes;
  const diskUsed = s.storage.diskTotal > 0 ? ((s.storage.diskTotal - s.storage.diskFree) / s.storage.diskTotal) * 100 : 0;
  const ret = s.retention;
  const rowsTraffic: [AdKey, number, number, number][] = [
    ['msgsRelayed', r.minute.messages, r.hour.messages, r.day.messages],
    ['restReq', r.minute.requests, r.hour.requests, r.day.requests],
    ['err4', r.minute.resp4xx, r.hour.resp4xx, r.day.resp4xx],
    ['err5', r.minute.resp5xx, r.hour.resp5xx, r.day.resp5xx],
    ['failedLogins', r.minute.failedLogins, r.hour.failedLogins, r.day.failedLogins],
    ['rateLimited', r.minute.rateLimited, r.hour.rateLimited, r.day.rateLimited],
  ];
  return (
    <div class="ad-over">
      {failed && (
        <p class="ad-stale" role="status">
          {ad('stale')}{' '}
          <button type="button" class="btn text small" onClick={retry}>
            {ad('retry')}
          </button>
        </p>
      )}
      <div class="ad-range">
        <Segmented<Range> value={range} label={ad('range')} options={[{ id: '60', text: ad('r60') }, { id: '24', text: ad('r24') }]} onPick={setRange} />
      </div>
      {pts.length < 2 && <p class="ad-note">{ad('collecting')}</p>}
      <div class="ad-tiles">
        <StatTile label={ad('online')} value={num(s.online.connections)} sub={ad('onlineSub', { n: num(s.online.users) })} spark={{ values: col((x) => x.online), tone: 'ok' }} />
        <StatTile label={ad('msgs')} value={num(r.minute.messages)} spark={{ values: perMin((x) => x.d.messages) }} />
        <StatTile label={ad('requests')} value={num(r.minute.requests)} spark={{ values: perMin((x) => x.d.requests) }} />
        <StatTile label={ad('cpu')} value={pct(s.process.cpuPct)} sub={s.host.load ? `${ad('load')}: ${s.host.load.map((v) => v.toFixed(2)).join(' ')}` : `${s.host.cpus} CPU`} spark={{ values: col((x) => x.cpuPct), tone: s.process.cpuPct > 80 ? 'warn' : 'accent' }} />
        <StatTile label={ad('memory')} value={bytes(memNow)} sub={`${ad('heap')}: ${bytes(s.process.heapBytes)}`} spark={{ values: col((x) => x.heapBytes) }} />
        <StatTile label={ad('goroutines')} value={num(s.process.goroutines)} spark={{ values: col((x) => x.goroutines) }} />
      </div>

      <Group head={ad('traffic')} i={1}>
        <div class="ad-grid ad-grid-h" role="row">
          <span />
          <span>{ad('perMin')}</span>
          <span>{ad('perHour')}</span>
          <span>{ad('perDay')}</span>
        </div>
        {rowsTraffic.map(([k, a, b, d]) => (
          <div key={k} class="ad-grid">
            <span class="ad-kv-l">{ad(k)}</span>
            <b>{num(a)}</b>
            <b>{num(b)}</b>
            <b>{num(d)}</b>
          </div>
        ))}
      </Group>
      <Group head={ad('totalsHead')} i={2} foot={ad('resetNote')}>
        <KV label={ad('msgsRelayed')} value={num(t.messages)} />
        <KV label={ad('dmsRelayed')} value={num(t.dms)} />
        <KV label={ad('restReq')} value={num(t.requests)} sub={`4xx ${ratio(t.resp4xx, t.requests)} · 5xx ${ratio(t.resp5xx, t.requests)}`} />
        <KV label={ad('wsIn')} value={bytes(t.wsBytesIn)} />
        <KV label={ad('wsOut')} value={bytes(t.wsBytesOut)} />
        <KV label={ad('httpIn')} value={bytes(t.httpBytesIn)} />
        <KV label={ad('httpOut')} value={bytes(t.httpBytesOut)} />
        <KV label={ad('wsConnects')} value={num(t.wsConnects)} />
        <KV label={ad('registrations')} value={num(t.registrations)} />
        <KV label={ad('failedLogins')} value={num(t.failedLogins)} />
        <KV label={ad('rateLimited')} value={num(t.rateLimited)} />
      </Group>

      <Group head={ad('accounts')} i={3}>
        <KV label={ad('usersTotal')} value={num(c.total)} />
        <KV label={ad('usersActive')} value={num(c.active)} />
        <KV label={ad('usersDisabled')} value={num(c.disabled)} />
        <KV label={ad('usersDeleted')} value={num(c.deleted)} />
        <KV label={ad('admins')} value={num(c.admins)} />
        <KV label={ad('seenToday')} value={num(c.seenToday)} />
        <KV label={ad('seenWeek')} value={num(c.seenWeek)} />
        <KV label={ad('newWeek')} value={num(c.newWeek)} />
      </Group>

      <Group head={ad('storage')} i={4}>
        <KV label={ad('dbSize')} value={bytes(s.db.sizeBytes)} />
        <KV label={ad('media')} value={ad('mediaVal', { size: bytes(s.storage.mediaBytes), n: num(s.storage.mediaFiles) })} />
        {s.storage.diskTotal > 0 && (
          <div class="ad-disk">
            <KV label={ad('disk')} value={ad('diskVal', { free: bytes(s.storage.diskFree), total: bytes(s.storage.diskTotal) })} />
            <div class="ad-bar" role="progressbar" aria-label={ad('disk')} aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(diskUsed)}>
              <i style={`inline-size:${diskUsed.toFixed(1)}%`} class={diskUsed > 90 ? 'warn' : ''} />
            </div>
          </div>
        )}
        <KV label={ad('msgStored')} value={num(c.messagesStored)} />
        <KV label={ad('chats')} value={num(c.chats)} />
        <KV label={ad('dbPool')} value={`${s.db.poolInUse} / ${s.db.poolMax}`} />
        <KV label={ad('dbPing')} value={`${s.db.pingMs} ms`} />
      </Group>

      <Group head={ad('queues')} i={5}>
        <KV label={ad('queued')} value={num(c.queuedToDevice)} />
        <KV label={ad('push')} value={num(c.pushSubscriptions)} />
        <KV label={ad('sessions')} value={num(c.sessions)} />
        <KV label={ad('invReg')} value={num(c.invitesRegistration)} />
        <KV label={ad('invChat')} value={num(c.invitesChat)} />
      </Group>

      <Group head={ad('system')} i={6}>
        <KV label={ad('version')} value={s.build.version} />
        {s.build.web && <KV label={ad('web')} value={s.build.web.slice(0, 12)} />}
        <KV label={ad('runtime')} value={`${s.build.go} ${s.build.os}/${s.build.arch}`} />
        <KV label={ad('uptime')} value={duration(s.uptimeSec)} sub={ad('since', { t: dateTime(s.startedAt) })} />
        {s.process.rssBytes !== undefined && <KV label={ad('rss')} value={bytes(s.process.rssBytes)} />}
        {s.host.memTotal !== undefined && <KV label={ad('hostMem')} value={ad('diskVal', { free: bytes(s.host.memAvailable ?? 0), total: bytes(s.host.memTotal) })} />}
        <KV
          label={ad('retention')}
          value={ret.lastRunAt ? (ret.ok ? ad('retentionVal', { t: dateTime(ret.lastRunAt), m: num(ret.messages ?? 0), c: num(ret.chats ?? 0) }) : ad('retentionFail', { t: dateTime(ret.lastRunAt) })) : ad('retentionNever')}
        />
        <KV label={ad('calls')} value={ad(`callMode_${s.calls.mode}` as AdKey)} />
      </Group>
    </div>
  );
}
