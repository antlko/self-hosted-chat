import { useEffect, useRef } from 'preact/hooks';
import { chooseLang, chooseTheme, theme, themeKind } from '../../app/prefs';
import { LANGS, currentLang, t } from '../../i18n';
import { LANG_LABELS } from './LangPicker';
import { REPO_URL, SELFHOST_URL } from './links';
import './landing.css';

const Lock = () => (
  <svg viewBox="0 0 24 24" width="1em" height="1em" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false">
    <rect x="5" y="11" width="14" height="9" rx="2.5" />
    <path d="M8 11V8a4 4 0 018 0v3" />
  </svg>
);
const Server = () => (
  <svg viewBox="0 0 24 24" width="1em" height="1em" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false">
    <rect x="3.5" y="4" width="17" height="6.5" rx="2" />
    <rect x="3.5" y="13.5" width="17" height="6.5" rx="2" />
    <path d="M7.5 7.25h.01M7.5 16.75h.01" />
  </svg>
);
const Spark = () => (
  <svg viewBox="0 0 24 24" width="1em" height="1em" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false">
    <path d="M5 12a7 7 0 0114 0v3a2 2 0 01-2 2h-1v-5h3M5 12v3a2 2 0 002 2h1v-5H5M12 19v1.5" />
  </svg>
);

const Git = () => (
  <svg viewBox="0 0 24 24" width="1em" height="1em" fill="currentColor" aria-hidden="true" focusable="false">
    <path d="M12 2a10 10 0 00-3.16 19.49c.5.09.68-.22.68-.48v-1.7c-2.78.6-3.37-1.34-3.37-1.34-.45-1.16-1.11-1.47-1.11-1.47-.91-.62.07-.61.07-.61 1 .07 1.53 1.03 1.53 1.03.9 1.52 2.35 1.08 2.92.83.09-.65.35-1.09.64-1.34-2.22-.25-4.55-1.11-4.55-4.94 0-1.09.39-1.98 1.03-2.68-.1-.25-.45-1.27.1-2.65 0 0 .84-.27 2.75 1.02a9.5 9.5 0 015 0c1.91-1.29 2.75-1.02 2.75-1.02.55 1.38.2 2.4.1 2.65.64.7 1.03 1.59 1.03 2.68 0 3.84-2.34 4.69-4.57 4.94.36.31.68.92.68 1.85v2.74c0 .27.18.58.69.48A10 10 0 0012 2z" />
  </svg>
);

const AVA = ['#e17076', '#6ec9cb', '#7bc862', '#ee7aae', '#65aadd', '#faa774'];

/**
 * Decorative phone that plays three short scenes in a loop (chat, chat list, call). Pure HTML + CSS: transform/opacity keyframes only,
 * no images, no JS per frame. It pauses while off-screen or in a hidden tab, and is a still picture under prefers-reduced-motion.
 */
export function PhoneShowcase() {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = ref.current;
    if (!el || typeof IntersectionObserver === 'undefined') return;
    const io = new IntersectionObserver(([en]) => el.toggleAttribute('data-paused', !en?.isIntersecting));
    io.observe(el);
    const vis = () => el.toggleAttribute('data-hidden', document.hidden);
    document.addEventListener('visibilitychange', vis);
    return () => {
      io.disconnect();
      document.removeEventListener('visibilitychange', vis);
    };
  }, []);
  const rows: [string, string, string, string][] = [
    ['Anna', t('lp.m.l1'), '12:40', '2'],
    ['Team', t('lp.m.l2'), '11:02', ''],
    ['Max', t('lp.m.l3'), '10:15', '1'],
    ['Nora', t('lp.m.l4'), 'Mon', ''],
    ['Leo', t('lp.m.l5'), 'Sun', ''],
    ['Mia', t('lp.m.l6'), 'Sat', ''],
  ];
  return (
    <div class="lp-phone" ref={ref} aria-hidden="true">
      <div class="lp-chip lp-chip-a">
        <Lock /> {t('lp.p1')}
      </div>
      <div class="lp-chip lp-chip-b">
        <Spark /> {t('lp.m.voice')} · 0:12
      </div>
      <div class="lp-frame">
        <div class="lp-notch" />
        <div class="lp-screen">
          {/* scene 1: a conversation */}
          <div class="lp-sc lp-s1">
            <div class="lp-bar">
              <span class="lp-ava" style="--c:#e17076">A</span>
              <span class="lp-bar-t">
                <b>Anna</b>
                <i>{t('lp.m.online')}</i>
              </span>
            </div>
            <div class="lp-msgs">
              <div class="lp-it lp-in" style="--i:0">{t('lp.m.in1')}</div>
              <div class="lp-it lp-out" style="--i:1">{t('lp.m.out1')} ✓✓</div>
              <div class="lp-it lp-in lp-photo" style="--i:2">
                <span />
              </div>
              <div class="lp-it lp-out lp-voice" style="--i:3">
                <em />
                <span>
                  {Array.from({ length: 16 }, (_, k) => (
                    <u key={k} style={`--h:${30 + ((k * 37) % 60)}%`} />
                  ))}
                </span>
                <small>0:12</small>
              </div>
              <div class="lp-it lp-in" style="--i:4">{t('lp.m.in2')}</div>
            </div>
            <div class="lp-comp">
              <span>{t('lp.m.msg')}</span>
              <i />
            </div>
          </div>
          {/* scene 2: the chat list */}
          <div class="lp-sc lp-s2">
            <div class="lp-bar">
              <b class="lp-bar-big">{t('app.name')}</b>
            </div>
            <div class="lp-list">
              {rows.map(([n, m, tm, b], k) => (
                <div class="lp-it lp-row" style={`--i:${k}`} key={n}>
                  <span class="lp-ava" style={`--c:${AVA[k]}`}>
                    {n[0]}
                  </span>
                  <span class="lp-row-t">
                    <b>{n}</b>
                    <i>{m}</i>
                  </span>
                  <span class="lp-row-m">
                    <small>{tm}</small>
                    {b && <em>{b}</em>}
                  </span>
                </div>
              ))}
            </div>
          </div>
          {/* scene 3: a call */}
          <div class="lp-sc lp-s3">
            <div class="lp-call">
              <span class="lp-call-av">
                <span class="lp-ring" />
                <span class="lp-ring" style="animation-delay:-1.2s" />
                <span class="lp-ava lp-call-ava" style="--c:#e17076">
                  A
                </span>
              </span>
              <b>Anna</b>
              <i>{t('lp.m.call')} · 02:41</i>
              <div class="lp-call-btns">
                <span />
                <span />
                <span class="lp-end" />
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}

const Sun = () => (
  <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false">
    <circle cx="12" cy="12" r="4" />
    <path d="M12 3v2M12 19v2M3 12h2M19 12h2M5.6 5.6l1.4 1.4M17 17l1.4 1.4M18.4 5.6L17 7M7 17l-1.4 1.4" />
  </svg>
);
const Moon = () => (
  <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false">
    <path d="M20 14.5A8 8 0 019.5 4 8 8 0 1020 14.5z" />
  </svg>
);

/** Light / dark switch of this page (and of the app after it: the choice is the same saved theme). With "system" the OS decides which one shows as pressed. */
export function ThemeSwitch() {
  const k = themeKind(theme.value);
  const dark = k === 'system' ? typeof matchMedia === 'function' && matchMedia('(prefers-color-scheme: dark)').matches : k === 'dark';
  return (
    <div class="lp-lang lp-theme" role="group">
      <button type="button" aria-pressed={!dark} aria-label={t('settings.theme.light')} title={t('settings.theme.light')} onClick={() => chooseTheme('light')}>
        <Sun />
      </button>
      <button type="button" aria-pressed={dark} aria-label={t('settings.theme.dark')} title={t('settings.theme.dark')} onClick={() => chooseTheme('dark')}>
        <Moon />
      </button>
    </div>
  );
}

/** Language switch: the three names are written in their own language, so they read the same whatever is active. */
export function LangSwitch() {
  const cur = currentLang();
  return (
    <div class="lp-lang" role="group" aria-label="Language / Язык / Мова">
      {LANGS.map((l) => (
        <button key={l} type="button" lang={l} aria-pressed={l === cur} aria-label={LANG_LABELS[l]} title={LANG_LABELS[l]} onClick={() => void chooseLang(l)}>
          {l.toUpperCase()}
        </button>
      ))}
    </div>
  );
}

/** Faded "host it yourself" button: for people who have no invitation (or the server is closed). Opens the instructions in a new tab. */
export function SelfHostLink({ class: cls = '' }: { class?: string }) {
  return (
    <a class={`btn secondary lp-selfhost ${cls}`} href={SELFHOST_URL} target="_blank" rel="noopener noreferrer">
      {t('lp.selfhost')}
    </a>
  );
}

/**
 * `registered`: the same page opened from the app menu or at /main by someone who already has an account: the button opens the chat
 * and the "already have an account" links are gone.
 */
export function Landing({ onStart, busy, err, onRestore, onMove, registered = false }: { onStart: () => void; busy: boolean; err: string | null; onRestore?: () => void; onMove?: () => void; registered?: boolean }) {
  return (
    <main class="landing">
      <header class="lp-top">
        <span class="lp-brand">
          <img src="/icons/icon-192.png" alt="" width="32" height="32" decoding="async" />
          {t('app.name')}
        </span>
        <div class="lp-tools">
          <ThemeSwitch />
          <LangSwitch />
        </div>
      </header>
      <section class="lp-hero">
        <div class="lp-copy">
          <h1>{t('lp.title')}</h1>
          <p class="lp-sub">{t('lp.sub')}</p>
          <button type="button" class="btn primary big lp-cta" onClick={onStart} disabled={busy}>
            {busy ? t('lp.wait') : registered ? t('lp.openChat') : t('common.start')}
          </button>
          {err && (
            <p class="error lp-err" role="alert">
              {err}
            </p>
          )}
          {!registered && <SelfHostLink />}
          <ul class="lp-points">
            <li>
              <Lock /> {t('lp.p1')}
            </li>
            <li>
              <Server /> {t('lp.p2')}
            </li>
            <li>
              <Spark /> {t('lp.p3')}
            </li>
          </ul>
          {!registered && (
          <p class="lp-have">
            <span>{t('lp.have')}</span>
            <button type="button" class="btn text small" onClick={onRestore}>
              {t('rec.restore.link')}
            </button>
            <button type="button" class="btn text small" onClick={onMove}>
              {t('move.fromOther')}
            </button>
          </p>
          )}
        </div>
        <PhoneShowcase />
      </section>
      <footer class="lp-foot">
        <span>{t('lp.foot')}</span>
        <a href={REPO_URL} target="_blank" rel="noopener noreferrer">
          <Git /> GitHub
        </a>
      </footer>
    </main>
  );
}
