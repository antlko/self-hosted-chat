// Regenerates src/features/colors/colors.css from palette.ts:  node scripts/gen-colors-css.mjs src/features/colors/palette.ts src/features/colors/colors.css
import fs from 'fs';
const src=fs.readFileSync(process.argv[2],'utf8');
const re=/id: '(\w+)', avatar: \['(#\w+)', '(#\w+)'\], light: \{ accent: '(#\w+)', bubble: '(#\w+)', row: '(#\w+)', list: '(#\w+)' \}, dark: \{ accent: '(#\w+)', bubble: '(#\w+)', row: '(#\w+)', list: '(#\w+)' \}/g;
let m,out=`/* Colour palette tokens (ADR-016). GENERATED values: palette.ts is the source and palette.test.ts fails when this file drifts.
   light-dark() picks the value of the current theme (color-scheme is set by base.css for light, dark and "system"); a browser without it keeps
   the neutral colours. Local only: the attributes are set from this device's sealed preferences, nothing here is ever sent. */
@supports (color: light-dark(#000, #fff)) {
`;
while((m=re.exec(src))){const [,id,,,al,bl,rl,ll,ad,bd,rd,ld]=m;
out+=`  [data-cc='${id}'],\n  [data-cc-list='${id}'] {\n    --cc-accent: light-dark(${al}, ${ad});\n    --cc-bubble: light-dark(${bl}, ${bd});\n    --cc-row: light-dark(${rl}, ${rd});\n    --cc-list: light-dark(${ll}, ${ld});\n  }\n`;}
out+=`  /* secondary text a little stronger inside tinted areas (AA on every tint) */
  [data-cc],
  [data-cc-list] {
    --cc-text-2: light-dark(#4f5b66, #b4c3d1);
    --cc-accent-fg: light-dark(#ffffff, #07121d);
  }
  /* the chat for me: outgoing bubbles, accents, header */
  .chatview[data-cc] {
    --bubble-out: var(--cc-bubble);
    --accent: var(--cc-accent);
    --accent-fg: var(--cc-accent-fg);
    --accent-soft: color-mix(in srgb, var(--cc-accent) 14%, transparent);
    --accent-flash: color-mix(in srgb, var(--cc-accent) 45%, transparent);
    --text-2: var(--cc-text-2);
  }
  .chatview[data-cc] .chat-bar {
    background: color-mix(in srgb, var(--cc-accent) 9%, var(--panel));
  }
  /* the chat's row in the list */
  .row[data-cc]:not(.selected) {
    background: var(--cc-row);
    --text-2: var(--cc-text-2);
  }
  @media (hover: hover) {
    .row[data-cc]:hover:not(.selected) {
      background: color-mix(in srgb, var(--cc-accent) 12%, var(--cc-row));
    }
  }
  /* the whole chat-list panel */
  .chatlist[data-cc-list] {
    background: var(--cc-list);
    --text-2: var(--cc-text-2);
  }
  .chatlist[data-cc-list] > .bar {
    background: var(--cc-list);
  }
}

/* swatches of the pickers (every preset shows its own accent, never user-defined) */
.cc-grid {
  display: flex;
  flex-wrap: wrap;
  gap: 10px;
  padding: 4px 16px 12px;
}
.cc-sw {
  inline-size: 40px;
  block-size: 40px;
  border-radius: 50%;
  border: 2px solid transparent;
  padding: 0;
  display: grid;
  place-items: center;
  background: var(--cc-sw, var(--bg));
  color: #fff;
  box-shadow: inset 0 0 0 1px rgba(128, 128, 128, 0.35);
  transition: transform var(--dur-fast) var(--ease-pop);
}
.cc-sw:active {
  transform: scale(0.94);
}
.cc-sw[aria-checked='true'] {
  border-color: var(--text);
  box-shadow: inset 0 0 0 3px var(--panel);
}
.cc-sw:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: 2px;
}
.cc-sw-none {
  color: var(--text-2);
  font-size: 18px;
  background: var(--panel);
  box-shadow: inset 0 0 0 1px var(--text-2);
}
.cc-hint {
  margin: 0;
  padding: 0 16px 12px;
  font-size: 13px;
}
.cc-sw[data-cc] {
  --cc-sw: linear-gradient(135deg, var(--cc-accent), var(--cc-row));
}
@media (prefers-reduced-motion: reduce) {
  .cc-sw {
    transition: none;
  }
}
`;
fs.writeFileSync(process.argv[3],out);
