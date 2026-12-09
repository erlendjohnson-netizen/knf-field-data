// KNF Field Data: a small raster map renderer for the daily Word report (no outside libraries).
// Draws a site's excavations, surface features and boundary points on a UTM grid and returns a PNG.
import { FONT } from './font.ts';

// ---- UTM (WGS84) ----
export function toUTM(lat: number, lon: number, zone = 15) {
  const a = 6378137, f = 1 / 298.257223563, k0 = 0.9996, e2 = f * (2 - f), ep2 = e2 / (1 - e2);
  const lon0 = ((zone - 1) * 6 - 180 + 3) * Math.PI / 180, p = lat * Math.PI / 180, l = lon * Math.PI / 180;
  const N = a / Math.sqrt(1 - e2 * Math.sin(p) ** 2), T = Math.tan(p) ** 2, C = ep2 * Math.cos(p) ** 2, A = Math.cos(p) * (l - lon0);
  const M = a * ((1 - e2 / 4 - 3 * e2 ** 2 / 64 - 5 * e2 ** 3 / 256) * p - (3 * e2 / 8 + 3 * e2 ** 2 / 32 + 45 * e2 ** 3 / 1024) * Math.sin(2 * p)
    + (15 * e2 ** 2 / 256 + 45 * e2 ** 3 / 1024) * Math.sin(4 * p) - (35 * e2 ** 3 / 3072) * Math.sin(6 * p));
  const E = k0 * N * (A + (1 - T + C) * A ** 3 / 6 + (5 - 18 * T + T ** 2 + 72 * C - 58 * ep2) * A ** 5 / 120) + 500000;
  const Nn = k0 * (M + N * Math.tan(p) * (A ** 2 / 2 + (5 - T + 9 * C + 4 * C ** 2) * A ** 4 / 24 + (61 - 58 * T + T ** 2 + 600 * C - 330 * ep2) * A ** 6 / 720));
  return { e: E, n: Nn };
}

// ---- canvas ----
type RGB = [number, number, number];
class Canvas {
  w: number; h: number; px: Uint8Array;
  constructor(w: number, h: number) { this.w = w; this.h = h; this.px = new Uint8Array(w * h * 3).fill(255); }
  blend(x: number, y: number, c: RGB, a = 1) {
    x = Math.round(x); y = Math.round(y); if (x < 0 || y < 0 || x >= this.w || y >= this.h || a <= 0) return;
    const i = (y * this.w + x) * 3; a = Math.min(1, a);
    for (let k = 0; k < 3; k++) this.px[i + k] = Math.round(this.px[i + k] * (1 - a) + c[k] * a);
  }
  rect(x: number, y: number, w: number, h: number, c: RGB, a = 1) { for (let j = Math.floor(y); j < y + h; j++) for (let i = Math.floor(x); i < x + w; i++) this.blend(i, j, c, a); }
  // anti-aliased disc / ring by coverage sampling
  disc(cx: number, cy: number, r: number, c: RGB, a = 1) {
    for (let y = Math.floor(cy - r - 1); y <= cy + r + 1; y++) for (let x = Math.floor(cx - r - 1); x <= cx + r + 1; x++) {
      const d = Math.hypot(x - cx, y - cy); const cov = Math.max(0, Math.min(1, r + 0.5 - d)); if (cov) this.blend(x, y, c, cov * a);
    }
  }
  ring(cx: number, cy: number, r: number, t: number, c: RGB) {
    for (let y = Math.floor(cy - r - 2); y <= cy + r + 2; y++) for (let x = Math.floor(cx - r - 2); x <= cx + r + 2; x++) {
      const d = Math.abs(Math.hypot(x - cx, y - cy) - r); const cov = Math.max(0, Math.min(1, t / 2 + 0.5 - d)); if (cov) this.blend(x, y, c, cov);
    }
  }
  line(x0: number, y0: number, x1: number, y1: number, t: number, c: RGB, dash = 0) {
    const len = Math.hypot(x1 - x0, y1 - y0) || 1, steps = Math.ceil(len * 2);
    for (let s = 0; s <= steps; s++) { const u = s / steps; if (dash && Math.floor(u * len / dash) % 2) continue; this.disc(x0 + (x1 - x0) * u, y0 + (y1 - y0) * u, t / 2, c, 0.5); }
  }
  poly(pts: [number, number][], c: RGB, a: number) {   // even-odd fill
    const ys = pts.map(p => p[1]), y0 = Math.max(0, Math.floor(Math.min(...ys))), y1 = Math.min(this.h - 1, Math.ceil(Math.max(...ys)));
    for (let y = y0; y <= y1; y++) {
      const xs: number[] = []; const yy = y + 0.5;
      for (let i = 0; i < pts.length; i++) { const [ax, ay] = pts[i], [bx, by] = pts[(i + 1) % pts.length]; if ((ay <= yy) !== (by <= yy)) xs.push(ax + (yy - ay) / (by - ay) * (bx - ax)); }
      xs.sort((p, q) => p - q);
      for (let k = 0; k + 1 < xs.length; k += 2) for (let x = Math.ceil(xs[k]); x < xs[k + 1]; x++) this.blend(x, y, c, a);
    }
  }
  text(s: string, x: number, y: number, c: RGB, halo = true, scale = 1) {   // y = top of the text
    const bits = FONT_BITS(); let cx = x;
    for (const ch of s) {
      const code = ch.charCodeAt(0), g = FONT.m[(code >= 32 && code < 127 ? code : 63) - 32]; const [off, gw, adv] = g;
      for (let j = 0; j < FONT.h; j++) for (let i = 0; i < gw; i++) {
        const v = bits[off + j * gw + i] / 255; if (!v) continue;
        for (let sy = 0; sy < scale; sy++) for (let sx = 0; sx < scale; sx++) {
          if (halo) for (const [dx, dy] of [[-1, 0], [1, 0], [0, -1], [0, 1]]) this.blend(cx + i * scale + sx + dx, y + j * scale + sy + dy, [255, 255, 255], v * 0.9);
        }
      }
      for (let j = 0; j < FONT.h; j++) for (let i = 0; i < gw; i++) { const v = bits[off + j * gw + i] / 255; if (v) for (let sy = 0; sy < scale; sy++) for (let sx = 0; sx < scale; sx++) this.blend(cx + i * scale + sx, y + j * scale + sy, c, v); }
      cx += adv * scale;
    }
    return cx - x;
  }
  textWidth(s: string, scale = 1) { let w = 0; for (const ch of s) { const code = ch.charCodeAt(0); w += FONT.m[(code >= 32 && code < 127 ? code : 63) - 32][2]; } return w * scale; }
}
let _bits: Uint8Array | null = null;
const FONT_BITS = () => _bits ||= Uint8Array.from(atob(FONT.b), c => c.charCodeAt(0));

// ---- PNG ----
const CRC = (() => { const t = new Uint32Array(256); for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; } return t; })();
const crc32 = (b: Uint8Array) => { let c = 0xffffffff; for (let i = 0; i < b.length; i++) c = CRC[(c ^ b[i]) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
async function zlib(data: Uint8Array) { const cs = new CompressionStream('deflate'); const out = new Response(new Blob([data]).stream().pipeThrough(cs)); return new Uint8Array(await out.arrayBuffer()); }
async function png(cv: Canvas) {
  const raw = new Uint8Array((cv.w * 3 + 1) * cv.h);
  for (let y = 0; y < cv.h; y++) { raw[y * (cv.w * 3 + 1)] = 0; raw.set(cv.px.subarray(y * cv.w * 3, (y + 1) * cv.w * 3), y * (cv.w * 3 + 1) + 1); }
  const chunk = (type: string, data: Uint8Array) => { const b = new Uint8Array(12 + data.length), dv = new DataView(b.buffer); dv.setUint32(0, data.length); for (let i = 0; i < 4; i++) b[4 + i] = type.charCodeAt(i); b.set(data, 8); dv.setUint32(8 + data.length, crc32(b.subarray(4, 8 + data.length))); return b; };
  const ihdr = new Uint8Array(13), dv = new DataView(ihdr.buffer); dv.setUint32(0, cv.w); dv.setUint32(4, cv.h); ihdr.set([8, 2, 0, 0, 0], 8);
  const parts = [new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', await zlib(raw)), chunk('IEND', new Uint8Array())];
  const out = new Uint8Array(parts.reduce((a, p) => a + p.length, 0)); let o = 0; parts.forEach(p => { out.set(p, o); o += p.length; }); return out;
}

// ---- the site map ----
export type MapPt = { e: number; n: number; kind: 'stp+' | 'stp-' | 'stp0' | 'nodig' | 'planned' | 'unit' | 'sf' | 'point' | 'bnd'; label?: string; today?: boolean };
export type MapShape = { pts: { e: number; n: number }[]; closed: boolean };
const C = { red: [206, 24, 30] as RGB, dark: [97, 11, 14] as RGB, ink: [30, 30, 30] as RGB, grey: [150, 150, 150] as RGB, teal: [0, 151, 167] as RGB, brown: [120, 72, 24] as RGB, gold: [255, 204, 0] as RGB, grid: [228, 228, 228] as RGB, bnd: [97, 11, 14] as RGB };
export async function siteMapPng(title: string, pts: MapPt[], shapes: MapShape[], W = 1400, H = 1000) {
  const cv = new Canvas(W, H), M = 70, top = 70, legendH = 96;
  const all = [...pts, ...shapes.flatMap(s => s.pts)];
  if (!all.length) return null;
  let x0 = Math.min(...all.map(p => p.e)), x1 = Math.max(...all.map(p => p.e)), y0 = Math.min(...all.map(p => p.n)), y1 = Math.max(...all.map(p => p.n));
  const cx = (x0 + x1) / 2, cy = (y0 + y1) / 2;
  const availW = W - 2 * M, availH = H - top - legendH - 64, sc = Math.min(availW / (Math.max(x1 - x0, 20) * 1.2), availH / (Math.max(y1 - y0, 20) * 1.2));
  const X = (e: number) => W / 2 + (e - cx) * sc, Y = (n: number) => top + availH / 2 + (cy - n) * sc;
  // grid every 10 / 20 / 50 / 100 m
  const g = [5, 10, 20, 50, 100, 200, 500].find(s => s * sc > 70) || 1000;
  for (let e = Math.ceil((cx - W / 2 / sc) / g) * g; X(e) < W; e += g) if (X(e) > 0) cv.line(X(e), top - 10, X(e), top + availH + 10, 1, C.grid);
  for (let n = Math.ceil((cy - availH / 2 / sc) / g) * g; Y(n) > top - 10; n += g) if (Y(n) < top + availH + 10) cv.line(10, Y(n), W - 10, Y(n), 1, C.grid);
  // boundary points joined in order, surface-feature outlines
  const bnd = pts.filter(p => p.kind === 'bnd');
  if (bnd.length > 2) { cv.poly(bnd.map(p => [X(p.e), Y(p.n)]), C.red, 0.05); bnd.forEach((p, i) => { const q = bnd[(i + 1) % bnd.length]; cv.line(X(p.e), Y(p.n), X(q.e), Y(q.n), 3, C.bnd, 9); }); }
  shapes.forEach(s => { const P = s.pts.map(p => [X(p.e), Y(p.n)] as [number, number]); if (s.closed && P.length > 2) cv.poly(P, C.brown, 0.3); for (let i = 0; i + 1 < P.length + (s.closed ? 1 : 0); i++) { const a = P[i], b = P[(i + 1) % P.length]; cv.line(a[0], a[1], b[0], b[1], 3, C.brown); } });
  // symbols
  const r = 14;
  const sym = (p: MapPt) => {
    const x = X(p.e), y = Y(p.n);
    if (p.today) cv.ring(x, y, r + 7, 3, C.gold);
    switch (p.kind) {
      case 'stp+': cv.disc(x, y, r, C.red); cv.ring(x, y, r, 2, C.ink); break;
      case 'stp-': cv.disc(x, y, r, [255, 255, 255]); cv.ring(x, y, r, 2.5, C.ink); break;
      case 'stp0': cv.disc(x, y, r, [255, 255, 255]); cv.ring(x, y, r, 2, C.grey); break;
      case 'nodig': cv.line(x - r, y - r, x + r, y + r, 3.5, C.ink); cv.line(x - r, y + r, x + r, y - r, 3.5, C.ink); break;
      case 'planned': cv.disc(x, y, 5, C.grey); break;
      case 'unit': cv.rect(x - r - 2, y - r - 2, 2 * r + 4, 2 * r + 4, C.ink); cv.rect(x - r, y - r, 2 * r, 2 * r, C.teal); break;
      case 'sf': cv.poly([[x, y - r - 3], [x + r + 3, y], [x, y + r + 3], [x - r - 3, y]], C.brown, 1); break;
      case 'point': cv.poly([[x, y - r], [x + r, y + r - 2], [x - r, y + r - 2]], C.gold, 1); cv.line(x, y - r, x + r, y + r - 2, 1.5, C.ink); cv.line(x + r, y + r - 2, x - r, y + r - 2, 1.5, C.ink); cv.line(x - r, y + r - 2, x, y - r, 1.5, C.ink); break;
      case 'bnd': cv.disc(x, y, 5, C.bnd); break;
    }
  };
  pts.filter(p => p.kind === 'planned').forEach(sym);
  pts.filter(p => p.kind !== 'planned').forEach(sym);
  pts.forEach(p => { if (p.label && p.kind !== 'planned' && p.kind !== 'bnd') cv.text(p.label, X(p.e) + r + 6, Y(p.n) - r - 16, C.ink, true, 2); });
  // title, north arrow, scale bar
  cv.rect(0, 0, W, 50, C.dark); cv.text(title, 20, 9, [255, 255, 255], false, 2);
  const nx = W - 60, ny = top + 10; cv.poly([[nx, ny], [nx + 16, ny + 46], [nx, ny + 36], [nx - 16, ny + 46]], C.ink, 1); cv.text('N', nx - 6, ny + 50, C.ink);
  const bar = [5, 10, 20, 25, 50, 100, 200, 250, 500].find(b => b * sc > 160) || 1000, by = top + availH + 16;
  cv.rect(M, by, bar * sc, 8, C.ink); cv.rect(M + bar * sc / 2, by + 2, bar * sc / 2 - 2, 4, [255, 255, 255]); cv.text(`0`, M - 4, by + 12, C.ink); cv.text(`${bar} m`, M + bar * sc - 14, by + 12, C.ink);
  cv.text(`Grid ${g} m - UTM zone 15N, grid north up`, M + bar * sc + 60, by + 2, C.grey, false);
  // legend
  const ly = H - legendH + 18; let lx = M;
  const legItems: [MapPt['kind'] | 'today', string][] = [['stp+', 'Positive STP'], ['stp-', 'Negative STP'], ['nodig', 'Not dug'], ['planned', 'Planned'], ['unit', 'Test unit'], ['sf', 'Surface feature'], ['today', 'Dug today']];
  cv.rect(0, H - legendH, W, legendH, [247, 244, 242]);
  legItems.forEach(([k, label]) => {
    const x = lx + 12, y = ly + 12;
    if (k === 'today') cv.ring(x, y, r + 4, 3, C.gold);
    else sym({ e: cx + (x - W / 2) / sc, n: cy - (y - top - availH / 2) / sc, kind: k } as MapPt);
    lx += cv.text(label, x + 22, ly + 3, C.ink, false) + 56;
    if (lx > W - 200) { lx = M; }
  });
  return await png(cv);
}
