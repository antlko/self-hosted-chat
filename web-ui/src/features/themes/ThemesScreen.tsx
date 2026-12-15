import type { ComponentChildren } from 'preact';
import { chooseCustom, chooseTheme, customThemes, theme } from '../../app/prefs';
import { Screen } from '../../ui/Screen';
import { Group } from '../settings/ui';
import '../settings/settings.css';
import { BASE_PREVIEW, DEFAULT_CUSTOM, PREVIEW_VARS, themeVars, type Kind, type Theme } from './palettes';
import { th, type ThKey } from './strings';
import './themes.css';

const LIGHTS: Theme[] = ['light', 'paper', 'mint', 'custom-light'];
const DARKS: Theme[] = ['dark', 'ocean', 'plum', 'custom-dark'];
const HUES = [0, 25, 45, 85, 140, 165, 188, 205, 225, 250, 275, 330] as const;

/** The variables a preview card draws with (never the live ones: each card shows ITS theme). */
function previewVars(id: Theme, custom = customThemes.value): Record<string, string> {
  if (id === 'light' || id === 'dark') return BASE_PREVIEW[id];
  const v = themeVars(id, custom);
  return v ? Object.fromEntries(PREVIEW_VARS.map((k) => [k, v[k]])) : BASE_PREVIEW.light;
}
const styleOf = (v: Record<string, string>): string => PREVIEW_VARS.map((k) => `${k.replace('--', '--p-')}:${v[k]}`).join(';');

/** A small chat: header, an incoming and an outgoing bubble, the accent button. */
function Mock({ vars }: { vars: Record<string, string> }) {
  return (
    <span class="th-mock" style={styleOf(vars)} aria-hidden="true">
      <span class="th-bar">
        <i class="th-dot" />
        <i class="th-ln th-ln-s" />
      </span>
      <span class="th-body">
        <span class="th-b th-in">
          <i class="th-ln" />
          <i class="th-ln th-ln-s" />
        </span>
        <span class="th-b th-out">
          <i class="th-ln" />
        </span>
        <i class="th-fab" />
      </span>
    </span>
  );
}

function Card({ id }: { id: Theme }) {
  const on = theme.value === id;
  return (
    <button type="button" role="radio" aria-checked={on} class={`th-card${on ? ' on' : ''}`} data-theme-id={id} onClick={() => chooseTheme(id)}>
      {id === 'system' ? (
        <span class="th-split" aria-hidden="true">
          <Mock vars={previewVars('light')} />
          <span class="th-half">
            <Mock vars={previewVars('dark')} />
          </span>
        </span>
      ) : (
        <Mock vars={previewVars(id)} />
      )}
      <span class="th-name">{th(id as ThKey)}</span>
      {id === 'system' && <span class="th-sub">{th('systemSub')}</span>}
    </button>
  );
}

const hueCss = (h: number): string => `hsl(${h} 70% 50%)`;

function Editor({ kind }: { kind: Kind }) {
  const c = customThemes.value[kind];
  const set = (p: Partial<typeof c>): void => chooseCustom(kind, { ...c, ...p });
  const hueName = (h: number): string => th(`h${h}` as ThKey);
  return (
    <div class="th-editor sg-pad" data-testid={`th-editor-${kind}`}>
      <h4 class="section">{th('accent')}</h4>
      <div class="th-hues" role="radiogroup" aria-label={th('accent')}>
        {HUES.map((h) => (
          <button key={h} type="button" role="radio" aria-checked={c.h === h} aria-label={hueName(h)} title={hueName(h)} class="th-hue-sw" data-hue={h} style={`--sw:${hueCss(h)}`} onClick={() => set({ h })} />
        ))}
      </div>
      <label class="th-field">
        <span>{th('hue')}</span>
        <input type="range" class="th-range th-hue" min={0} max={359} step={1} value={c.h} aria-label={th('hue')} onInput={(e) => set({ h: Number((e.target as HTMLInputElement).value) })} />
      </label>
      <label class="th-field">
        <span>{th('tint')}</span>
        <input
          type="range"
          class="th-range th-tint"
          min={0}
          max={100}
          step={5}
          value={Math.round(c.t * 100)}
          aria-label={th('tint')}
          style={`--tint-h:${c.h}`}
          onInput={(e) => set({ t: Number((e.target as HTMLInputElement).value) / 100 })}
        />
      </label>
      <div class="th-ends muted" aria-hidden="true">
        <span>{th('tintNone')}</span>
        <span>{th('tintStrong')}</span>
      </div>
      <button type="button" class="btn secondary" data-testid="th-reset" onClick={() => chooseCustom(kind, DEFAULT_CUSTOM[kind])}>
        {th('reset')}
      </button>
    </div>
  );
}

function Section({ head, ids, i, children }: { head: string; ids: Theme[]; i: number; children?: ComponentChildren }) {
  return (
    <Group head={head} i={i}>
      <div class="th-grid sg-pad" role="radiogroup" aria-label={head}>
        {ids.map((id) => (
          <Card key={id} id={id} />
        ))}
      </div>
      {children}
    </Group>
  );
}

/** Settings > Themes: System, Light, Dark, two more of each kind and a custom light / custom dark (ADR-016, update 2026-12-15). */
export function ThemesScreen() {
  const cur = theme.value;
  return (
    <Screen title={th('title')} back="/settings">
      <div class="settings th-page">
        <Section head={th('auto')} ids={['system']} i={0} />
        <Section head={th('lights')} ids={LIGHTS} i={1}>
          {cur === 'custom-light' && <Editor kind="light" />}
        </Section>
        <Section head={th('darks')} ids={DARKS} i={2}>
          {cur === 'custom-dark' && <Editor kind="dark" />}
        </Section>
        <p class="sg-foot">{th('hint')}</p>
      </div>
    </Screen>
  );
}
