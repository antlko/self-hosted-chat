/** Deterministic synthetic chat corpus: mixed en/ru/uk, Zipfian words, short chat-like messages, emoji, numbers, typos, names. */
export function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const SYL = {
  en: { on: ['b', 'c', 'd', 'f', 'g', 'h', 'j', 'k', 'l', 'm', 'n', 'p', 'r', 's', 't', 'w', 'v', 'st', 'tr', 'ch', 'sh', 'th', 'pl', 'br', 'cl', 'gr', ''], v: ['a', 'e', 'i', 'o', 'u', 'ea', 'oo', 'ou', 'ai', 'ee'], co: ['', '', 'n', 't', 's', 'r', 'l', 'd', 'ng', 'st', 'nd', 'ck', 'm', 'ck'] },
  ru: { on: ['б', 'в', 'г', 'д', 'ж', 'з', 'к', 'л', 'м', 'н', 'п', 'р', 'с', 'т', 'ф', 'х', 'ц', 'ч', 'ш', 'ст', 'пр', 'тр', 'вы', 'по', 'на', ''], v: ['а', 'е', 'ё', 'и', 'о', 'у', 'ы', 'э', 'ю', 'я'], co: ['', '', 'н', 'т', 'с', 'р', 'л', 'м', 'к', 'й', 'ть', 'ся', 'ст'] },
  uk: { on: ['б', 'в', 'г', 'ґ', 'д', 'ж', 'з', 'к', 'л', 'м', 'н', 'п', 'р', 'с', 'т', 'ф', 'х', 'ц', 'ч', 'ш', 'щ', 'ст', 'пр', 'тр', 'по', ''], v: ['а', 'е', 'є', 'и', 'і', 'ї', 'о', 'у', 'ю', 'я'], co: ['', '', 'н', 'т', 'с', 'р', 'л', 'м', 'к', 'й', 'ть', 'ся', 'ш'] },
} as const;
type Lang = keyof typeof SYL;

function makeWord(r: () => number, lang: Lang, minSyl = 1, maxSyl = 4): string {
  const s = SYL[lang];
  const n = minSyl + Math.floor(r() * r() * (maxSyl - minSyl + 1) * 1.6);
  let w = '';
  for (let i = 0; i < n; i++) w += s.on[Math.floor(r() * s.on.length)]! + s.v[Math.floor(r() * s.v.length)]! + (i === n - 1 ? s.co[Math.floor(r() * s.co.length)]! : r() < 0.15 ? s.co[Math.floor(r() * s.co.length)]! : '');
  return w || s.v[0]!;
}

export interface CorpusOpts {
  seed?: number;
  /** Distinct "dictionary" words per language (default 45k). */
  vocabPerLang?: number;
  chats?: number;
}

export class Corpus {
  readonly vocab: Record<Lang, string[]>;
  private r: () => number;
  private cum: number[];
  /** per chat primary language weights */
  private chatLang: Lang[];
  readonly chats: number;
  private rare = 0;
  constructor(o: CorpusOpts = {}) {
    this.r = mulberry32(o.seed ?? 42);
    const per = o.vocabPerLang ?? 45000;
    this.vocab = { en: [], ru: [], uk: [] };
    for (const l of ['en', 'ru', 'uk'] as Lang[]) {
      const seen = new Set<string>();
      while (seen.size < per) seen.add(makeWord(this.r, l));
      this.vocab[l] = [...seen];
    }
    // Zipf s=1.0 over rank
    const cum: number[] = [];
    let acc = 0;
    for (let i = 1; i <= per; i++) cum.push((acc += 1 / Math.pow(i, 1.0)));
    this.cum = cum.map((x) => x / acc);
    this.chats = o.chats ?? 200;
    this.chatLang = Array.from({ length: this.chats }, (_, i) => (i % 5 < 2 ? 'en' : i % 5 < 4 ? 'ru' : 'uk'));
  }
  private zipf(): number {
    const x = this.r();
    let lo = 0;
    let hi = this.cum.length - 1;
    while (lo < hi) {
      const m = (lo + hi) >> 1;
      if (this.cum[m]! < x) lo = m + 1;
      else hi = m;
    }
    return lo;
  }
  /** One chat-like message (5-6 words on average, long tail up to ~30). */
  message(chat: number): string {
    const r = this.r;
    const lang: Lang = r() < 0.75 ? this.chatLang[chat % this.chats]! : (['en', 'ru', 'uk'] as Lang[])[Math.floor(r() * 3)]!;
    const len = Math.min(40, 1 + Math.floor(-Math.log(1 - r()) * 5.2));
    const out: string[] = [];
    for (let i = 0; i < len; i++) {
      const x = r();
      if (x < 0.03) out.push(this.rareToken(lang));
      else if (x < 0.045) out.push(String(Math.floor(r() * 100000)));
      else if (x < 0.055) out.push(['😀', '😂', '❤️', '👍', '🙏', '🔥', '😭'][Math.floor(r() * 7)]!);
      else {
        let w = this.vocab[lang][this.zipf()]!;
        if (r() < 0.02 && w.length > 3) w = w.slice(0, 2) + w.slice(3); // typo
        if (r() < 0.12) w = w[0]!.toUpperCase() + w.slice(1);
        out.push(w);
      }
    }
    let s = out.join(' ');
    if (r() < 0.2) s += ['.', '!', '?', '...'][Math.floor(r() * 4)];
    return s;
  }
  private rareToken(lang: Lang): string {
    // names, handles, typos: effectively unique-ish tokens
    this.rare++;
    return makeWord(this.r, lang, 2, 5) + (this.r() < 0.3 ? this.rare.toString(36) : '');
  }
  /** Random query taken from the corpus statistics: 1-3 words, last one truncated like typing. */
  queries(n: number): { text: string; kind: string }[] {
    const r = this.r;
    const out: { text: string; kind: string }[] = [];
    for (let i = 0; i < n; i++) {
      const lang: Lang = (['en', 'ru', 'uk'] as Lang[])[Math.floor(r() * 3)]!;
      const kind = ['word', 'prefix', 'two', 'prefix2', 'typo', 'rare'][i % 6]!;
      const w = () => this.vocab[lang][Math.min(this.cum.length - 1, Math.floor(Math.pow(r(), 2) * 20000))]!;
      let text: string;
      if (kind === 'word') text = w() + ' ';
      else if (kind === 'prefix') {
        const x = w();
        text = x.slice(0, Math.max(2, Math.min(x.length, 2 + Math.floor(r() * 3))));
      } else if (kind === 'two') text = `${w()} ${w()} `;
      else if (kind === 'prefix2') {
        const x = w();
        text = `${w()} ${x.slice(0, Math.max(2, Math.ceil(x.length / 2)))}`;
      } else if (kind === 'typo') {
        const x = w().padEnd(6, 'а');
        text = x.slice(0, 2) + x.slice(3) + ' ';
      } else text = w() + ' ';
      out.push({ text, kind });
    }
    return out;
  }
}
