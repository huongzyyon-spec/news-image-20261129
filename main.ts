// "The World in One Image" — a one-page newspaper of Sunday 29 November 2026.
//
// This program draws the whole front page itself: a masthead, the day's lead
// story, eleven world-news cards and a by-the-numbers strip. It ships its own
// bitmap typeface, its own rasteriser and its own PNG writer (on node:zlib),
// so it needs no packages, no assets and no network, and it produces exactly
// the same bytes on every run.
//
// Run:  MAKEFUN_OUTPUT_DIR=out node main.ts      (or plain: writes /output)

import { deflateSync } from "node:zlib";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

// ---------------------------------------------------------------------------
// PNG writing: signature, chunks with CRC-32, zlib-compressed scanlines.
// ---------------------------------------------------------------------------

const CRC_TABLE: number[] = (() => {
  const table: number[] = [];
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table.push(c >>> 0);
  }
  return table;
})();

function crc32(buf: Uint8Array): number {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type: string, data: Uint8Array): Uint8Array {
  const out = new Uint8Array(12 + data.length);
  const view = new DataView(out.buffer);
  view.setUint32(0, data.length);
  for (let i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i);
  out.set(data, 8);
  const crcInput = new Uint8Array(4 + data.length);
  crcInput.set(out.subarray(4, 8), 0);
  crcInput.set(data, 4);
  view.setUint32(8 + data.length, crc32(crcInput));
  return out;
}

function encodePng(
  width: number,
  height: number,
  rgb: Uint8Array,
): Uint8Array {
  const ihdr = new Uint8Array(13);
  const ihdrView = new DataView(ihdr.buffer);
  ihdrView.setUint32(0, width);
  ihdrView.setUint32(4, height);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 2; // colour type 2: truecolour RGB
  ihdr[10] = 0; // compression
  ihdr[11] = 0; // filter
  ihdr[12] = 0; // no interlace

  const stride = width * 3;
  const raw = new Uint8Array((stride + 1) * height);
  for (let y = 0; y < height; y++) {
    raw[y * (stride + 1)] = 0; // filter type 0 (none) for every row
    raw.set(rgb.subarray(y * stride, (y + 1) * stride), y * (stride + 1) + 1);
  }
  const idat = deflateSync(raw, { level: 9 });

  const signature = new Uint8Array([
    0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
  ]);
  const parts = [
    signature,
    pngChunk("IHDR", ihdr),
    pngChunk("IDAT", idat),
    pngChunk("IEND", new Uint8Array(0)),
  ];
  const total = parts.reduce((sum, p) => sum + p.length, 0);
  const png = new Uint8Array(total);
  let offset = 0;
  for (const part of parts) {
    png.set(part, offset);
    offset += part.length;
  }
  return png;
}

// ---------------------------------------------------------------------------
// The canvas: an RGB pixel buffer plus rectangle and line primitives.
// ---------------------------------------------------------------------------

type Rgb = [number, number, number];

const PAPER: Rgb = [247, 243, 234];
const INK: Rgb = [22, 20, 17];
const RED: Rgb = [179, 32, 44];
const BLUE: Rgb = [29, 78, 137];
const CARD: Rgb = [238, 232, 218];
const CARD_EDGE: Rgb = [203, 195, 176];
const FAINT: Rgb = [120, 112, 98];

class Canvas {
  readonly width: number;
  readonly height: number;
  readonly data: Uint8Array;

  constructor(width: number, height: number, background: Rgb) {
    this.width = width;
    this.height = height;
    this.data = new Uint8Array(width * height * 3);
    for (let i = 0; i < width * height; i++) {
      this.data[i * 3] = background[0];
      this.data[i * 3 + 1] = background[1];
      this.data[i * 3 + 2] = background[2];
    }
  }

  setPixel(x: number, y: number, colour: Rgb): void {
    if (x < 0 || y < 0 || x >= this.width || y >= this.height) return;
    const i = (y * this.width + x) * 3;
    this.data[i] = colour[0];
    this.data[i + 1] = colour[1];
    this.data[i + 2] = colour[2];
  }

  fillRect(x: number, y: number, w: number, h: number, colour: Rgb): void {
    const x0 = Math.max(0, x);
    const y0 = Math.max(0, y);
    const x1 = Math.min(this.width, x + w);
    const y1 = Math.min(this.height, y + h);
    for (let yy = y0; yy < y1; yy++) {
      let i = (yy * this.width + x0) * 3;
      for (let xx = x0; xx < x1; xx++) {
        this.data[i] = colour[0];
        this.data[i + 1] = colour[1];
        this.data[i + 2] = colour[2];
        i += 3;
      }
    }
  }

  strokeRect(x: number, y: number, w: number, h: number, colour: Rgb): void {
    this.fillRect(x, y, w, 1, colour);
    this.fillRect(x, y + h - 1, w, 1, colour);
    this.fillRect(x, y, 1, h, colour);
    this.fillRect(x + w - 1, y, 1, h, colour);
  }
}

// ---------------------------------------------------------------------------
// A 5x7 bitmap typeface, drawn by hand for this page. Each glyph is seven
// rows of five pixels; '#' is ink, '.' is paper. Uppercase letters, digits
// and the punctuation a newspaper needs.
// ---------------------------------------------------------------------------

const GLYPH_ROWS = 7;
const GLYPH_COLS = 5;

const FONT: Record<string, string[]> = {
  A: [".###.", "#...#", "#...#", "#####", "#...#", "#...#", "#...#"],
  B: ["####.", "#...#", "#...#", "####.", "#...#", "#...#", "####."],
  C: [".####", "#....", "#....", "#....", "#....", "#....", ".####"],
  D: ["####.", "#...#", "#...#", "#...#", "#...#", "#...#", "####."],
  E: ["#####", "#....", "#....", "####.", "#....", "#....", "#####"],
  F: ["#####", "#....", "#....", "####.", "#....", "#....", "#...."],
  G: [".####", "#....", "#....", "#.###", "#...#", "#...#", ".###."],
  H: ["#...#", "#...#", "#...#", "#####", "#...#", "#...#", "#...#"],
  I: ["#####", "..#..", "..#..", "..#..", "..#..", "..#..", "#####"],
  J: ["..###", "...#.", "...#.", "...#.", "...#.", "#..#.", ".##.."],
  K: ["#...#", "#..#.", "#.#..", "##...", "#.#..", "#..#.", "#...#"],
  L: ["#....", "#....", "#....", "#....", "#....", "#....", "#####"],
  M: ["#...#", "##.##", "#.#.#", "#.#.#", "#...#", "#...#", "#...#"],
  N: ["#...#", "#...#", "##..#", "#.#.#", "#..##", "#...#", "#...#"],
  O: [".###.", "#...#", "#...#", "#...#", "#...#", "#...#", ".###."],
  P: ["####.", "#...#", "#...#", "####.", "#....", "#....", "#...."],
  Q: [".###.", "#...#", "#...#", "#...#", "#.#.#", "#..#.", ".##.#"],
  R: ["####.", "#...#", "#...#", "####.", "#.#..", "#..#.", "#...#"],
  S: [".####", "#....", "#....", ".###.", "....#", "....#", "####."],
  T: ["#####", "..#..", "..#..", "..#..", "..#..", "..#..", "..#.."],
  U: ["#...#", "#...#", "#...#", "#...#", "#...#", "#...#", ".###."],
  V: ["#...#", "#...#", "#...#", "#...#", "#...#", ".#.#.", "..#.."],
  W: ["#...#", "#...#", "#...#", "#.#.#", "#.#.#", "##.##", "#...#"],
  X: ["#...#", ".#.#.", "..#..", "..#..", "..#..", ".#.#.", "#...#"],
  Y: ["#...#", "#...#", ".#.#.", "..#..", "..#..", "..#..", "..#.."],
  Z: ["#####", "....#", "...#.", "..#..", ".#...", "#....", "#####"],
  "0": [".###.", "#..##", "#.#.#", "##..#", "#...#", "#...#", ".###."],
  "1": ["..#..", ".##..", "..#..", "..#..", "..#..", "..#..", ".###."],
  "2": [".###.", "#...#", "....#", "...#.", "..#..", ".#...", "#####"],
  "3": ["####.", "....#", "....#", ".###.", "....#", "....#", "####."],
  "4": ["...#.", "..##.", ".#.#.", "#..#.", "#####", "...#.", "...#."],
  "5": ["#####", "#....", "####.", "....#", "....#", "#...#", ".###."],
  "6": [".###.", "#....", "#....", "####.", "#...#", "#...#", ".###."],
  "7": ["#####", "....#", "...#.", "..#..", ".#...", ".#...", ".#..."],
  "8": [".###.", "#...#", "#...#", ".###.", "#...#", "#...#", ".###."],
  "9": [".###.", "#...#", "#...#", ".####", "....#", "....#", ".###."],
  " ": [".....", ".....", ".....", ".....", ".....", ".....", "....."],
  ".": [".....", ".....", ".....", ".....", ".....", ".##..", ".##.."],
  ",": [".....", ".....", ".....", ".....", ".##..", ".##..", ".#..."],
  ":": [".....", ".##..", ".##..", ".....", ".##..", ".##..", "....."],
  ";": [".....", ".##..", ".##..", ".....", ".##..", ".##..", ".#..."],
  "'": [".##..", ".##..", ".#...", ".....", ".....", ".....", "....."],
  "-": [".....", ".....", ".....", "#####", ".....", ".....", "....."],
  "/": ["....#", "....#", "...#.", "..#..", ".#...", "#....", "#...."],
  "$": ["..#..", ".####", "#.#..", ".###.", "..#.#", "####.", "..#.."],
  "!": ["..#..", "..#..", "..#..", "..#..", "..#..", ".....", "..#.."],
  "?": [".###.", "#...#", "....#", "..##.", "..#..", ".....", "..#.."],
  "(": ["...##", "..#..", ".#...", ".#...", ".#...", "..#..", "...##"],
  ")": [".##..", "..#..", "...#.", "...#.", "...#.", "..#..", ".##.."],
  "+": [".....", "..#..", "..#..", "#####", "..#..", "..#..", "....."],
  "%": ["##..#", "##.#.", "....#", "...#.", "..#..", ".#...", "#..##"],
  "&": [".##..", "#..#.", "#.#..", ".#...", "#.#.#", "#..#.", ".##.#"],
};

const FALLBACK_GLYPH: string[] = [
  "#####", "#...#", "#...#", "#...#", "#...#", "#...#", "#####",
];

// ---------------------------------------------------------------------------
// Text rendering: blocky scaled glyphs, an optional bold pass that overdraws
// each glyph shifted right, letter tracking, measuring and word wrap.
// ---------------------------------------------------------------------------

interface TextStyle {
  scale: number;
  bold?: boolean;
  tracking?: number; // extra pixels between characters
}

function boldShift(scale: number): number {
  return Math.max(1, Math.round(scale * 0.35));
}

function charAdvance(style: TextStyle): number {
  return (GLYPH_COLS + 1) * style.scale + (style.tracking ?? 0);
}

function textWidth(text: string, style: TextStyle): number {
  if (text.length === 0) return 0;
  let w = text.length * charAdvance(style) - style.scale - (style.tracking ?? 0);
  if (style.bold) w += boldShift(style.scale);
  return w;
}

function drawChar(
  canvas: Canvas,
  ch: string,
  x: number,
  y: number,
  style: TextStyle,
  colour: Rgb,
): void {
  const glyph = FONT[ch] ?? FALLBACK_GLYPH;
  const passes = style.bold ? [0, boldShift(style.scale)] : [0];
  for (const dx of passes) {
    for (let row = 0; row < GLYPH_ROWS; row++) {
      const line = glyph[row];
      for (let col = 0; col < GLYPH_COLS; col++) {
        if (line[col] !== "#") continue;
        canvas.fillRect(
          x + dx + col * style.scale,
          y + row * style.scale,
          style.scale,
          style.scale,
          colour,
        );
      }
    }
  }
}

function drawText(
  canvas: Canvas,
  text: string,
  x: number,
  y: number,
  style: TextStyle,
  colour: Rgb,
): number {
  let cx = x;
  for (const ch of text.toUpperCase()) {
    drawChar(canvas, ch, cx, y, style, colour);
    cx += charAdvance(style);
  }
  return cx - (style.tracking ?? 0);
}

function drawTextCentered(
  canvas: Canvas,
  text: string,
  centreX: number,
  y: number,
  style: TextStyle,
  colour: Rgb,
): void {
  const w = textWidth(text.toUpperCase(), style);
  drawText(canvas, text, Math.round(centreX - w / 2), y, style, colour);
}

// Greedy word wrap: returns the lines of `text` that fit within maxWidth.
function wrapText(text: string, style: TextStyle, maxWidth: number): string[] {
  const words = text.toUpperCase().split(/\s+/).filter((w) => w.length > 0);
  const lines: string[] = [];
  let line = "";
  for (const word of words) {
    const candidate = line === "" ? word : line + " " + word;
    if (line === "" || textWidth(candidate, style) <= maxWidth) {
      line = candidate;
    } else {
      lines.push(line);
      line = word;
    }
  }
  if (line !== "") lines.push(line);
  return lines;
}

// Draws wrapped text; returns the y just past the last line.
function drawWrapped(
  canvas: Canvas,
  text: string,
  x: number,
  y: number,
  maxWidth: number,
  style: TextStyle,
  colour: Rgb,
  lineHeight: number,
): number {
  let cy = y;
  for (const line of wrapText(text, style, maxWidth)) {
    drawText(canvas, line, x, cy, style, colour);
    cy += lineHeight;
  }
  return cy;
}

// ---------------------------------------------------------------------------
// Word flow: wraps a list of coloured words (a red region tag followed by a
// black headline, say) onto lines of a fixed width, so the tag sits inside
// the headline's first line instead of taking a line of its own.
// ---------------------------------------------------------------------------

interface FlowWord {
  t: string;
  c: Rgb;
}

function flowWords(tag: string, tagColour: Rgb, headline: string): FlowWord[] {
  const words: FlowWord[] = [];
  for (const t of tag.split(/\s+/)) words.push({ t, c: tagColour });
  for (const t of headline.split(/\s+/)) words.push({ t, c: INK });
  return words;
}

function flowWrap(
  words: FlowWord[],
  style: TextStyle,
  maxWidth: number,
): FlowWord[][] {
  const space = charAdvance(style);
  const lines: FlowWord[][] = [];
  let line: FlowWord[] = [];
  let lineWidth = 0;
  for (const word of words) {
    const w = textWidth(word.t, style);
    const extra = line.length === 0 ? w : space + w;
    if (line.length === 0 || lineWidth + extra <= maxWidth) {
      line.push(word);
      lineWidth += extra;
    } else {
      lines.push(line);
      line = [word];
      lineWidth = w;
    }
  }
  if (line.length > 0) lines.push(line);
  return lines;
}

function drawFlow(
  canvas: Canvas,
  lines: FlowWord[][],
  x: number,
  y: number,
  style: TextStyle,
  lineHeight: number,
): number {
  const space = charAdvance(style);
  let cy = y;
  for (const line of lines) {
    let cx = x;
    for (const word of line) {
      drawText(canvas, word.t, cx, cy, style, word.c);
      cx += textWidth(word.t, style) + space;
    }
    cy += lineHeight;
  }
  return cy;
}

// ---------------------------------------------------------------------------
// The day's news: Sunday 29 November 2026, as reported that day.
// ---------------------------------------------------------------------------

interface Story {
  tag: string;
  tagColour: Rgb;
  headline: string;
  summary: string;
}

const LEAD: Story = {
  tag: "EUROPE - SPAIN",
  tagColour: RED,
  headline: "SPAIN VOTES: CONSERVATIVES FIRST, FAR RIGHT NEAR POWER",
  summary:
    "Snap general election: People's Party leads but may need Vox to govern.",
};

const STORIES: Story[] = [
  {
    tag: "UKRAINE",
    tagColour: RED,
    headline: "RUSSIA SAYS 1,246 DRONES DOWNED IN ONE NIGHT",
    summary:
      "Strikes kill at least 10 as Kyiv warns of a major attack on the power grid.",
  },
  {
    tag: "AFGHANISTAN",
    tagColour: BLUE,
    headline: "BLAST NEAR SCHOOL KILLS 10 STUDENTS",
    summary: "Explosion in Asadabad, Kunar province wounds about 110.",
  },
  {
    tag: "MIDDLE EAST",
    tagColour: RED,
    headline: "PAKISTAN SENDS TROOPS TO SAUDI ARABIA",
    summary:
      "Deployment follows Houthi attacks; Iran says two tankers hit mines in Hormuz.",
  },
  {
    tag: "ISRAEL",
    tagColour: BLUE,
    headline: "NETANYAHU, RIVAL EISENKOT TALK UNITY DEAL",
    summary: "Rotating premiership on the table to break the deadlock.",
  },
  {
    tag: "MYANMAR",
    tagColour: RED,
    headline: "AIRSTRIKES KILL MORE THAN 60",
    summary: "Opposition says a wedding was among the sites hit.",
  },
  {
    tag: "TAIWAN",
    tagColour: BLUE,
    headline: "TAIWAN VOTES TO REVIVE NUCLEAR POWER",
    summary: "Local elections end the 'nuclear-free homeland' policy.",
  },
  {
    tag: "CLIMATE",
    tagColour: RED,
    headline: "COP31 ENDS WITH NO FOSSIL-FUEL DEAL",
    summary:
      "Final text in Antalya omits fossil fuels; Denmark, Vanuatu and Tuvalu plan their own exits.",
  },
  {
    tag: "JUSTICE",
    tagColour: BLUE,
    headline: "DUTERTE ICC TRIAL OPENS IN THE HAGUE",
    summary: "Former Philippine president faces the court.",
  },
  {
    tag: "HEALTH",
    tagColour: RED,
    headline: "UGANDA STARTS FIRST MRNA EBOLA VACCINE TRIAL",
    summary: "A first for Africa, researchers say.",
  },
  {
    tag: "AMERICAS",
    tagColour: BLUE,
    headline: "US CARTEL TIP LINE ANGERS MEXICO",
    summary: "Mexico's president blasts DEA hotline as interference.",
  },
  {
    tag: "CULTURE",
    tagColour: RED,
    headline: "BEACH BOYS CO-FOUNDER MIKE LOVE DIES AT 85",
    summary: "Voice of 'California Girls' and 'Good Vibrations'.",
  },
];

interface Stat {
  n: string;
  caption: string;
  colour: Rgb;
}

const STATS: Stat[] = [
  { n: "1,246", caption: "DRONES DOWNED IN ONE NIGHT", colour: RED },
  { n: "10/110", caption: "KILLED / HURT IN KUNAR BLAST", colour: BLUE },
  { n: "18-3", caption: "TRIBUNAL VOTE ON FALKLANDS DRILLING", colour: RED },
  { n: "$14B", caption: "TAIWAN ARMS PACKAGE DELAYED", colour: BLUE },
];

// ---------------------------------------------------------------------------
// Page composition. 1024x1024, one column of masthead and lead story, then
// two columns of story cards; the last cell of the grid is the numbers strip.
// ---------------------------------------------------------------------------

const PAGE = 1024;
const MARGIN = 28;
const INNER_W = PAGE - MARGIN * 2;
const COL_GAP = 14;
const COL_W = (INNER_W - COL_GAP) / 2;
const CARD_PAD = 8;
const HEAD_STYLE: TextStyle = { scale: 3, bold: true, tracking: -1 };
const HEAD_LH = 23;
const BODY_STYLE: TextStyle = { scale: 2 };
const BODY_LH = 15;

interface CardPlan {
  headlineLines: FlowWord[][];
  summaryLines: string[];
  height: number;
}

function planCard(story: Story, colWidth: number): CardPlan {
  const textW = colWidth - CARD_PAD * 2;
  const headlineLines = flowWrap(
    flowWords(story.tag, story.tagColour, story.headline),
    HEAD_STYLE,
    textW,
  );
  const summaryLines = wrapText(story.summary, BODY_STYLE, textW);
  const height =
    CARD_PAD +
    headlineLines.length * HEAD_LH +
    3 +
    summaryLines.length * BODY_LH +
    CARD_PAD;
  return { headlineLines, summaryLines, height };
}

function drawCard(
  canvas: Canvas,
  story: Story,
  plan: CardPlan,
  x: number,
  y: number,
  colWidth: number,
  height: number,
): void {
  canvas.fillRect(x, y, colWidth, height, CARD);
  canvas.strokeRect(x, y, colWidth, height, CARD_EDGE);
  let cy = drawFlow(
    canvas,
    plan.headlineLines,
    x + CARD_PAD,
    y + CARD_PAD,
    HEAD_STYLE,
    HEAD_LH,
  );
  cy += 3;
  for (const line of plan.summaryLines) {
    drawText(canvas, line, x + CARD_PAD, cy, BODY_STYLE, INK);
    cy += BODY_LH;
  }
}

function planNumbers(colWidth: number): { height: number } {
  const textW = colWidth - CARD_PAD * 2;
  const numStyle: TextStyle = { scale: 3, bold: true };
  let height = CARD_PAD + 14 + 8; // title line plus its rule
  for (const stat of STATS) {
    const nW = textWidth(stat.n, numStyle);
    const capLines =
      nW + 10 + textWidth(stat.caption, BODY_STYLE) <= textW
        ? 1
        : wrapText(stat.caption, BODY_STYLE, textW).length;
    height += capLines === 1 ? 24 : 21 + capLines * BODY_LH;
  }
  return { height: height + CARD_PAD - 2 };
}

function drawNumbers(
  canvas: Canvas,
  x: number,
  y: number,
  colWidth: number,
  height: number,
): void {
  canvas.fillRect(x, y, colWidth, height, CARD);
  canvas.strokeRect(x, y, colWidth, height, CARD_EDGE);
  const textW = colWidth - CARD_PAD * 2;
  const numStyle: TextStyle = { scale: 3, bold: true };
  let cy = y + CARD_PAD;
  drawText(canvas, "BY THE NUMBERS", x + CARD_PAD, cy, BODY_STYLE, BLUE);
  cy += 14;
  canvas.fillRect(x + CARD_PAD, cy + 2, textW, 2, RED);
  cy += 8;
  for (const stat of STATS) {
    const nW = textWidth(stat.n, numStyle);
    if (nW + 10 + textWidth(stat.caption, BODY_STYLE) <= textW) {
      drawText(canvas, stat.n, x + CARD_PAD, cy, numStyle, stat.colour);
      drawText(
        canvas,
        stat.caption,
        x + CARD_PAD + nW + 10,
        cy + 7,
        BODY_STYLE,
        INK,
      );
      cy += 24;
    } else {
      drawText(canvas, stat.n, x + CARD_PAD, cy, numStyle, stat.colour);
      cy += 21;
      cy = drawWrapped(
        canvas,
        stat.caption,
        x + CARD_PAD,
        cy,
        textW,
        BODY_STYLE,
        INK,
        BODY_LH,
      );
    }
  }
}

function drawPage(): Canvas {
  const canvas = new Canvas(PAGE, PAGE, PAPER);
  const centreX = PAGE / 2;
  let y = 0;

  // Masthead: tag line, rules, the name of the paper, the date band.
  y = 14;
  drawTextCentered(
    canvas,
    "29 NOV 2026 - WORLD NEWS SUMMARY",
    centreX,
    y,
    { scale: 2, tracking: 2 },
    BLUE,
  );
  y += 20;
  canvas.fillRect(MARGIN, y, INNER_W, 3, INK);
  canvas.fillRect(MARGIN, y + 5, INNER_W, 1, INK);
  y += 12;
  drawTextCentered(
    canvas,
    "THE WORLD IN ONE IMAGE",
    centreX,
    y,
    { scale: 7, bold: true },
    INK,
  );
  y += 49 + 4;
  canvas.fillRect(MARGIN, y, INNER_W, 6, RED);
  y += 10;
  canvas.fillRect(MARGIN, y, INNER_W, 44, INK);
  drawTextCentered(
    canvas,
    "SUNDAY 29 NOVEMBER 2026",
    centreX,
    y + 5,
    { scale: 5, bold: true },
    PAPER,
  );
  y += 44 + 10;

  // Lead story: red bar, section tag, the big headline, one line of summary.
  const leadX = MARGIN + 24;
  const leadW = PAGE - MARGIN - leadX;
  const leadTop = y;
  drawText(canvas, LEAD.tag, leadX, y, { scale: 3, bold: true }, RED);
  y += 25;
  y = drawWrapped(
    canvas,
    LEAD.headline,
    leadX,
    y,
    leadW,
    { scale: 4, bold: true },
    INK,
    32,
  );
  y += 6;
  y = drawWrapped(canvas, LEAD.summary, leadX, y, leadW, BODY_STYLE, INK, 17);
  canvas.fillRect(MARGIN, leadTop, 8, y - leadTop, RED);
  y += 10;
  canvas.fillRect(MARGIN, y, INNER_W, 1, CARD_EDGE);
  y += 10;

  // Story cards, two to a row; the numbers strip takes the last cell.
  const cells: (Story | "numbers")[] = [...STORIES, "numbers"];
  for (let row = 0; row < cells.length / 2; row++) {
    const left = cells[row * 2];
    const right = cells[row * 2 + 1];
    const plans = [left, right].map((cell) =>
      cell === "numbers" ? planNumbers(COL_W) : planCard(cell, COL_W),
    );
    const rowH = Math.max(plans[0].height, plans[1].height);
    [left, right].forEach((cell, i) => {
      const cx = MARGIN + i * (COL_W + COL_GAP);
      if (cell === "numbers") {
        drawNumbers(canvas, cx, y, COL_W, rowH);
      } else {
        drawCard(
          canvas,
          cell,
          plans[i] as CardPlan,
          cx,
          y,
          COL_W,
          rowH,
        );
      }
    });
    y += rowH + 6;
  }

  // Footer.
  y -= 2;
  canvas.fillRect(MARGIN, y, INNER_W, 1, CARD_EDGE);
  drawTextCentered(
    canvas,
    "ONE DAY - ONE IMAGE - SOURCES: WORLD WIRES, 29 NOV 2026",
    centreX,
    y + 5,
    BODY_STYLE,
    FAINT,
  );
  return canvas;
}

function main(): void {
  const canvas = drawPage();
  const png = encodePng(canvas.width, canvas.height, canvas.data);
  const outDir = process.env.MAKEFUN_OUTPUT_DIR ?? "/output";
  mkdirSync(outDir, { recursive: true });
  writeFileSync(join(outDir, "entry.png"), png);
}

main();
