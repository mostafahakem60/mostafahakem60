// Draws every profile card twice (light + dark) into profile/cards/ and
// writes README.md. Everything is squares: rounded rects on a 1280-wide
// canvas, half cards at 630. Each SVG carries its own subset font and its
// own CSS keyframes, because GitHub loads these as plain <img>.
//
// Motion system (from the motion-design skill): personality = playful but
// restrained; signature easing = cubic-bezier(.16,1,.3,1) in, ease-in out;
// duration palette = ~1.4s build, ~9s hold, ~0.6s clear per 11-14s loop;
// stagger = 12-40ms per cell (micro cascade) capped near 1.2s per card.
// Entrance overshoots and lands; exit accelerates away. Resting state is the
// finished card, so prefers-reduced-motion simply stops the loop.
import { readFile, writeFile, mkdir, access } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';
import subsetFont from 'subset-font';
import * as simpleIcons from 'simple-icons';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(HERE, '..');
const CARDS = path.join(HERE, 'cards');
const FONT = path.join(HERE, 'fonts', 'JetBrainsMono-Regular.ttf');

const HALF = 630;
const FULL = 1280;

// ---------------------------------------------------------------- palette

const THEMES = {
  light: {
    bg: '#FBF3EC',
    border: '#EAD3CC',
    text: '#1E0B0C',
    muted: '#7A5E5A',
    panel: '#F7ECE5',
    shades: ['#F1E2DD', '#F7C6BF', '#F08A80', '#E1141A', '#9A0B10'],
    portrait: ['#F1E2DD', '#F7C6BF', '#F3A79F', '#F08A80', '#E1141A', '#B70E14', '#9A0B10'],
    glint: '#F08A80',
  },
  dark: {
    bg: '#140A0B',
    border: '#2E1A1C',
    text: '#FBF3EC',
    muted: '#A98F8B',
    panel: '#1C0F10',
    shades: ['#24100F', '#5A0D12', '#9A1218', '#E1141A', '#FF5A5E'],
    portrait: ['#24100F', '#5A0D12', '#7A1015', '#9A1218', '#C41419', '#E1141A', '#FF5A5E'],
    glint: '#FF5A5E',
  },
};

// ---------------------------------------------------------------- helpers

const r2 = (n) => Math.round(n * 100) / 100;
const esc = (s) =>
  String(s)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
const MONO = 0.6;
const textW = (s, size) => s.length * size * MONO;
const delays = (list) => ` style="animation-delay:${[].concat(list).join('ms,')}ms"`;

function hash7(str) {
  let h = 2166136261 >>> 0;
  for (const ch of str) {
    h ^= ch.codePointAt(0);
    h = Math.imul(h, 16777619) >>> 0;
  }
  return h.toString(16).padStart(8, '0').slice(0, 7);
}

function rng(seed) {
  let s = 2166136261 >>> 0;
  for (const ch of String(seed)) {
    s ^= ch.codePointAt(0);
    s = Math.imul(s, 16777619) >>> 0;
  }
  s ||= 1;
  return () => {
    s ^= s << 13; s >>>= 0;
    s ^= s >>> 17;
    s ^= s << 5; s >>>= 0;
    return s / 4294967296;
  };
}

function sq(x, y, size, fill, opts = {}) {
  const { rx = 2, cls = '', delay = null, opacity = null, stroke = null, sw = 0, h = size } = opts;
  return (
    `<rect x="${r2(x)}" y="${r2(y)}" width="${r2(size)}" height="${r2(h)}" rx="${r2(rx)}"` +
    (fill ? ` fill="${fill}"` : '') +
    (stroke ? ` stroke="${stroke}" stroke-width="${sw}"` : '') +
    (opacity !== null ? ` opacity="${opacity}"` : '') +
    (cls ? ` class="${cls}"` : '') +
    (delay !== null ? delays(delay) : '') +
    '/>'
  );
}

function txt(x, y, s, o = {}) {
  const { size = 16, fill, weight = 400, anchor = 'start', opacity = null, ls = 0, cls = '', delay = null } = o;
  return (
    `<text x="${r2(x)}" y="${r2(y)}" font-size="${size}" fill="${fill}"` +
    (weight !== 400 ? ` font-weight="${weight}"` : '') +
    (anchor !== 'start' ? ` text-anchor="${anchor}"` : '') +
    (ls ? ` letter-spacing="${ls}"` : '') +
    (opacity !== null ? ` opacity="${opacity}"` : '') +
    (cls ? ` class="${cls}"` : '') +
    (delay !== null ? delays(delay) : '') +
    `>${esc(s)}</text>`
  );
}

function cut(s, maxW, size) {
  if (textW(s, size) <= maxW) return s;
  const max = Math.max(1, Math.floor(maxW / (size * MONO)) - 1);
  return `${s.slice(0, max)}…`;
}

function wrap(s, size, maxW, maxLines = 2) {
  const perLine = Math.max(8, Math.floor(maxW / (size * MONO)));
  const words = String(s).split(/\s+/);
  const lines = [];
  let line = '';
  for (const word of words) {
    const next = line ? `${line} ${word}` : word;
    if (next.length <= perLine) line = next;
    else {
      if (line) lines.push(line);
      line = word;
    }
  }
  if (line) lines.push(line);
  if (lines.length <= maxLines) return lines;
  const kept = lines.slice(0, maxLines);
  kept[maxLines - 1] = cut(`${kept[maxLines - 1]} ${lines[maxLines]}`, maxW, size);
  return kept;
}

// ---------------------------------------------------------------- font

let fontBuffer;
const fontCache = new Map();

async function fontFace(text) {
  fontBuffer ??= await readFile(FONT);
  const key = [...new Set(text)].sort().join('');
  if (!fontCache.has(key)) {
    const woff2 = await subsetFont(fontBuffer, key, { targetFormat: 'woff2' });
    fontCache.set(key, woff2.toString('base64'));
  }
  return `@font-face{font-family:JBM;src:url(data:font/woff2;base64,${fontCache.get(key)}) format('woff2');font-style:normal;font-weight:400}`;
}

const KEYFRAMES = `
@keyframes pop{0%{opacity:0;transform:scale(.2);animation-timing-function:cubic-bezier(.16,1,.3,1)}7%{opacity:1;transform:scale(1.12);animation-timing-function:cubic-bezier(.175,.885,.32,1.275)}13%{opacity:1;transform:scale(1)}88%{opacity:1;transform:scale(1);animation-timing-function:cubic-bezier(.4,0,1,1)}94%{opacity:0;transform:scale(.62)}100%{opacity:0;transform:scale(.2)}}
@keyframes drop{0%{opacity:0;transform:translateY(-26px);animation-timing-function:cubic-bezier(.16,1,.3,1)}8%{opacity:1;transform:translateY(0)}88%{opacity:1;transform:translateY(0);animation-timing-function:cubic-bezier(.4,0,1,1)}95%,100%{opacity:0;transform:translateY(-26px)}}
@keyframes flip{0%{opacity:0;transform:scaleX(.04);animation-timing-function:cubic-bezier(.16,1,.3,1)}7%{opacity:1;transform:scaleX(1)}88%{opacity:1;transform:scaleX(1);animation-timing-function:cubic-bezier(.4,0,1,1)}95%,100%{opacity:0;transform:scaleX(.04)}}
@keyframes fade{0%{opacity:0;animation-timing-function:cubic-bezier(.2,0,0,1)}8%{opacity:1}88%{opacity:1;animation-timing-function:cubic-bezier(.4,0,1,1)}94%,100%{opacity:0}}
@keyframes row{0%{opacity:0;transform:translateY(14px);animation-timing-function:cubic-bezier(.16,1,.3,1)}8%{opacity:1;transform:translateY(0)}88%{opacity:1;transform:translateY(0);animation-timing-function:cubic-bezier(.4,0,1,1)}95%,100%{opacity:0;transform:translateY(14px)}}`;

function baseCss() {
  return (
    `text{font-family:JBM,ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;white-space:pre}` +
    `.pop,.drop,.flip,.fade,.row,.name{transform-box:fill-box;transform-origin:center}` +
    KEYFRAMES +
    `@media (prefers-reduced-motion:reduce){.pop,.drop,.flip,.fade,.row,.glint,.name,.noise,.sweep,.bar,.note,.line{animation:none!important}}`
  );
}

function animCss(dur) {
  return (
    `.pop{animation:pop ${dur}s linear infinite}` +
    `.drop{animation:drop ${dur}s linear infinite}` +
    `.flip{animation:flip ${dur}s linear infinite}` +
    `.fade{animation:fade ${dur}s linear infinite}` +
    `.row{animation:row ${dur}s linear infinite}`
  );
}

async function card({ w, h, theme, body, css = '', label }) {
  // Subset the font to the characters the card actually draws.
  const text = body.replace(/<[^>]*>/g, '');
  const face = await fontFace(text);
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}" role="img" aria-label="${esc(label)}">` +
    `<style>${face}${baseCss()}${css}</style>` +
    `<rect x="0.5" y="0.5" width="${w - 1}" height="${h - 1}" rx="18" fill="${theme.bg}" stroke="${theme.border}" stroke-width="1"/>` +
    body +
    `</svg>`
  );
}

// ---------------------------------------------------------------- icons

const slug = (s) => String(s).toLowerCase().replace(/[^a-z0-9]/g, '');

const ICONS = (() => {
  const map = new Map();
  for (const [key, value] of Object.entries(simpleIcons)) {
    if (!key.startsWith('si') || !value?.path) continue;
    map.set(slug(value.title ?? key), value);
  }
  return map;
})();

// simple-icons has no mark for these, so they get a hand-drawn 24px line icon.
const LINE_ICONS = {
  mail: 'M3.5 6.5h17v11h-17V6.5zM3.5 6.8l8.5 6 8.5-6',
  reactnative: 'M7.8 2.8h8.4a1.8 1.8 0 0 1 1.8 1.8v14.8a1.8 1.8 0 0 1-1.8 1.8H7.8A1.8 1.8 0 0 1 6 19.4V4.6a1.8 1.8 0 0 1 1.8-1.8zM10.4 18.2h3.2',
  codex: 'M4.4 7.2 9.2 12l-4.8 4.8M12.6 17h7',
};

function icon(name, x, y, size, color) {
  const key = slug(name);
  const found = ICONS.get(key);
  const s = r2(size / 24);
  if (found) {
    return `<g transform="translate(${r2(x)} ${r2(y)}) scale(${s})"><path d="${found.path}" fill="${color}"/></g>`;
  }
  if (LINE_ICONS[key]) {
    return `<g transform="translate(${r2(x)} ${r2(y)}) scale(${s})" fill="none" stroke="${color}" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="${LINE_ICONS[key]}"/></g>`;
  }
  return (
    `<g transform="translate(${r2(x)} ${r2(y)}) scale(${s})" fill="none" stroke="${color}" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">` +
    `<rect x="3" y="3" width="18" height="18" rx="4.5"/></g>` +
    `<g transform="translate(${r2(x)} ${r2(y)}) scale(${s})"><rect x="9.5" y="9.5" width="5" height="5" rx="1" fill="${color}"/></g>`
  );
}

function sampleBadge(theme, x, y) {
  const w = textW('Sample data', 10) + 18;
  return (
    sq(x - w, y - 13, w, theme.panel, { rx: 6, h: 20, stroke: theme.border, sw: 1 }) +
    txt(x - w / 2, y + 1, 'Sample data', { size: 10, fill: theme.muted, anchor: 'middle' })
  );
}

// ---------------------------------------------------------------- photo

// The whole frame, no matting. In this portrait the black knit sweater and the
// black half of the studio wall sit at the same tone (~7/255), so no tone mask
// can separate them — every attempt left a floating head. Toning the full frame
// keeps the composition, and the plate behind it makes the backdrop read as a
// backdrop instead of a hole in the card.
async function portraitLevels(file, cols = 40) {
  const meta = await sharp(file).metadata();
  const rows = Math.max(1, Math.round((cols * meta.height) / meta.width));
  const { data, info } = await sharp(file)
    .resize(cols, rows, { fit: 'cover' })
    .removeAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });

  const w = info.width;
  const h = info.height;
  const ch = info.channels;
  const lum = (x, y) => {
    const i = (y * w + x) * ch;
    return 0.2126 * data[i] + 0.7152 * data[i + 1] + 0.0722 * data[i + 2];
  };

  const all = [];
  for (let y = 0; y < h; y += 1) for (let x = 0; x < w; x += 1) all.push(lum(x, y));
  all.sort((a, b) => a - b);
  const lo = all[Math.floor(all.length * 0.01)];
  const hi = all[Math.floor(all.length * 0.99)];
  const span = Math.max(1, hi - lo);

  const levels = [];
  for (let y = 0; y < h; y += 1) {
    const row = [];
    for (let x = 0; x < w; x += 1) row.push(Math.min(1, Math.max(0, (lum(x, y) - lo) / span)));
    levels.push(row);
  }
  return levels;
}

// ---------------------------------------------------------------- 5x7 font

const PIXEL = {
  A: '01110/10001/10001/11111/10001/10001/10001',
  B: '11110/10001/10001/11110/10001/10001/11110',
  C: '01110/10001/10000/10000/10000/10001/01110',
  D: '11110/10001/10001/10001/10001/10001/11110',
  E: '11111/10000/10000/11110/10000/10000/11111',
  F: '11111/10000/10000/11110/10000/10000/10000',
  G: '01110/10001/10000/10111/10001/10001/01111',
  H: '10001/10001/10001/11111/10001/10001/10001',
  I: '11111/00100/00100/00100/00100/00100/11111',
  J: '00111/00010/00010/00010/00010/10010/01100',
  K: '10001/10010/10100/11000/10100/10010/10001',
  L: '10000/10000/10000/10000/10000/10000/11111',
  M: '10001/11011/10101/10101/10001/10001/10001',
  N: '10001/11001/10101/10011/10001/10001/10001',
  O: '01110/10001/10001/10001/10001/10001/01110',
  P: '11110/10001/10001/11110/10000/10000/10000',
  Q: '01110/10001/10001/10001/10101/10010/01101',
  R: '11110/10001/10001/11110/10100/10010/10001',
  S: '01111/10000/10000/01110/00001/00001/11110',
  T: '11111/00100/00100/00100/00100/00100/00100',
  U: '10001/10001/10001/10001/10001/10001/01110',
  V: '10001/10001/10001/10001/10001/01010/00100',
  W: '10001/10001/10001/10101/10101/11011/10001',
  X: '10001/10001/01010/00100/01010/10001/10001',
  Y: '10001/10001/01010/00100/00100/00100/00100',
  Z: '11111/00001/00010/00100/01000/10000/11111',
  0: '01110/10001/10011/10101/11001/10001/01110',
  1: '00100/01100/00100/00100/00100/00100/01110',
  2: '01110/10001/00001/00010/00100/01000/11111',
  3: '11111/00010/00100/00010/00001/10001/01110',
  4: '00010/00110/01010/10010/11111/00010/00010',
  5: '11111/10000/11110/00001/00001/10001/01110',
  6: '00110/01000/10000/11110/10001/10001/01110',
  7: '11111/00001/00010/00100/01000/01000/01000',
  8: '01110/10001/10001/01110/10001/10001/01110',
  9: '01110/10001/10001/01111/00001/00010/01100',
  ' ': '00000/00000/00000/00000/00000/00000/00000',
  '.': '00000/00000/00000/00000/00000/01100/01100',
  '-': '00000/00000/00000/11111/00000/00000/00000',
  '@': '01110/10001/10111/10101/10111/10000/01110',
  '/': '00001/00010/00010/00100/01000/01000/10000',
  ':': '00000/01100/01100/00000/01100/01100/00000',
  '#': '01010/01010/11111/01010/11111/01010/01010',
  '>': '01000/00100/00010/00001/00010/00100/01000',
  '<': '00010/00100/01000/10000/01000/00100/00010',
  '!': '00100/00100/00100/00100/00100/00000/00100',
  '?': '01110/10001/00001/00010/00100/00000/00100',
  '+': '00000/00100/00100/11111/00100/00100/00000',
  '%': '10001/10010/00100/00100/01000/10001/10001',
};

const glyph = (ch) => (PIXEL[ch.toUpperCase()] ?? PIXEL['?']).split('/');

// ---------------------------------------------------------------- 1. header

function headerCard(theme, cfg, levels) {
  const W = FULL;
  const H = 420;
  const D = 12;
  const cell = 7.8;
  const pad = 1.4;
  const px = 40;
  const py = 15;
  const pcols = levels[0].length;
  const prows = levels.length;

  // One group per column so the build sweeps left to right.
  const portrait = levels[0]
    .map((_, x) =>
      `<g class="pop"${delays(x * 20)}>` +
      levels
        .map((row, y) => {
          const norm = row[x];
          // Dark mode: bright skin glows. Light mode: ink density, so the pale
          // studio wall fades into the plate and the sweater stays near-black.
          const level =
            theme === THEMES.dark
              ? Math.round(Math.pow(norm, 0.85) * 6)
              : Math.round((1 - norm) * 6);
          return sq(px + x * cell, py + y * cell, cell - pad, theme.portrait[level], { rx: 1.7 });
        })
        .join('') +
      `</g>`,
    )
    .join('');

  const plate =
    `<rect x="${px - 8}" y="${py - 8}" width="${pcols * cell + 16}" height="${prows * cell + 16}" rx="12"` +
    ` fill="${theme.panel}" stroke="${theme.border}" stroke-width="1.5"/>`;

  const name = String(cfg.name).slice(0, 8).toUpperCase();
  const cols = name.length * 6 - 1;
  const avail = W - 440 - 40;
  const ncell = Math.min(18, Math.floor(avail / cols));
  const nx = 440;
  const ny = 100;

  const random = rng(`graph:${cfg.username}`);
  let noise = '';
  for (let c = 0; c < cols; c += 1) {
    let cells = '';
    for (let r = 0; r < 7; r += 1) {
      const level = Math.floor(random() * 5);
      cells += sq(nx + c * ncell, ny + r * ncell, ncell - 2.2, theme.shades[level], { rx: 2.2 });
    }
    noise += `<g class="noise" opacity="0"${delays(c * 14)}>${cells}</g>`;
  }

  let letters = '';
  for (let c = 0; c < cols; c += 1) {
    const charIndex = Math.floor(c / 6);
    const glyphCol = c % 6;
    let cells = '';
    if (glyphCol < 5) {
      const rows = glyph(name[charIndex] ?? ' ');
      for (let r = 0; r < 7; r += 1) {
        if (rows[r][glyphCol] !== '1') continue;
        // no fill attribute: the squares inherit the group's fill so the glint can animate it
        cells += sq(nx + c * ncell, ny + r * ncell, ncell - 2.2, null, { rx: 2.2 });
      }
    }
    if (cells) {
      letters += `<g class="name" fill="${theme.shades[4]}"${delays([700 + c * 26, 2500 + c * 26])}>${cells}</g>`;
    }
  }

  const css =
    animCss(D) +
    `.name{animation:pop ${D}s linear infinite,glint ${D}s linear infinite}` +
    `.noise{animation:noise ${D}s linear infinite}` +
    `@keyframes glint{0%,24%{fill:${theme.shades[4]}}29%{fill:${theme.glint}}34%,100%{fill:${theme.shades[4]}}}` +
    `@keyframes noise{0%{opacity:0}4%{opacity:.95}24%{opacity:.95}32%,100%{opacity:0}}`;

  const body =
    plate +
    portrait +
    noise +
    letters +
    txt(440, 288, cut(cfg.role, 780, 22), { size: 22, fill: theme.text, cls: 'fade', delay: 1500 }) +
    txt(440, 322, cfg.location, { size: 17, fill: theme.muted, cls: 'fade', delay: 1650 });

  return {
    name: 'header',
    w: W,
    h: H,
    theme,
    body,
    css,
    label: `${cfg.name} — ${cfg.role}, ${cfg.location}`,
  };
}

// ---------------------------------------------------------------- 2. about

function aboutCard(theme, cfg) {
  const W = FULL;
  const H = 320;
  const D = 11;
  const rows = cfg.about.slice(0, 5);
  const top = 100;
  const step = 56;
  const lineX = 52;
  const firstY = top - 6;
  const lastY = top + (rows.length - 1) * step - 6;
  const len = Math.max(1, lastY - firstY);

  const css =
    animCss(D) +
    `.line{stroke-dasharray:${len};stroke-dashoffset:0;animation:draw ${D}s linear infinite}` +
    `@keyframes draw{0%{stroke-dashoffset:${len};animation-timing-function:cubic-bezier(.16,1,.3,1)}14%{stroke-dashoffset:0}88%{stroke-dashoffset:0;animation-timing-function:cubic-bezier(.4,0,1,1)}94%,100%{stroke-dashoffset:${len}}}`;

  let body = txt(40, 52, 'git log --graph --oneline', { size: 15, fill: theme.muted });
  body += `<line x1="40" y1="70" x2="${W - 40}" y2="70" stroke="${theme.border}" stroke-width="1"/>`;
  body += `<line class="line" x1="${lineX}" y1="${firstY}" x2="${lineX}" y2="${lastY}" stroke="${theme.shades[1]}" stroke-width="2" stroke-linecap="round"/>`;

  rows.forEach((commit, i) => {
    const y = top + i * step;
    const delay = 320 + i * 140;
    const isHead = i === 0;
    const hash = hash7(commit.message);
    const date = commit.date;
    body +=
      `<g class="row"${delays(delay)}>` +
      sq(lineX - 4.5, y - 6 - 4.5, 9, theme.shades[4], { rx: 2 }) +
      txt(76, y, hash, { size: 15, fill: theme.shades[4] }) +
      (isHead ? txt(160, y, '(HEAD -> main)', { size: 14, fill: theme.muted }) : '') +
      txt(310, y, cut(commit.message, 780, 17), { size: 17, fill: theme.text }) +
      txt(W - 40, y, date, { size: 14, fill: theme.muted, anchor: 'end' }) +
      `</g>`;
  });

  return {
    name: 'about',
    w: W,
    h: H,
    theme,
    body,
    css,
    label: 'About — recent work as a git log graph',
  };
}

// ---------------------------------------------------------------- 3. stack

function stackCard(theme, cfg) {
  const W = FULL;
  const D = 12;
  const pad = 36;
  const gap = 12;
  const cols = 8;
  const tileW = (W - pad * 2 - gap * (cols - 1)) / cols;
  const tileH = 112;
  const items = cfg.stack.slice(0, 16);
  const rows = Math.ceil(items.length / cols);
  const H = pad * 2 + rows * tileH + (rows - 1) * gap;

  const css = animCss(D);
  let body = '';
  items.forEach((item, i) => {
    const col = i % cols;
    const row = Math.floor(i / cols);
    const x = pad + col * (tileW + gap);
    const y = pad + row * (tileH + gap);
    const label = cut(item, tileW - 16, 13);
    body +=
      `<g class="flip"${delays(120 + i * 70)}>` +
      sq(x, y, tileW, theme.panel, { rx: 14, h: tileH, stroke: theme.border, sw: 1 }) +
      icon(item, x + (tileW - 26) / 2, y + 24, 26, theme.text) +
      txt(x + tileW / 2, y + 86, label, { size: 13, fill: theme.muted, anchor: 'middle' }) +
      `</g>`;
  });

  return {
    name: 'stack',
    w: W,
    h: H,
    theme,
    body,
    css,
    label: `Stack — ${items.length} tools`,
  };
}

// ---------------------------------------------------------------- 4. stats

function statsCard(theme, data) {
  const W = HALF;
  const H = 320;
  const D = 11;
  const pad = 28;
  const items = [
    { label: 'commits', value: data.commits },
    { label: 'PRs', value: data.pullRequests },
    { label: 'issues', value: data.issues },
    { label: 'stars', value: data.stars },
    { label: 'repos', value: data.repoCount },
  ];
  const max = Math.max(...items.map((i) => i.value));
  const blocks = (v) => (max <= 0 ? 1 : Math.max(1, Math.round((Math.log10(v + 1) / Math.log10(max + 1)) * 9)));
  const colW = (W - pad * 2) / items.length;
  const blockW = 46;
  const blockH = 13;
  const pitch = 17;
  const bottom = 268;

  const css = animCss(D);
  let body = txt(pad, 40, 'GitHub stats · last 12 months', { size: 13, fill: theme.muted });
  if (data.sample) body += sampleBadge(theme, W - pad, 40);

  items.forEach((item, i) => {
    const cx = pad + i * colW + colW / 2;
    const x = cx - blockW / 2;
    const n = blocks(item.value);
    const delay = 200 + i * 80;
    for (let b = 0; b < n; b += 1) {
      body += sq(x, bottom - (b + 1) * pitch, blockW, theme.shades[4], {
        rx: 3,
        h: blockH,
        cls: 'drop',
        delay: delay + b * 45,
      });
    }
    body += txt(cx, bottom - n * pitch - 12, String(item.value), {
      size: 24,
      fill: theme.text,
      weight: 700,
      anchor: 'middle',
      cls: 'fade',
      delay: delay + n * 45 + 120,
    });
    body += txt(cx, bottom + 26, item.label, {
      size: 12,
      fill: theme.muted,
      anchor: 'middle',
      cls: 'fade',
      delay: delay + n * 45 + 120,
    });
  });

  return {
    name: 'stats',
    w: W,
    h: H,
    theme,
    body,
    css,
    label: `Stats — ${items.map((i) => `${i.value} ${i.label}`).join(', ')}`,
  };
}

// ---------------------------------------------------------------- 5. languages

function languagesCard(theme, data) {
  const W = HALF;
  const H = 320;
  const D = 11;
  const pad = 28;
  const total = data.languages.reduce((sum, l) => sum + l.size, 0) || 1;

  const ranked = data.languages.map((l) => ({ ...l, pct: (l.size / total) * 100 }));
  // Only the four non-empty shades read as distinct keys, so the tail folds into "other".
  const top = ranked.slice(0, 4);
  const restPct = ranked.slice(4).reduce((sum, l) => sum + l.pct, 0);
  const legend = restPct > 0.5 ? [...top, { name: 'other', pct: restPct }] : top;

  const legendShade = (i) => (i === legend.length - 1 && restPct > 0.5 ? theme.muted : theme.shades[4 - i]);

  const x0 = pad;
  const y0 = 64;
  const pitch = 24;
  const size = 19.5;

  const css = animCss(D);
  let body = txt(pad, 38, 'Languages · by code size', { size: 13, fill: theme.muted });
  if (data.sample) body += sampleBadge(theme, W - pad, 38);

  // Each square is one percent; squares fill in language order.
  const bounds = [];
  legend.reduce((acc, entry) => {
    const next = acc + entry.pct;
    bounds.push(next);
    return next;
  }, 0);
  const shadeAt = (cellIndex) => {
    const i = bounds.findIndex((limit) => cellIndex < Math.round(limit));
    return legendShade(i < 0 ? legend.length - 1 : i);
  };

  for (let cellIndex = 0; cellIndex < 100; cellIndex += 1) {
    const r = Math.floor(cellIndex / 10);
    const c = cellIndex % 10;
    body += sq(x0 + c * pitch, y0 + r * pitch, size, shadeAt(cellIndex), {
      rx: 3,
      cls: 'pop',
      delay: 260 + cellIndex * 12,
    });
  }

  legend.forEach((entry, i) => {
    const y = 80 + i * 27;
    body += sq(pad + 272, y - 11, 12, legendShade(i), { rx: 2.5 });
    body += txt(pad + 292, y, cut(entry.name, 190, 13), { size: 13, fill: theme.text });
    body += txt(W - pad, y, `${entry.pct.toFixed(1)}%`, { size: 12, fill: theme.muted, anchor: 'end' });
  });

  return {
    name: 'languages',
    w: W,
    h: H,
    theme,
    body,
    css,
    label: `Languages — ${legend.map((l) => `${l.name} ${l.pct.toFixed(1)}%`).join(', ')}`,
  };
}

// ---------------------------------------------------------------- 6. streak

function streakCard(theme, data) {
  const W = FULL;
  const H = 300;
  const D = 14;
  const x0 = 64;
  const y0 = 96;
  const pitch = 16;
  const size = 13.5;
  const weeks = data.calendar.weeks;
  const all = weeks.flat();
  const max = Math.max(1, ...all.map((d) => d.count));
  const level = (c) => (c === 0 ? 0 : Math.min(4, 1 + Math.floor((c / max) * 3.999)));

  const longest = data.streaks.longest;
  const inStreak = (date) => longest.start && longest.end && date >= longest.start && date <= longest.end;
  const streakIndex = new Map();
  if (longest.start) {
    let i = 0;
    for (const day of all) {
      if (inStreak(day.date)) {
        streakIndex.set(day.date, i);
        i += 1;
      }
    }
  }

  const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  const css =
    animCss(D) +
    `.glint{animation:glow ${D}s linear infinite}` +
    `@keyframes glow{0%,20%{stroke:transparent;stroke-width:0;animation-timing-function:cubic-bezier(.2,0,0,1)}27%{stroke:${theme.shades[4]};stroke-width:2.4}35%,100%{stroke:transparent;stroke-width:0}}`;

  let body = txt(44, 40, 'Contributions · last 12 months', { size: 13, fill: theme.muted });
  if (data.sample) body += sampleBadge(theme, W - 44, 40);

  let lastMonth = -1;
  weeks.forEach((week, w) => {
    const first = week[0] ?? week[week.length - 1];
    if (!first) return;
    const m = new Date(`${first.date}T00:00:00Z`).getUTCMonth();
    if (m !== lastMonth) {
      lastMonth = m;
      body += txt(x0 + w * pitch, 84, months[m], { size: 10.5, fill: theme.muted });
    }
  });

  ['Mon', 'Wed', 'Fri'].forEach((label, i) => {
    body += txt(x0 - 10, y0 + (1 + i * 2) * pitch + size / 2 - 2, label, {
      size: 10.5,
      fill: theme.muted,
      anchor: 'end',
    });
  });

  weeks.forEach((week, w) => {
    let cells = '';
    week.forEach((day, d) => {
      const x = x0 + w * pitch;
      const y = y0 + d * pitch;
      const base = level(day.count);
      if (streakIndex.has(day.date)) {
        const glowDelay = 1800 + streakIndex.get(day.date) * 40;
        cells += sq(x, y, size, theme.shades[Math.max(base, 2)], {
          rx: 2.5,
          cls: 'glint',
          delay: glowDelay,
        });
      } else {
        cells += sq(x, y, size, theme.shades[base], { rx: 2.5 });
      }
    });
    body += `<g class="pop"${delays(w * 18)}>${cells}</g>`;
  });

  // contribution scale, so the dead space under the graph explains the shades
  const scaleY = 236;
  body += `<g class="fade"${delays(1100)}>`;
  body += txt(x0, scaleY + 11, 'less', { size: 10.5, fill: theme.muted });
  for (let i = 0; i < 5; i += 1) {
    body += sq(x0 + 34 + i * pitch, scaleY, size, theme.shades[i], { rx: 2.5 });
  }
  body += txt(x0 + 34 + 5 * pitch + 8, scaleY + 11, 'more', { size: 10.5, fill: theme.muted });
  body += `</g>`;

  const stats = [
    { label: 'TOTAL CONTRIBUTIONS', value: String(data.totalContributions), sub: 'in the last year' },    {
      label: 'CURRENT STREAK',
      value: `${data.streaks.current.days} ${data.streaks.current.days === 1 ? 'day' : 'days'}`,
      sub: data.streaks.current.start ? `${data.streaks.current.start} → ${data.streaks.current.end}` : 'no active streak',
    },
    {
      label: 'LONGEST STREAK',
      value: `${longest.days} ${longest.days === 1 ? 'day' : 'days'}`,
      sub: longest.start ? `${longest.start} → ${longest.end}` : 'no streak yet',
    },
  ];

  stats.forEach((stat, i) => {
    const y = 84 + i * 72;
    const delay = 900 + i * 180;
    body += txt(980, y, stat.label, { size: 10.5, fill: theme.muted, ls: 0.6, cls: 'fade', delay });
    body += txt(980, y + 30, stat.value, { size: 27, fill: theme.shades[4], weight: 700, cls: 'fade', delay: delay + 60 });
    body += txt(980, y + 48, stat.sub, { size: 10.5, fill: theme.muted, cls: 'fade', delay: delay + 120 });
  });

  return {
    name: 'streak',
    w: W,
    h: H,
    theme,
    body,
    css,
    label: `Contributions — ${data.totalContributions} total, current streak ${data.streaks.current.days} days, longest ${longest.days} days`,
  };
}

// ---------------------------------------------------------------- 7. projects

function projectsHeadingCard(theme, cfg) {
  const D = 10;
  const css = animCss(D);
  const body =
    txt(40, 74, 'Projects', { size: 26, fill: theme.text, weight: 700, cls: 'fade' }) +
    txt(FULL - 40, 72, `${cfg.projects.length} repositories`, {
      size: 13,
      fill: theme.muted,
      anchor: 'end',
      cls: 'fade',
      delay: 200,
    });
  return {
    name: 'projects',
    w: FULL,
    h: 120,
    theme,
    body,
    css,
    label: `Projects — ${cfg.projects.length} repositories`,
  };
}

function projectCard(theme, project, index) {
  const W = HALF;
  const H = 200;
  const D = 10;
  const pad = 28;
  const css = animCss(D);

  const desc = wrap(project.description, 13.5, W - pad * 2, 2);
  let body = txt(pad, 48, cut(project.name, W - pad * 2, 19), {
    size: 19,
    fill: theme.shades[4],
    weight: 700,
    cls: 'fade',
    delay: 60,
  });
  desc.forEach((line, i) => {
    body += txt(pad, 80 + i * 21, line, {
      size: 13.5,
      fill: theme.muted,
      cls: 'fade',
      delay: 140 + i * 60,
    });
  });

  body += `<g class="fade"${delays(320)}>`;
  body += sq(pad, 130, 9, theme.shades[4], { rx: 2 });
  body += txt(pad + 16, 138, project.language, { size: 12.5, fill: theme.muted });
  body += `</g>`;

  let x = pad;
  project.tags.slice(0, 3).forEach((tag, i) => {
    const label = cut(tag, 120, 10.5);
    const w = textW(label, 10.5) + 18;
    body += `<g class="fade"${delays(380 + i * 60)}>`;
    body += sq(x, 156, w, theme.panel, { rx: 6, h: 22, stroke: theme.border, sw: 1 });
    body += txt(x + w / 2, 171, label, { size: 10.5, fill: theme.muted, anchor: 'middle' });
    body += `</g>`;
    x += w + 8;
  });

  return {
    name: `project-${index + 1}`,
    w: W,
    h: H,
    theme,
    body,
    css,
    label: `${project.name} — ${project.description}`,
  };
}

// ---------------------------------------------------------------- 8. links

const LINK_META = {
  instagram: { label: 'Instagram', icon: 'Instagram' },
  github: { label: 'GitHub', icon: 'GitHub' },
  linkedin: { label: 'LinkedIn', icon: 'LinkedIn' },
  email: { label: 'Email', icon: 'Mail' },
};

function linkCard(theme, key, url) {
  const W = 300;
  const H = 130;
  const D = 10;
  const meta = LINK_META[key] ?? { label: key, icon: key };
  const css = animCss(D);
  const body =
    `<g class="pop">` +
    sq(16, 16, W - 32, theme.panel, { rx: 14, h: H - 32, stroke: theme.border, sw: 1 }) +
    icon(meta.icon, W / 2 - 16, 32, 32, theme.text) +
    txt(W / 2, 96, meta.label, { size: 14, fill: theme.text, anchor: 'middle' }) +
    `</g>`;

  return {
    name: `link-${key}`,
    w: W,
    h: H,
    theme,
    body,
    css,
    label: `${meta.label} — ${url}`,
  };
}

// ---------------------------------------------------------------- 9. footer

function footerCard(theme) {
  const W = FULL;
  const H = 150;
  const D = 12;
  const css =
    animCss(D) +
    `.bar{animation:bar ${D}s linear infinite}` +
    `.note{animation:note ${D}s linear infinite}` +
    `@keyframes bar{0%{fill:${theme.shades[0]}}22%{fill:${theme.shades[4]}}88%{fill:${theme.shades[4]}}94%,100%{fill:${theme.shades[0]}}}` +
    `@keyframes note{0%,30%{opacity:0;animation-timing-function:cubic-bezier(.16,1,.3,1)}36%{opacity:1}88%{opacity:1;animation-timing-function:cubic-bezier(.4,0,1,1)}94%,100%{opacity:0}}`;

  const count = 46;
  const size = 20;
  const gap = 6;
  const width = count * (size + gap) - gap;
  const x0 = (W - width) / 2;
  let body = txt(45, 58, '$ git push origin main', { size: 19, fill: theme.text, cls: 'fade' });
  body += txt(W - 45, 58, 'Everything up-to-date', {
    size: 15,
    fill: theme.shades[4],
    anchor: 'end',
    cls: 'note',
    delay: 0,
  });
  for (let i = 0; i < count; i += 1) {
    body += sq(x0 + i * (size + gap), 86, size, theme.shades[4], {
      rx: 3,
      cls: 'bar',
      delay: 200 + i * 18,
    });
  }

  return {
    name: 'footer',
    w: W,
    h: H,
    theme,
    body,
    css,
    label: 'Footer — git push origin main, everything up-to-date',
  };
}

// ---------------------------------------------------------------- data

function sampleData(cfg) {
  const random = rng(`sample:${cfg.username}`);
  const end = new Date();
  end.setUTCHours(0, 0, 0, 0);
  const days = [];
  for (let i = 370; i >= 0; i -= 1) {
    const d = new Date(end);
    d.setUTCDate(d.getUTCDate() - i);
    const dow = d.getUTCDay();
    const r = random();
    const count = dow === 0 || dow === 6 ? (r < 0.62 ? 0 : 1 + Math.floor(r * 3)) : r < 0.3 ? 0 : 1 + Math.floor(r * 7);
    days.push({ date: d.toISOString().slice(0, 10), count });
  }
  // plant a 27-day run and a live 6-day run so the streak card has something to show
  for (let i = 0; i < 27; i += 1) days[days.length - 47 - i].count = 1 + Math.floor(random() * 5);
  for (let i = 0; i < 6; i += 1) days[days.length - 1 - i].count = 1 + Math.floor(random() * 6);

  const weeks = [];
  let week = [];
  for (const day of days) {
    const dow = new Date(`${day.date}T00:00:00Z`).getUTCDay();
    if (dow === 0 && week.length) {
      weeks.push(week);
      week = [];
    }
    week.push(day);
  }
  if (week.length) weeks.push(week);

  const flat = weeks.flat();
  let run = 0;
  let runStart = null;
  let longest = { days: 0, start: null, end: null };
  for (const day of flat) {
    if (day.count > 0) {
      run += 1;
      runStart ??= day.date;
      if (run > longest.days) longest = { days: run, start: runStart, end: day.date };
    } else {
      run = 0;
      runStart = null;
    }
  }
  let i = flat.length - 1;
  if (flat[i].count === 0) i -= 1;
  const currentEnd = flat[i]?.date ?? null;
  let current = 0;
  while (i >= 0 && flat[i].count > 0) {
    current += 1;
    i -= 1;
  }

  return {
    sample: true,
    commits: 486,
    pullRequests: 38,
    issues: 21,
    stars: 17,
    repoCount: 10,
    followers: 4,
    totalContributions: 612,
    languages: [
      { name: 'TypeScript', size: 412000 },
      { name: 'CSS', size: 96000 },
      { name: 'JavaScript', size: 74000 },
      { name: 'HTML', size: 38000 },
      { name: 'Python', size: 12000 },
      { name: 'Shell', size: 4000 },
    ],
    calendar: { weeks },
    streaks: {
      current: { days: current, start: current > 0 ? flat[i + 1].date : null, end: currentEnd },
      longest,
    },
  };
}

async function loadData(cfg) {
  const file = path.join(HERE, 'data', 'github.json');
  try {
    await access(file);
    const data = JSON.parse(await readFile(file, 'utf8'));
    if (!data.calendar?.weeks?.length) throw new Error('calendar missing');
    // GitHub is the source of truth for a project's main language.
    const byName = new Map((data.repos ?? []).map((r) => [r.name.toLowerCase(), r.language]));
    for (const project of cfg.projects) {
      const language = byName.get(project.name.toLowerCase());
      if (language) project.language = language;
    }
    return { ...data, sample: false };
  } catch {
    console.log('No usable profile/data/github.json — using sample data.');
    return sampleData(cfg);
  }
}

// ---------------------------------------------------------------- README

const CARD_URL = (name, scheme) => `profile/cards/${name}-${scheme}.svg`;

function picture(name, alt, width, scheme) {
  const dark = CARD_URL(name, 'dark');
  const light = CARD_URL(name, 'light');
  if (scheme) {
    return `<img src="${CARD_URL(name, scheme)}" alt="${esc(alt)}" width="${width}">`;
  }
  return `<picture><source media="(prefers-color-scheme: light)" srcset="${light}"><img src="${dark}" alt="${esc(alt)}" width="${width}"></picture>`;
}

function readmeBody(cfg, cards, scheme) {
  const alt = (name) => cards.get(name).label;
  const line = (parts) => `<p align="center">${parts.join('')}</p>`;

  const blocks = [];
  blocks.push(line([picture('header', alt('header'), '100%', scheme)]));
  blocks.push(line([picture('about', alt('about'), '100%', scheme)]));
  blocks.push(line([picture('stack', alt('stack'), '100%', scheme)]));
  blocks.push(line([picture('stats', alt('stats'), '49%', scheme), picture('languages', alt('languages'), '49%', scheme)]));
  blocks.push(line([picture('streak', alt('streak'), '100%', scheme)]));
  blocks.push(line([picture('projects', alt('projects'), '100%', scheme)]));

  const projects = cfg.projects;
  for (let i = 0; i < projects.length; i += 2) {
    blocks.push(
      line(
        projects.slice(i, i + 2).map((project, j) => {
          const name = `project-${i + j + 1}`;
          return `<a href="${esc(project.url)}">${picture(name, alt(name), '49%', scheme)}</a>`;
        }),
      ),
    );
  }

  const links = Object.entries(cfg.links).slice(0, 4);
  blocks.push(
    line(
      links.map(([key, url]) => {
        const name = `link-${key}`;
        return `<a href="${esc(url)}">${picture(name, alt(name), '23%', scheme)}</a>`;
      }),
    ),
  );

  blocks.push(line([picture('footer', alt('footer'), '100%', scheme)]));
  return blocks.join('\n\n');
}

function previewPage(cfg, cards) {
  const panel = (scheme, title) =>
    `<section class="panel ${scheme}"><h2>${title}</h2>\n${readmeBody(cfg, cards, scheme)}\n</section>`;
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Profile cards — light and dark</title>
<style>
  *{box-sizing:border-box}
  body{margin:0;padding:32px 16px;background:#0d1117;color:#8b949e;font:12px/1.5 ui-monospace,SFMono-Regular,Menlo,monospace}
  .wrap{max-width:1012px;margin:0 auto}
  h1{font-size:13px;letter-spacing:.1em;text-transform:uppercase;color:#c9d1d9;margin:0 0 20px}
  .panel{border-radius:12px;padding:24px 0;margin-bottom:28px;border:1px solid #30363d}
  .panel.light{background:#ffffff;border-color:#d0d7de}
  .panel.dark{background:#0d1117}
  h2{font-size:11px;letter-spacing:.14em;text-transform:uppercase;margin:0 0 16px;padding:0 24px;opacity:.55}
  p{margin:0 0 12px;text-align:center}
  img{vertical-align:middle}
  p:last-child{margin-bottom:0}
</style></head>
<body><div class="wrap">
<h1>GitHub README width · 1012px</h1>
${panel('dark', 'Dark')}
${panel('light', 'Light')}
</div></body></html>
`;
}

// ---------------------------------------------------------------- main

async function writeCard(spec) {
  const svg = await card(spec);
  const file = path.join(CARDS, `${spec.name}-${spec.theme === THEMES.dark ? 'dark' : 'light'}.svg`);
  await writeFile(file, svg);
  return { file, svg, spec };
}

async function main() {
  const cfg = JSON.parse(await readFile(path.join(HERE, 'config.json'), 'utf8'));
  const data = await loadData(cfg);
  const levels = await portraitLevels(path.join(ROOT, cfg.photo));

  await mkdir(CARDS, { recursive: true });

  const builders = [
    (theme) => headerCard(theme, cfg, levels),
    (theme) => aboutCard(theme, cfg),
    (theme) => stackCard(theme, cfg),
    (theme) => statsCard(theme, data),
    (theme) => languagesCard(theme, data),
    (theme) => streakCard(theme, data),
    (theme) => projectsHeadingCard(theme, cfg),
    ...cfg.projects.map((project, i) => (theme) => projectCard(theme, project, i)),
    ...Object.entries(cfg.links).slice(0, 4).map(([key, url]) => (theme) => linkCard(theme, key, url)),
    (theme) => footerCard(theme),
  ];

  const written = [];
  const labels = new Map();
  for (const build of builders) {
    for (const theme of [THEMES.light, THEMES.dark]) {
      const spec = build(theme);
      labels.set(spec.name, spec);
      written.push(await writeCard(spec));
    }
  }

  // Every SVG must parse and render; sharp throws on malformed markup.
  const png = process.env.PREVIEW_PNG;
  for (const { file, svg, spec } of written) {
    const image = sharp(Buffer.from(svg));
    const meta = await image.metadata();
    if (meta.width !== spec.w || meta.height !== spec.h) {
      throw new Error(`${path.basename(file)} is ${meta.width}x${meta.height}, expected ${spec.w}x${spec.h}`);
    }
    if (png) {
      await mkdir(png, { recursive: true });
      await image.png().toFile(path.join(png, `${path.basename(file, '.svg')}.png`));
    }
  }

  await writeFile(path.join(ROOT, 'README.md'), `${readmeBody(cfg, labels)}\n`);
  await writeFile(path.join(ROOT, 'preview.html'), previewPage(cfg, labels));

  console.log(`Rendered ${written.length} SVGs → profile/cards/`);
  console.log(`Wrote README.md and preview.html${data.sample ? ' (sample data)' : ''}`);
}

main().catch((error) => {
  console.error(`render failed: ${error.message}`);
  process.exit(1);
});

