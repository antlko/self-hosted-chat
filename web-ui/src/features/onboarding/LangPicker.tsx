import { signal } from '@preact/signals';
import { chooseLang } from '../../app/prefs';
import { lsGet } from '../../app/storage';
import { type Lang, LANGS, deviceLang } from '../../i18n';

/** The language names themselves: they must read the same whatever language is active. */
export const LANG_LABELS: Record<Lang, string> = { en: 'English', ru: 'Русский', uk: 'Українська' };

/** Set once the person has tapped a language in this page's lifetime (the saved `lang` covers later page loads). */
const picked = signal(false);

/** First open with no saved language: it is read from the device (navigator.languages) and applied silently; only when none of the
 *  device's languages is supported does the person have to pick one. */
export function needsLangChoice(): boolean {
  return !picked.value && lsGet('lang') === null && deviceLang() === null;
}

/** Language detected from the browser first (and highlighted), then the others. The person still has to tap one. */
export function orderedLangs(detected: Lang): Lang[] {
  return [detected, ...LANGS.filter((l) => l !== detected)];
}

export function LangPicker({ detected = deviceLang() ?? 'en' }: { detected?: Lang }) {
  const pick = (l: Lang) => {
    picked.value = true; // show the next step at once; the dictionary loads in the background
    void chooseLang(l);
  };
  return (
    <main class="onboard">
      <div class="card lang-pick" role="group" aria-label="Language / Язык / Мова">
        {orderedLangs(detected).map((l, i) => (
          <button key={l} type="button" lang={l} class={`btn big ${i === 0 ? 'primary' : 'secondary'}`} onClick={() => pick(l)}>
            {LANG_LABELS[l]}
          </button>
        ))}
      </div>
    </main>
  );
}

/** Test helper: forget the in-page choice. */
export function resetLangPickerForTests(): void {
  picked.value = false;
}
