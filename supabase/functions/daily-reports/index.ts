// KNF Field Data: daily PDF reports by email (Supabase Edge Function "daily-reports").
//
// Every 15 minutes pg_cron calls this function with an empty body. For each day with an end-of-day bag check
// it waits 30 minutes after the last check is finished (so every crew phone has time to sync), then emails
// the reports to everyone whose "Email me the daily reports" switch is on:
//   1. Daily field report, a Word document: one section per site with a map, positive/negative and soils
//      summaries, STP and unit tables, finds, and space for the field director's notes
//   2. Bag check & box contents (missing bags by excavator, extra labels, what is in which box)
// If there is field activity but no bag check, the reports go out at 9 pm instead (saying no check was done).
// A later bag check on the same day sends an updated set. Nothing is sent for a day without new fieldwork,
// and test-mode data is never emailed automatically (staff can still make or send test reports from the app).
//
// Signed-in staff can also call it from the app: { action: 'preview', date, mode } returns the PDFs,
// { action: 'send', date, mode, to: 'me' | 'all' } emails them now.
//
// Needs the secret RESEND_API_KEY (Supabase → Edge Functions → Secrets). Optional REPORT_FROM, e.g.
// "KNF Field Data <reports@your-domain.org>" once a domain is verified in Resend. Until then Resend only
// delivers to the address the Resend account was made with.
import { createClient } from 'jsr:@supabase/supabase-js@2';
import { PDFDocument, StandardFonts, rgb } from 'npm:pdf-lib@1.17.1';
import { dailyDocx, dupDocx, imageSize, type Img, type SiteSection } from './docxreport.ts';
import { siteMapPng, toUTM, type MapPt, type MapShape } from './map.ts';

const TZ = 'America/Chicago';
const WAIT_MIN = 30, FALLBACK_HOUR = 21;
const DEFAULT_ON = ['PI / Co-PI', 'Field director / crew chief'];
const STAFF = ['PI / Co-PI', 'Project staff', 'Field director / crew chief', 'USFS staff'];
const cors = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, apikey, content-type, x-client-info',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};
const reply = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { ...cors, 'Content-Type': 'application/json' } });
function serverKey(): string {
  try { const k = JSON.parse(Deno.env.get('SUPABASE_SECRET_KEYS') || '{}'); const v = k.default || Object.values(k)[0]; if (v) return String(v); } catch (_) { /* fall through */ }
  return Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') || '';
}

// ---------- dates in Louisiana time ----------
const dayOf = (iso: string | null | undefined) => iso ? new Intl.DateTimeFormat('en-CA', { timeZone: TZ }).format(new Date(iso)) : '';
const timeOf = (iso: string | null | undefined) => iso ? new Intl.DateTimeFormat('en-US', { timeZone: TZ, hour: '2-digit', minute: '2-digit', hour12: false }).format(new Date(iso)) : '';
const hourNow = () => Number(new Intl.DateTimeFormat('en-US', { timeZone: TZ, hour: '2-digit', hour12: false }).format(new Date())) % 24;
const longDay = (d: string) => new Intl.DateTimeFormat('en-US', { timeZone: 'UTC', weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' }).format(new Date(d + 'T12:00:00Z'));
const shiftDay = (d: string, n: number) => new Date(Date.parse(d + 'T12:00:00Z') + n * 864e5).toISOString().slice(0, 10);

// ---------- loading records ----------
type Rec = { id: string; tbl: string; site_id: string | null; parent_id: string | null; data: any; created_at: string; updated_at: string; created_by: string | null };
const COLS = 'id,tbl,site_id,parent_id,data,created_at,updated_at,created_by';
async function page(q: () => any): Promise<Rec[]> {
  const out: Rec[] = [];
  for (let from = 0; ; from += 1000) {
    const { data, error } = await q().range(from, from + 999);
    if (error) throw new Error(error.message);
    out.push(...(data || []));
    if (!data || data.length < 1000) return out;
  }
}

// everything the reports for one day need
async function loadDay(sb: any, table: string, day: string) {
  const lo = new Date(Date.parse(day + 'T00:00:00Z') - 864e5).toISOString(), hi = new Date(Date.parse(day + 'T00:00:00Z') + 2 * 864e5).toISOString();
  const recent = await page(() => sb.from(table).select(COLS).eq('deleted', false).gte('created_at', lo).lt('created_at', hi));
  const base = await page(() => sb.from(table).select(COLS).eq('deleted', false).in('tbl', ['sites', 'excavations', 'boxes', 'subunits', 'mappoints', 'surffeatures']));
  const byId = new Map<string, Rec>();
  [...base, ...recent].forEach(r => byId.set(r.id, r));
  const all = [...byId.values()];
  const today = all.filter(r => dayOf(r.created_at) === day);
  const checks = all.filter(r => r.tbl === 'daychecks' && (r.data.date || dayOf(r.created_at)) === day);
  // the bag check was scanned but never finished in the app: rebuild it from the custody log (bags placed in boxes during the check)
  if (!checks.length) {
    const ev = all.filter(r => r.tbl === 'custody' && r.data.action === 'Placed in box' && /end-of-day bag check/i.test(r.data.notes || '') && dayOf(r.data.time || r.created_at) === day)
      .sort((a, b) => (a.data.time || a.created_at).localeCompare(b.data.time || b.created_at));
    if (ev.length) {
      const scanned = ev.map(e => ({ code: e.data.item_qr, box: e.data.box_qr, time: e.data.time || e.created_at })), got = new Set(scanned.map(x => x.code));
      const expected = all.filter(r => r.tbl === 'bags' && dayOf(r.created_at) === day);
      const placedLater = new Set(all.filter(r => r.tbl === 'custody' && r.data.action === 'Placed in box').map(r => r.data.item_qr));
      const miss = expected.filter(b => !got.has(b.data.qr) && !placedLater.has(b.data.qr)).map(b => {
        const lv = b.parent_id ? byId.get(b.parent_id) : null, ex = lv?.parent_id ? byId.get(lv.parent_id) : null, st = b.site_id ? byId.get(b.site_id) : null;
        return { code: b.data.qr, by: b.created_by || '?', site: st?.data.sitename || '?', exc: ex?.data.excavation_name || '', level: lv ? `${lv.data.excavation_unit || ''} L${lv.data.levelno ?? '?'}` : '', depth: lv ? `${lv.data.top_cm ?? '?'}-${lv.data.bgscm ?? '?'} cm` : '', contents: b.data.contents || '', date: dayOf(b.created_at) };
      });
      const sitesN = [...new Set(expected.map(b => byId.get(b.site_id || '')?.data.sitename).filter(Boolean))].join(', ');
      checks.push({ id: 'from-custody', tbl: 'daychecks', site_id: null, parent_id: null, created_at: scanned[0].time, updated_at: scanned[scanned.length - 1].time, created_by: ev[0].data.to_person || ev[0].created_by,
        data: { date: day, checked_by: ev[0].data.to_person || ev[0].created_by, started: scanned[0].time, finished: scanned[scanned.length - 1].time, sites: sitesN, boxes: [...new Set(scanned.map(x => x.box))].join(', '),
          expected_n: expected.length, scanned_n: scanned.filter(x => expected.some(b => b.data.qr === x.code)).length, missing_n: miss.length, extra_n: 0, scanned, missing: miss, extras: [],
          notes: 'This bag check was scanned but not finished in the app ("Finish check & make report" was not pressed), so it was rebuilt from the custody log. Bags bagged today count as expected.', partial: true } } as Rec);
    }
  }
  // bags scanned in today's checks may have been bagged earlier: fetch those bags and their levels
  const codes = [...new Set(checks.flatMap(c => (c.data.scanned || []).map((s: any) => s.code)))];
  const have = new Set(all.filter(r => r.tbl === 'bags').map(r => r.data.qr));
  const need = codes.filter(c => !have.has(c));
  for (let i = 0; i < need.length; i += 100) {
    const bags = await page(() => sb.from(table).select(COLS).eq('deleted', false).eq('tbl', 'bags').in('data->>qr', need.slice(i, i + 100)));
    bags.forEach(b => byId.set(b.id, b));
    const lv = [...new Set(bags.map(b => b.parent_id).filter(x => x && !byId.has(x)))] as string[];
    if (lv.length) (await page(() => sb.from(table).select(COLS).in('id', lv))).forEach(l => byId.set(l.id, l));
  }
  // what is in each box now: the latest custody event per item
  const boxes = [...new Set(checks.flatMap(c => (c.data.scanned || []).map((s: any) => s.box)).filter(Boolean))] as string[];
  const custody = boxes.length ? await page(() => sb.from(table).select(COLS).eq('deleted', false).eq('tbl', 'custody').in('data->>box_qr', boxes)) : [];
  const items = [...new Set(custody.map(c => c.data.item_qr))] as string[];
  const allEv: Rec[] = [];
  for (let i = 0; i < items.length; i += 100) allEv.push(...await page(() => sb.from(table).select(COLS).eq('deleted', false).eq('tbl', 'custody').in('data->>item_qr', items.slice(i, i + 100))));
  const latest = new Map<string, Rec>();
  allEv.forEach(e => { const k = e.data.item_qr, o = latest.get(k); if (!o || (e.data.time || e.created_at) > (o.data.time || o.created_at)) latest.set(k, e); });
  const boxNow: Record<string, string[]> = {};
  latest.forEach((e, code) => { if (e.data.action === 'Placed in box' && e.data.box_qr) (boxNow[e.data.box_qr] ||= []).push(code); });
  const recs = [...byId.values()];
  return { day, recs, byId, today, checks, boxNow };
}
type Day = Awaited<ReturnType<typeof loadDay>>;

// ---------- the report contents ----------
const isUnit = (e: any) => /unit|TP/i.test(e?.excavation_type || '') && !/STP/i.test(e?.excavation_type || '');
const n0 = (v: any) => Number(v) || 0;
const dash = (v: any) => (v === null || v === undefined || v === '') ? '-' : String(v);
function summary(D: Day) {
  const get = (id: string | null) => (id && D.byId.get(id)) || null;
  const siteName = (id: string | null) => { const s = get(id); return s ? (s.data.sitename || s.data.site_code || '?') : '?'; };
  const excName = (e: Rec | null) => e ? (e.data.excavation_name || e.data.excavationid || '?') : '?';
  const kids = (tbl: string, pid: string) => D.recs.filter(r => r.tbl === tbl && r.parent_id === pid);
  const levelsToday = D.today.filter(r => r.tbl === 'levels');
  const bagsToday = D.today.filter(r => r.tbl === 'bags');
  const featsToday = D.today.filter(r => r.tbl === 'features');
  const photosToday = D.today.filter(r => r.tbl === 'photos');
  const excIds = new Set<string>();
  D.recs.filter(r => r.tbl === 'excavations' && !r.data.planned && (r.data.date === D.day || dayOf(r.created_at) === D.day)).forEach(r => excIds.add(r.id));
  D.recs.filter(r => r.tbl === 'excavations' && r.data.planned && r.data._status !== 'planned' && dayOf(r.updated_at) === D.day).forEach(r => excIds.add(r.id));
  levelsToday.forEach(l => l.parent_id && excIds.add(l.parent_id));
  const excs = [...excIds].map(get).filter(Boolean) as Rec[];
  const stps = excs.filter(e => !isUnit(e.data)), units = excs.filter(e => isUnit(e.data));
  const sites = [...new Set([...excs.map(e => e.site_id), ...D.today.map(r => r.site_id)].filter(Boolean))] as string[];
  const people = [...new Set([...D.today.map(r => r.created_by), ...D.checks.map(c => c.data.checked_by)].filter(Boolean))] as string[];
  const times = D.today.map(r => r.created_at).sort();
  const districts = [...new Set(sites.map(s => get(s)?.data.district).filter(Boolean))];
  const parishes = [...new Set(sites.map(s => get(s)?.data.parish).filter(Boolean))];
  const bagsOf = (lv: Rec) => kids('bags', lv.id).map(b => b.data.qr).filter(Boolean).join(', ') || (lv.data.bag_qr || '-');
  const levelRows = levelsToday.filter(l => isUnit(get(l.parent_id)?.data)).sort((a, b) => (excName(get(a.parent_id)) + (a.data.excavation_unit || '') + String(a.data.levelno).padStart(3, '0')).localeCompare(excName(get(b.parent_id)) + (b.data.excavation_unit || '') + String(b.data.levelno).padStart(3, '0')))
    .map(l => { const e = get(l.parent_id); return [`${siteName(e?.site_id ?? null)} ${excName(e)}${l.data.excavation_unit || ''}`, dash(l.data.levelno), `${dash(l.data.top_cm)}-${dash(l.data.bgscm)}`,
      [l.data.munsell, l.data.soil_texture].filter(Boolean).join(' ') || (l.data.soil_change ? '' : 'same as above'), l.data.artifacts ? `${l.data.field_count ?? '?'}${l.data.special_find ? ' *SF*' : ''}` : 'none', bagsOf(l), dash(l.created_by)]; });
  const stpRows = stps.sort((a, b) => excName(a).localeCompare(excName(b), undefined, { numeric: true })).map(e => {
    const lv = kids('levels', e.id), cnt = lv.reduce((s, l) => s + n0(l.data.field_count), 0), sf = lv.some(l => l.data.special_find);
    const depth = e.data.depthcm ?? (lv.length ? Math.max(...lv.map(l => n0(l.data.bgscm))) : null);
    const result = e.data.not_excavated_reason ? `not dug: ${e.data.not_excavated_reason}` : e.data.positive || cnt > 0 ? 'positive' : lv.length || e.data._status === 'complete' ? 'negative' : 'in progress';
    const bags = lv.flatMap(l => kids('bags', l.id).map(b => b.data.qr)).filter(Boolean).join(', ') || '-';
    return [excName(e), siteName(e.site_id), dash(depth), result, cnt ? `${cnt}${sf ? ' *SF*' : ''}` : '-', bags, dash(e.data.crew || e.created_by)];
  });
  const sfRows = levelsToday.filter(l => l.data.special_find).map(l => { const e = get(l.parent_id); return [`${siteName(e?.site_id ?? null)} ${excName(e)} ${l.data.excavation_unit || ''} L${dash(l.data.levelno)} (${dash(l.data.top_cm)}-${dash(l.data.bgscm)} cm)`, dash(l.data.special_find_desc), bagsOf(l), photosToday.some(p => p.parent_id === l.id && /special|in situ/i.test(p.data.kind || '')) ? 'yes' : 'no']; });
  const featRows = featsToday.map(f => { const e = get(f.parent_id); const ph = photosToday.filter(p => p.parent_id === f.id).map(p => p.data.kind).filter(Boolean);
    return [`Fea. ${dash(f.data.featurnumbersite)}`, `${siteName(e?.site_id ?? null)} ${excName(e)}${f.data.excavation_unit || ''}${f.data.levelno != null && f.data.levelno !== '' ? ' L' + f.data.levelno : ''}`, f.data.feature_type === 'Other' ? dash(f.data.feature_type_other) : dash(f.data.feature_type), dash(f.data.munsell), dash(f.data.description), ph.length ? [...new Set(ph)].join(', ') : 'none']; });
  const open: string[] = [];
  units.filter(u => u.data._status !== 'complete').forEach(u => open.push(`${siteName(u.site_id)} ${excName(u)} still open (deepest level ${Math.max(0, ...kids('levels', u.id).map(l => n0(l.data.bgscm)))} cmbs)`));
  stps.filter(s => s.data._status === 'open').forEach(s => open.push(`${siteName(s.site_id)} ${excName(s)} not finished`));
  sites.forEach(s => { const left = D.recs.filter(r => r.tbl === 'excavations' && r.site_id === s && r.data.planned && r.data._status === 'planned').length; if (left) open.push(`${siteName(s)}: ${left} planned STP${left > 1 ? 's' : ''} not dug yet`); });
  D.checks.forEach(c => (c.data.missing || []).forEach((m: any) => open.push(`Missing bag ${m.code} (${m.by || '?'}): ${m.site} ${m.exc} ${m.level}`)));
  const notes = D.checks.map(c => c.data.notes).filter(Boolean);
  return { sites: sites.map(siteName), districts, parishes, people, hours: times.length ? `${timeOf(times[0])} - ${timeOf(times[times.length - 1])}` : '-',
    counts: [stps.length + (stps.length ? ` (${stpRows.filter(r => r[3] === 'positive').length} positive)` : ''), String(units.length), String(levelsToday.length), String(bagsToday.length), String(sfRows.length), String(featRows.length), String(photosToday.length)],
    levelRows, stpRows, sfRows, featRows, open, notes, active: D.today.length > 0 };
}
function bagInfo(D: Day, code: string) {
  const b = D.recs.find(r => r.tbl === 'bags' && r.data.qr === code); if (!b) return null;
  const lv = b.parent_id ? D.byId.get(b.parent_id) : null, ex = lv?.parent_id ? D.byId.get(lv.parent_id) : null, s = b.site_id ? D.byId.get(b.site_id) : null;
  return `${s?.data.sitename || '?'} ${ex ? (ex.data.excavation_name || '') : ''} ${lv ? `${lv.data.excavation_unit || ''} L${lv.data.levelno ?? '?'} (${lv.data.top_cm ?? '?'}-${lv.data.bgscm ?? '?'})` : ''}${b.data.contents ? ' · ' + b.data.contents : ''}`.replace(/\s+/g, ' ').trim();
}

// ---------- a small PDF table writer (letter size) ----------
// the app's colours: crimson #CE181E, dark crimson #610B0E, warm greys
const GREEN = rgb(0.380, 0.043, 0.055), ACC = rgb(0.808, 0.094, 0.118), LIGHT = rgb(0.969, 0.957, 0.949), GRID = rgb(0.847, 0.800, 0.784), RED = rgb(0.702, 0.149, 0.118), GREY = rgb(0.365, 0.333, 0.333);
const EXTRA = '–—‘’“”•…€™‚„†‡ˆ‰Š‹ŒŽ˜šœžŸ';
const clean = (s: any) => String(s ?? '').replace(/→/g, '->').replace(/✓/g, 'OK').replace(/[⚠]/g, '!').replace(/[^\n\x20-\x7e\xa0-\xff]/g, ch => EXTRA.includes(ch) ? ch : '?');
async function newPdf(title: string, mode: string, made: string) {
  const doc = await PDFDocument.create(); doc.setTitle(title); doc.setAuthor('KNF Field Data app');
  const F = await doc.embedFont(StandardFonts.Helvetica), FB = await doc.embedFont(StandardFonts.HelveticaBold);
  const W = 612, H = 792, M = 43, BOT = 50;
  let pg = doc.addPage([W, H]), y = H - 40;
  const lines = (t: string, f: any, sz: number, w: number) => {
    const out: string[] = [];
    clean(t).split('\n').forEach(par => { let cur = ''; par.split(/\s+/).forEach(word => {
      let wd = word; while (f.widthOfTextAtSize(wd, sz) > w && wd.length > 1) { let k = wd.length - 1; while (k > 1 && f.widthOfTextAtSize(wd.slice(0, k), sz) > w) k--; if (cur) { out.push(cur); cur = ''; } out.push(wd.slice(0, k)); wd = wd.slice(k); }
      const tryS = cur ? cur + ' ' + wd : wd; if (f.widthOfTextAtSize(tryS, sz) <= w) cur = tryS; else { if (cur) out.push(cur); cur = wd; } }); out.push(cur); });
    return out;
  };
  const room = (h: number) => { if (y - h < BOT) { pg = doc.addPage([W, H]); y = H - 40; return true; } return false; };
  const text = (t: string, o: { sz?: number; bold?: boolean; color?: any; gap?: number } = {}) => {
    const sz = o.sz || 9, f = o.bold ? FB : F, L = lines(t, f, sz, W - 2 * M);
    L.forEach(l => { room(sz * 1.35); pg.drawText(l, { x: M, y: y - sz, size: sz, font: f, color: o.color || rgb(0, 0, 0) }); y -= sz * 1.35; });
    y -= o.gap ?? 2;
  };
  const h1 = (t: string) => { room(60); pg.drawRectangle({ x: M, y: y - 4, width: W - 2 * M, height: 3, color: ACC }); y -= 10; text(t, { sz: 16, bold: true, color: GREEN, gap: 2 }); if (mode === 'test') text('TEST MODE DATA', { sz: 9, bold: true, color: RED, gap: 4 }); };
  const h2 = (t: string) => { room(75); y -= 6; text(t, { sz: 11.5, bold: true, color: ACC, gap: 3 }); };
  const table = (head: string[], rows: string[][], widths: number[], hl: Record<number, any> = {}) => {
    const tot = widths.reduce((a, b) => a + b, 0), cw = widths.map(w => w / tot * (W - 2 * M)), sz = 8.3, lh = sz * 1.3, pad = 3;
    const rowH = (cells: string[], f: any) => Math.max(...cells.map((c, i) => lines(c, f, sz, cw[i] - 2 * pad).length)) * lh + 2 * pad;
    const draw = (cells: string[], header: boolean, bg: any) => {
      const f = header ? FB : F, h = rowH(cells, f);
      let x = M; pg.drawRectangle({ x: M, y: y - h, width: W - 2 * M, height: h, color: bg });
      cells.forEach((c, i) => { pg.drawRectangle({ x, y: y - h, width: cw[i], height: h, borderColor: GRID, borderWidth: 0.4 });
        lines(c, f, sz, cw[i] - 2 * pad).forEach((l, k) => pg.drawText(l, { x: x + pad, y: y - pad - sz - k * lh + 1, size: sz, font: f, color: header ? rgb(1, 1, 1) : rgb(0, 0, 0) })); x += cw[i]; });
      y -= h;
    };
    room(rowH(head, FB) + (rows[0] ? rowH(rows[0], F) : 0)); draw(head, true, GREEN);
    rows.forEach((r, i) => { if (room(rowH(r, F))) draw(head, true, GREEN); draw(r, false, hl[i] || (i % 2 ? LIGHT : rgb(1, 1, 1))); });
    y -= 4;
  };
  const info = (pairs: [string, string][]) => table(pairs.filter((_, i) => i % 2 === 0).map(p => p[0]), [pairs.filter((_, i) => i % 2 === 0).map(p => p[1])], pairs.filter((_, i) => i % 2 === 0).map(() => 1));
  const finish = async () => {
    const pages = doc.getPages();
    pages.forEach((p, i) => { p.drawText(clean(`KNF Phase II field data app${mode === 'test' ? ' · TEST MODE' : ''} · made ${made}`), { x: M, y: 30, size: 7.5, font: F, color: GREY });
      const s = `Page ${i + 1} of ${pages.length}`; p.drawText(s, { x: W - M - F.widthOfTextAtSize(s, 7.5), y: 30, size: 7.5, font: F, color: GREY }); });
    return await doc.save();
  };
  // reserve h points of the page and draw on it: fn(page, left x, top y)
  const block = (h: number, fn: (p: any, x: number, top: number) => void) => { room(h); fn(pg, M, y); y -= h; };
  // photos two to a row
  let col = 0, rowH = 0;
  const photo = async (bytes: Uint8Array, caption: string) => {
    let img: any; try { img = await doc.embedJpg(bytes); } catch (_) { try { img = await doc.embedPng(bytes); } catch (_) { return false; } }
    const bw = (W - 2 * M - 12) / 2, bh = 200, sc = Math.min(bw / img.width, bh / img.height), w = img.width * sc, h = img.height * sc;
    if (col === 0) { room(bh + 30); rowH = 0; }
    const x = M + col * (bw + 12);
    pg.drawImage(img, { x: x + (bw - w) / 2, y: y - h, width: w, height: h });
    lines(caption, F, 7.5, bw).slice(0, 3).forEach((l, k) => pg.drawText(l, { x, y: y - h - 10 - k * 9, size: 7.5, font: F, color: GREY }));
    rowH = Math.max(rowH, h + 14 + 9 * Math.min(3, lines(caption, F, 7.5, bw).length));
    if (++col === 2) { col = 0; y -= rowH + 8; }
    return true;
  };
  const endPhotos = () => { if (col) { col = 0; y -= rowH + 8; } };
  return { text, h1, h2, table, info, finish, block, photo, endPhotos, F, FB, W, M, RED };
}

// plan of each unit worked today: subunits opened today and subunits dug today are highlighted
const NEW = rgb(0.96, 0.62, 0.2), DUG = rgb(0.42, 0.68, 0.36), BOTH = rgb(0.85, 0.75, 0.25), OLD = rgb(0.9, 0.9, 0.9);
function unitPlans(D: Day, P: any) {
  const get = (id: string | null) => (id && D.byId.get(id)) || null;
  const lvToday = D.today.filter(r => r.tbl === 'levels');
  const unitIds = new Set<string>();
  lvToday.forEach(l => { const e = get(l.parent_id); if (e && isUnit(e.data)) unitIds.add(e.id); });
  D.today.filter(r => r.tbl === 'subunits').forEach(s => s.parent_id && unitIds.add(s.parent_id));
  const units = [...unitIds].map(get).filter(Boolean) as Rec[];
  if (!units.length) return;
  P.h2('Unit plans');
  P.text('Orange = subunit opened today · green = subunit excavated today (levels shown) · yellow = both · grey = earlier. Unit grid, north up, datum marked.', { sz: 7.5, gap: 4 });
  units.forEach(u => {
    const subs = D.recs.filter(r => r.tbl === 'subunits' && r.parent_id === u.id);
    const parts = subs.flatMap(s => (Array.isArray(s.data.parts) ? s.data.parts : []).map((p: any) => ({ ...p, s })));
    if (!parts.length) return;
    const x0 = Math.min(0, ...parts.map((p: any) => +p.x)), y0 = Math.min(0, ...parts.map((p: any) => +p.y)), x1 = Math.max(...parts.map((p: any) => +p.x + +p.w)), y1 = Math.max(...parts.map((p: any) => +p.y + +p.h));
    const maxW = 300, maxH = 200, sc = Math.min(maxW / (x1 - x0), maxH / (y1 - y0), 80), h = (y1 - y0) * sc + 46;
    const site = get(u.site_id)?.data.sitename || '?';
    P.block(h + 6, (pg: any, L: number, top: number) => {
      pg.drawText(clean(`${site} ${u.data.excavation_name || ''} (${subs.length} subunit${subs.length === 1 ? '' : 's'})`), { x: L, y: top - 10, size: 9, font: P.FB });
      const ox = L + 10, oy = top - 22 - (y1 - y0) * sc, X = (m: number) => ox + (m - x0) * sc, Y = (m: number) => oy + (m - y0) * sc;
      parts.forEach((p: any) => {
        const s = p.s, letter = String(s.data.letter || '').toUpperCase();
        const isNew = s.data.opened === D.day || dayOf(s.created_at) === D.day;
        const lv = lvToday.filter(l => l.parent_id === u.id && String(l.data.excavation_unit || '').toUpperCase() === letter);
        const col = isNew && lv.length ? BOTH : isNew ? NEW : lv.length ? DUG : OLD;
        pg.drawRectangle({ x: X(+p.x), y: Y(+p.y), width: +p.w * sc, height: +p.h * sc, color: col, borderColor: rgb(0.2, 0.2, 0.2), borderWidth: 0.8 });
      });
      subs.forEach(s => { const ps = Array.isArray(s.data.parts) ? s.data.parts : []; if (!ps.length) return; const p = ps[0], letter = String(s.data.letter || '').toUpperCase();
        const lv = lvToday.filter(l => l.parent_id === u.id && String(l.data.excavation_unit || '').toUpperCase() === letter).map(l => +l.data.levelno).sort((a, b) => a - b);
        const cx = X(+p.x + +p.w / 2), cy = Y(+p.y + +p.h / 2);
        pg.drawText(letter, { x: cx - P.FB.widthOfTextAtSize(letter, 11) / 2, y: cy - 2, size: 11, font: P.FB });
        if (lv.length) { const t = `L${lv[0]}${lv.length > 1 ? '-' + lv[lv.length - 1] : ''}`; pg.drawText(t, { x: cx - P.F.widthOfTextAtSize(t, 7.5) / 2, y: cy - 12, size: 7.5, font: P.F }); } });
      pg.drawCircle({ x: X(0), y: Y(0), size: 3, color: rgb(0.7, 0.1, 0.1) });
      pg.drawText('datum', { x: X(0) + 4, y: Y(0) - 9, size: 6.5, font: P.F, color: rgb(0.7, 0.1, 0.1) });
      const ax = X(x1) + 22, ay = Y(y1) - 2; pg.drawLine({ start: { x: ax, y: ay - 22 }, end: { x: ax, y: ay }, thickness: 1 }); pg.drawText('N', { x: ax - 3, y: ay + 3, size: 8, font: P.FB });
      const sb = X(x0), sy = oy - 22; pg.drawLine({ start: { x: sb, y: sy }, end: { x: sb + sc, y: sy }, thickness: 1.2 }); pg.drawText('1 m', { x: sb + sc + 4, y: sy - 3, size: 7, font: P.F });
    });
  });
}
// photos of today's special finds and features (from the photos bucket)
async function findPhotos(sb: any, D: Day, P: any, mode: string) {
  const get = (id: string | null) => (id && D.byId.get(id)) || null;
  const targets = new Map<string, string>();
  D.today.filter(r => r.tbl === 'levels' && r.data.special_find).forEach(l => { const e = get(l.parent_id); targets.set(l.id, `Special find · ${get(e?.site_id ?? null)?.data.sitename || ''} ${e?.data.excavation_name || ''} ${l.data.excavation_unit || ''} L${l.data.levelno ?? '?'}`); });
  D.today.filter(r => r.tbl === 'features').forEach(f => { const e = get(f.parent_id); targets.set(f.id, `Feature ${f.data.featurnumbersite ?? '?'} · ${get(e?.site_id ?? null)?.data.sitename || ''} ${e?.data.excavation_name || ''}`); });
  const photos = D.recs.filter(r => r.tbl === 'photos' && r.parent_id && targets.has(r.parent_id) && r.data.path)
    .filter(p => !(D.byId.get(p.parent_id!)?.tbl === 'levels') || /special|in situ/i.test(p.data.kind || ''));
  if (!photos.length) return;
  P.h2('Photos: special finds & features');
  let missing = 0, shown = 0;
  for (const p of photos.slice(0, 24)) {
    const { data } = await sb.storage.from('photos').download((mode === 'test' ? 'test/' : '') + p.data.path);
    if (!data) { missing++; continue; }
    const ok = await P.photo(new Uint8Array(await data.arrayBuffer()), `${targets.get(p.parent_id!)} · ${p.data.kind || 'Photo'}${p.data.caption ? ' · ' + p.data.caption : ''}`);
    if (ok) shown++; else missing++;
  }
  P.endPhotos();
  if (missing) P.text(`${missing} photo${missing > 1 ? 's' : ''} not uploaded yet (the phone has not synced its photos).`, { sz: 7.5 });
  if (photos.length > 24) P.text(`${photos.length - 24} more photos are in the app.`, { sz: 7.5 });
}

async function summaryPdf(D: Day, mode: string, sb: any) {
  const S = summary(D), made = `${longDay(dayOf(new Date().toISOString()))} ${timeOf(new Date().toISOString())}`;
  const P = await newPdf(`KNF daily field summary ${D.day}`, mode, made);
  P.h1('KNF Phase II - Daily Field Summary');
  P.info([['Date', longDay(D.day)], ['', ''], ['District', S.districts.join(', ') || '-'], ['', ''], ['Parish', S.parishes.join(', ') || '-'], ['', ''], ['First - last record', S.hours], ['', '']]);
  P.text(`Sites / areas worked: ${S.sites.join(', ') || '-'}`, { gap: 1 });
  P.text(`Recorded by: ${S.people.join(', ') || '-'}`, { gap: 4 });
  P.h2('Day at a glance');
  P.table(['STPs dug', 'Units worked', 'Levels recorded', 'Bags', 'Special finds', 'Features', 'Photos'], [S.counts], [1, 1, 1, 1, 1, 1, 1]);
  if (S.notes.length) { P.h2('Notes'); S.notes.forEach(n => P.text(n)); }
  P.h2('Units & levels');
  if (S.levelRows.length) P.table(['Unit / EU', 'Level', 'Depth (cmbs)', 'Soil', 'Field count', 'Bag', 'Recorded by'], S.levelRows, [1.3, 0.45, 0.7, 1.4, 0.7, 1.1, 0.9]); else P.text('No unit levels recorded.');
  unitPlans(D, P);
  P.h2('STPs');
  if (S.stpRows.length) P.table(['STP', 'Site / area', 'Depth', 'Result', 'Field count', 'Bags', 'Excavator'], S.stpRows, [0.9, 0.9, 0.5, 1.3, 0.65, 1.2, 0.9]); else P.text('No STPs recorded.');
  P.h2('Special finds');
  if (S.sfRows.length) P.table(['Provenience', 'Description', 'Bag', 'Photo'], S.sfRows, [1.8, 3, 1, 0.5]); else P.text('None.');
  P.h2('Features');
  if (S.featRows.length) P.table(['Feature', 'Unit / level', 'Type', 'Munsell', 'Description', 'Photos'], S.featRows, [0.6, 1.4, 0.9, 0.9, 1.8, 1]); else P.text('None.');
  await findPhotos(sb, D, P, mode);
  P.h2('Still open');
  if (S.open.length) S.open.forEach(o => P.text('• ' + o, { gap: 1 })); else P.text('Nothing left open.');
  P.text('Records still saved as drafts on a phone are not on the server and are not in this report.', { sz: 7.5, color: GREY, gap: 0 });
  return { pdf: await P.finish(), S };
}

// ---------- the Word report: one section per site ----------
const numSort = (a: string, b: string) => a.localeCompare(b, undefined, { numeric: true });
const soilOf = (l: Rec) => [l.data.munsell, l.data.soil_texture].filter(Boolean).join(' ').trim();
function rangeTxt(a: number[]) { const v = a.filter(x => Number.isFinite(x)); if (!v.length) return ''; const lo = Math.min(...v), hi = Math.max(...v); return lo === hi ? `${lo}` : `${lo}-${hi}`; }
function plural(n: number, w: string, ws = w + 's') { return `${n} ${n === 1 ? w : ws}`; }
// "0-20 10YR 4/2 sandy loam; 20-45 10YR 6/4 loamy sand": consecutive levels with the same soil merged
function soilSeq(levels: Rec[]) {
  const lv = [...levels].sort((a, b) => n0(a.data.top_cm) - n0(b.data.top_cm)), out: { top: number; bot: number; s: string }[] = [];
  let last = '';
  lv.forEach(l => { const s0 = soilOf(l) || last; last = s0; const o = out[out.length - 1];
    if (o && o.s === s0) o.bot = n0(l.data.bgscm); else out.push({ top: n0(l.data.top_cm), bot: n0(l.data.bgscm), s: s0 || '?' }); });
  return out.map(o => `${o.top}-${o.bot}: ${o.s}`).join('; ');
}
function soilsText(levels: Rec[], ends: number[]) {
  const out: string[] = [];
  if (!levels.length) return ['No levels recorded yet.'];
  const cap = (x: string) => x ? x[0].toUpperCase() + x.slice(1).toLowerCase() : x;
  const mval = (m: string) => { const x = /\s(\d+(?:\.\d+)?)\/(\d+)/.exec(m || ''); return x ? +x[1] : null; };
  const zones: [string, (l: Rec) => boolean][] = [['0-20 cmbs', l => n0(l.data.top_cm) < 20], ['20-50 cmbs', l => n0(l.data.top_cm) >= 20 && n0(l.data.top_cm) < 50], ['50 cmbs and deeper', l => n0(l.data.top_cm) >= 50]];
  for (const [label, f] of zones) {
    const z = levels.filter(f); if (!z.length) continue;
    const tex = new Map<string, number>(); z.forEach(l => { const t = (l.data.soil_texture || '').toLowerCase(); if (t) tex.set(t, (tex.get(t) || 0) + 1); });
    const tt = [...tex].sort((a, b) => b[1] - a[1]), withTex = tt.reduce((a, x) => a + x[1], 0);
    const texTxt = !tt.length ? 'texture not recorded' : tt[0][1] / withTex > 0.5 ? `mostly ${tt[0][0]} (${tt[0][1]} of ${withTex})${tt.length > 1 ? `, also ${tt.slice(1, 3).map(([k, n]) => `${k} (${n})`).join(', ')}` : ''}` : tt.slice(0, 3).map(([k, n]) => `${k} (${n})`).join(', ');
    const cols = z.map(l => l.data.munsell).filter(Boolean) as string[];
    let colTxt = '';
    if (cols.length) {
      const hues = new Map<string, number>(); cols.forEach(c => { const h = c.split(/\s/)[0]; hues.set(h, (hues.get(h) || 0) + 1); });
      const byVal = cols.filter(c => mval(c) != null).sort((a, b) => (mval(a) as number) - (mval(b) as number));
      const top = [...hues].sort((a, b) => b[1] - a[1])[0];
      colTxt = `colours ${top[1] === cols.length ? 'all' : 'mainly'} ${top[0]}${byVal.length > 1 && byVal[0] !== byVal[byVal.length - 1] ? `, from ${byVal[0]} (darkest) to ${byVal[byVal.length - 1]} (lightest)` : byVal.length ? `, ${byVal[0]}` : ''}`;
    }
    out.push(`${label} (${plural(z.length, 'level')}): ${cap(texTxt)}${colTxt ? '; ' + colTxt : ''}.`);
  }
  const cols = new Set(levels.map(l => l.data.munsell).filter(Boolean)), tex = new Set(levels.map(l => (l.data.soil_texture || '').toLowerCase()).filter(Boolean));
  const changes = levels.filter(l => l.data.soil_change).map(l => n0(l.data.top_cm));
  const v: string[] = [`${plural(cols.size, 'Munsell colour')} and ${plural(tex.size, 'texture')} were recorded`];
  if (changes.length) v.push(`a soil change was noted ${plural(changes.length, 'time')}, at ${rangeTxt(changes)} cmbs (average ${Math.round(changes.reduce((a, b) => a + b, 0) / changes.length)})`);
  if (ends.length) v.push(`excavations ended at ${rangeTxt(ends)} cmbs (average ${Math.round(ends.reduce((a, b) => a + b, 0) / ends.length)})`);
  out.push('Variation: ' + v.join('; ') + '.');
  const mot = levels.filter(l => l.data.munsell2).length; if (mot) out.push(`A second colour (mottles or inclusions) was recorded in ${plural(mot, 'level')}: ${[...new Set(levels.map(l => l.data.munsell2).filter(Boolean))].slice(0, 5).join(', ')}.`);
  return out;
}
async function siteSections(D: Day, sb: any, mode: string) {
  const get = (id: string | null) => (id && D.byId.get(id)) || null;
  const kids = (tbl: string, pid: string) => D.recs.filter(r => r.tbl === tbl && r.parent_id === pid);
  const excName = (e: Rec | null) => e ? (e.data.excavation_name || e.data.excavationid || '?') : '?';
  const lvToday = D.today.filter(r => r.tbl === 'levels');
  const excToday = new Set<string>();
  D.recs.filter(r => r.tbl === 'excavations' && !r.data.planned && (r.data.date === D.day || dayOf(r.created_at) === D.day)).forEach(r => excToday.add(r.id));
  D.recs.filter(r => r.tbl === 'excavations' && r.data.planned_dug && dayOf(r.updated_at) === D.day).forEach(r => excToday.add(r.id));
  lvToday.forEach(l => l.parent_id && excToday.add(l.parent_id));
  const siteIds = [...new Set([...[...excToday].map(id => get(id)?.site_id), ...D.today.filter(r => r.site_id && r.tbl !== 'sites').map(r => r.site_id)].filter(Boolean))] as string[];
  const out: SiteSection[] = [];
  for (const sid of siteIds.sort((a, b) => numSort(get(a)?.data.sitename || '', get(b)?.data.sitename || ''))) {
    const site = get(sid), sn = site?.data.sitename || '?';
    const excs = [...excToday].map(get).filter((e): e is Rec => !!e && e.site_id === sid);
    const stps = excs.filter(e => !isUnit(e.data)).sort((a, b) => numSort(excName(a), excName(b))), units = excs.filter(e => isUnit(e.data)).sort((a, b) => numSort(excName(a), excName(b)));
    const lvOf = (e: Rec) => kids('levels', e.id);
    const cnt = (e: Rec) => lvOf(e).reduce((a, l) => a + n0(l.data.field_count), 0);
    const result = (e: Rec) => e.data.not_excavated_reason && !lvOf(e).length ? 'not dug' : (e.data.positive || cnt(e) > 0 || lvOf(e).some(l => l.data.artifacts)) ? 'positive' : (lvOf(e).length && (e.data._status === 'complete' || lvOf(e).some(l => l.data.terminal_level))) ? 'negative' : 'in progress';
    const pos = stps.filter(e => result(e) === 'positive'), neg = stps.filter(e => result(e) === 'negative'), nod = stps.filter(e => result(e) === 'not dug'), prog = stps.filter(e => result(e) === 'in progress');
    const artDepth = (e: Rec) => rangeTxt(lvOf(e).filter(l => l.data.artifacts).flatMap(l => [n0(l.data.top_cm), n0(l.data.bgscm)]));
    // summary
    const summ: string[] = [];
    const lvUnits = lvToday.filter(l => units.some(u => u.id === l.parent_id));
    summ.push(`${stps.length ? `${plural(stps.length, 'STP')} worked today` : 'No STPs today'}${units.length ? `; ${plural(units.length, 'unit')} worked (${plural(lvUnits.length, 'level')})` : ''}.`);
    const allStps = D.recs.filter(r => r.tbl === 'excavations' && r.site_id === sid && !isUnit(r.data) && !r.data.planned), allPos = allStps.filter(e => result(e) === 'positive').length;
    const planned = D.recs.filter(r => r.tbl === 'excavations' && r.site_id === sid && r.data.planned && !r.data.planned_dug).length;
    if (allStps.length > stps.length || planned) summ.push(`At this site so far: ${plural(allStps.length, 'STP')} (${allPos} positive)${planned ? `, ${planned} planned STP${planned > 1 ? 's' : ''} not dug yet` : ''}.`);
    // positive / negative
    const pn: string[] = [];
    if (stps.length) {
      pn.push(`${plural(stps.length, 'STP')}: ${pos.length} positive, ${neg.length} negative${nod.length ? `, ${nod.length} not dug` : ''}${prog.length ? `, ${prog.length} not finished` : ''}${stps.length - nod.length - prog.length ? ` (${Math.round(pos.length / Math.max(1, stps.length - nod.length - prog.length) * 100)}% of those dug were positive)` : ''}.`);
      if (pos.length) pn.push('Positive: ' + pos.map(e => `${excName(e)} (${plural(cnt(e), 'artifact')}${artDepth(e) ? `, ${artDepth(e)} cmbs` : ''})`).join('; ') + '.');
      if (neg.length) pn.push('Negative: ' + neg.map(excName).join(', ') + '.');
      if (nod.length) pn.push('Not dug: ' + nod.map(e => `${excName(e)} (${e.data.not_excavated_reason})`).join('; ') + '.');
      if (prog.length) pn.push('Not finished: ' + prog.map(excName).join(', ') + '.');
      const artLv = stps.flatMap(lvOf).filter(l => l.data.artifacts);
      if (artLv.length) { const bins = new Map<string, number>(); artLv.forEach(l => { const k = `${l.data.top_cm}-${l.data.bgscm}`; bins.set(k, (bins.get(k) || 0) + Math.max(1, n0(l.data.field_count))); }); const best = [...bins].sort((a, b) => b[1] - a[1])[0];
        pn.push(`STP artifacts came from ${rangeTxt(artLv.flatMap(l => [n0(l.data.top_cm), n0(l.data.bgscm)]))} cmbs; the most from ${best[0]} cmbs.`); }
    }
    units.forEach(u => { const lv = lvToday.filter(l => l.parent_id === u.id), c = lv.reduce((a, l) => a + n0(l.data.field_count), 0);
      pn.push(`${excName(u)}: ${plural(lv.length, 'level')} today${lv.length ? ` (${rangeTxt(lv.flatMap(l => [n0(l.data.top_cm), n0(l.data.bgscm)]))} cmbs)` : ''}, ${plural(c, 'artifact')} in the field count; ${u.data._status === 'complete' ? 'closed out' : 'still open'}.`); });
    if (!pn.length) pn.push('No excavations today.');
    // soils from every level of the STPs and units worked today
    const lvAll = excs.flatMap(lvOf);
    const ends = stps.filter(e => lvOf(e).length).map(e => n0(e.data.depthcm) || Math.max(...lvOf(e).map(l => n0(l.data.bgscm))));
    const soils = soilsText(lvAll, ends);
    soils.push('(Written from the level records. Add field observations: horizons, clay, gravels, disturbance, water table.)');
    // tables
    const bagsOf = (l: Rec) => kids('bags', l.id).map(b => b.data.qr).filter(Boolean);
    const stpRows = stps.map(e => [excName(e), dash(e.data.depthcm ?? (lvOf(e).length ? Math.max(...lvOf(e).map(l => n0(l.data.bgscm))) : '')), result(e) === 'not dug' ? `not dug: ${e.data.not_excavated_reason}` : result(e), cnt(e) ? String(cnt(e)) + (lvOf(e).some(l => l.data.special_find) ? ' (special find)' : '') : '-', soilSeq(lvOf(e)) || '-', lvOf(e).flatMap(bagsOf).join(', ') || '-', dash(e.data.crew || e.created_by)]);
    const unitRows = lvUnits.sort((a, b) => numSort(excName(get(a.parent_id)) + (a.data.excavation_unit || '') + String(a.data.levelno).padStart(3, '0'), excName(get(b.parent_id)) + (b.data.excavation_unit || '') + String(b.data.levelno).padStart(3, '0')))
      .map(l => [`${excName(get(l.parent_id))} ${l.data.excavation_unit || ''}`, dash(l.data.levelno), `${dash(l.data.top_cm)}-${dash(l.data.bgscm)}`, soilOf(l) || (l.data.soil_change ? '' : 'same as above'), l.data.artifacts ? `${l.data.field_count ?? '?'}${l.data.special_find ? ' (SF)' : ''}` : 'none', bagsOf(l).join(', ') || dash(l.data.bag_qr), dash(l.created_by)]);
    const sfRows = lvToday.filter(l => l.data.special_find && excs.some(e => e.id === l.parent_id)).map(l => { const e = get(l.parent_id); return [`${excName(e)} ${l.data.excavation_unit || ''} L${dash(l.data.levelno)} (${dash(l.data.top_cm)}-${dash(l.data.bgscm)} cm)`, dash(l.data.special_find_desc), bagsOf(l).join(', ') || '-', D.recs.some(p => p.tbl === 'photos' && p.parent_id === l.id) ? 'yes' : 'no']; });
    const featRows = D.today.filter(f => f.tbl === 'features' && f.site_id === sid).map(f => { const e = get(f.parent_id); return [`Fea. ${dash(f.data.featurnumbersite)}`, `${excName(e)}${f.data.excavation_unit || ''}${f.data.levelno != null && f.data.levelno !== '' ? ' L' + f.data.levelno : ''}`, f.data.feature_type === 'Other' ? dash(f.data.feature_type_other) : dash(f.data.feature_type), dash(f.data.munsell), dash(f.data.description), D.recs.some(p => p.tbl === 'photos' && p.parent_id === f.id) ? 'yes' : 'no']; });
    const open: string[] = [];
    units.filter(u => u.data._status !== 'complete').forEach(u => open.push(`${excName(u)} still open (deepest level ${Math.max(0, ...lvOf(u).map(l => n0(l.data.bgscm)))} cmbs)`));
    stps.filter(e => e.data._status !== 'complete' && result(e) !== 'not dug').forEach(e => open.push(`${excName(e)} not closed out${(e.data._missing || []).length ? ': ' + e.data._missing.slice(0, 3).join('; ') : ''}`));
    // map: every excavation at the site, today's ringed; surface features; boundary points
    const P = (d: any) => { const lat = Number(d.lat), lon = Number(d.lon); if (Number.isFinite(lat) && Number.isFinite(lon) && lat) return toUTM(lat, lon); const e = Number(d.utme), n = Number(d.utmn); return e > 1e5 && n > 1e6 ? { e, n } : null; };
    const pts: MapPt[] = [], shapes: MapShape[] = [];
    D.recs.filter(r => r.tbl === 'excavations' && r.site_id === sid).forEach(e => {
      if (e.data.planned && !e.data.planned_dug) { const te = Number(e.data.target_e), tn = Number(e.data.target_n); if (te > 1e5) pts.push({ e: te, n: tn, kind: 'planned', label: excName(e) }); return; }
      const q = P(e.data); if (!q) return; const r = result(e);
      pts.push({ ...q, kind: isUnit(e.data) ? 'unit' : r === 'positive' ? 'stp+' : r === 'negative' ? 'stp-' : r === 'not dug' ? 'nodig' : 'stp0', label: excName(e).replace(/^STP\s*/i, isUnit(e.data) ? '' : ''), today: excToday.has(e.id) });
    });
    D.recs.filter(r => r.tbl === 'mappoints' && r.site_id === sid).forEach(m => { const q = P(m.data); if (!q) return; pts.push({ ...q, kind: m.data.kind === 'Boundary' ? 'bnd' : 'point', label: m.data.kind === 'Boundary' ? '' : (m.data.label || m.data.kind || '') }); });
    D.recs.filter(r => r.tbl === 'surffeatures' && r.site_id === sid).forEach(f => {
      const ol = Array.isArray(f.data.outline) ? f.data.outline : []; if (ol.length > 1 && f.data.shape !== 'Point only') shapes.push({ closed: !String(f.data.shape || 'Outline').startsWith('Line'), pts: ol.map((q: number[]) => toUTM(q[0], q[1])) });
      const q = P(f.data) || (ol.length ? toUTM(ol.reduce((a: number, x: number[]) => a + x[0], 0) / ol.length, ol.reduce((a: number, x: number[]) => a + x[1], 0) / ol.length) : null); if (q) pts.push({ ...q, kind: 'sf', label: 'SF' + (f.data.sf_no ?? '') });
    });
    let map: Img | null = null;
    if (pts.filter(p => p.kind !== 'planned').length) { const png = await siteMapPng(`${sn} - ${D.day}`, pts, shapes); if (png) map = { bytes: png, w: 1400, h: 1000, type: 'png', caption: `${sn}: excavations to date (ringed = worked today). Labels are STP numbers. Positions from the app's GPS captures; not a survey-grade map.` }; }
    // maps the crew made and attached to the site as "Site map" photos (the newest two)
    const userMaps: Img[] = [];
    const { data: mp } = await sb.from(mode === 'test' ? 'records_test' : 'records').select('id,data,created_at').eq('deleted', false).eq('tbl', 'photos').eq('parent_id', sid).order('created_at', { ascending: false }).limit(10);
    for (const m of (mp || []).filter((m: any) => /map/i.test(m.data?.kind || '') && m.data?.path).slice(0, 2)) {
      const { data } = await sb.storage.from('photos').download((mode === 'test' ? 'test/' : '') + m.data.path); if (!data) continue;
      const b = new Uint8Array(await data.arrayBuffer()), sz = imageSize(b); if (sz) userMaps.push({ bytes: b, ...sz, caption: `${sn}: ${m.data.caption || 'site map'} (added ${dayOf(m.created_at)})` });
    }
    out.push({ name: sn + (site?.data.site_name ? ` (${site.data.site_name})` : ''), sub: [site?.data.district, site?.data.parish && site.data.parish + ' Parish', site?.data.usgsquad && site.data.usgsquad !== 'Unknown (find later)' ? site.data.usgsquad + ' quad' : ''].filter(Boolean).join(' · '),
      summary: summ, posneg: pn, soils, stpRows, unitRows, sfRows, featRows, open, map, userMaps });
  }
  return out;
}
async function reportDocx(D: Day, mode: string, sb: any, dups: DupPair[] = []) {
  const S = summary(D), get = (id: string | null) => (id && D.byId.get(id)) || null;
  const fd = D.recs.filter(r => r.tbl === 'fielddays' && r.data.date === D.day);
  const crew = [...new Set(fd.flatMap(f => (f.data.crew || []).map((c: any) => c.name)))];
  const t2 = (x: string) => { const m = /^(\d+):(\d+)/.exec(x || ''); if (!m) return ''; const h = +m[1]; return `${h % 12 || 12}:${m[2]} ${h < 12 ? 'am' : 'pm'}`; };
  const hours = fd.length ? fd.map(f => `${t2(f.data.start_time)} - ${t2((f.data.crew || [])[0]?.end || '')}${f.data.day_status === 'open' ? ' (day still open)' : ''}`).join(', ') : S.hours;
  const header: [string, string][] = [['Date', longDay(D.day)], ['District', S.districts.join(', ') || '-'], ['Lead', [...new Set(fd.map(f => f.data.lead))].join(', ') || '-'], ['Parish', S.parishes.join(', ') || '-'],
    ['Crew', crew.join(', ') || S.people.join(', ') || '-'], ['Hours', hours || '-'], ['Sites / areas', S.sites.join(', ') || '-'], ['Where', fd.map(f => f.data.where).filter(Boolean).join('; ') || '-']];
  const glance: [string, string][] = [['STPs', S.counts[0]], ['Units', S.counts[1]], ['Levels', S.counts[2]], ['Bags', S.counts[3]], ['Special finds', S.counts[4]], ['Features', S.counts[5]], ['Photos', S.counts[6]]];
  const dayNotes = fd.map(f => f.data.notes).filter(Boolean);
  const sites = await siteSections(D, sb, mode);
  // bag check in brief (the full check is the PDF)
  const bag: string[] = [], bagMissing: string[][] = [];
  if (!D.checks.length) bag.push('No end-of-day bag check was done (none was finished in the app, and no bags were scanned into a box during a check).');
  D.checks.forEach(c => { const d = c.data;
    bag.push(`${d.partial ? 'Bag check (rebuilt from the scans: it was not finished in the app)' : 'Bag check'} by ${dash(d.checked_by)}, ${timeOf(d.started || c.created_at)}-${timeOf(d.finished || c.created_at)}: ${dash(d.scanned_n ?? (d.scanned || []).length)} of ${dash(d.expected_n)} expected bags scanned into box ${dash(d.boxes)}; ${n0(d.missing_n)} missing, ${n0(d.extra_n)} extra labels. Sites: ${dash(d.sites)}.`);
    (d.missing || []).forEach((m: any) => bagMissing.push([dash(m.by), dash(m.code), `${m.site || ''} ${m.exc || ''} ${m.level || ''} ${m.depth ? '(' + m.depth + ')' : ''}`.trim(), dash(m.contents)]));
    if (d.notes) bag.push(d.notes); });
  if (D.checks.length) bag.push('The full bag check with box contents is in the attached PDF.');
  // photos of special finds and features
  const photos: Img[] = [];
  const targets = new Map<string, string>();
  D.today.filter(r => r.tbl === 'levels' && r.data.special_find).forEach(l => { const e = get(l.parent_id); targets.set(l.id, `Special find: ${get(e?.site_id ?? null)?.data.sitename || ''} ${e?.data.excavation_name || ''} ${l.data.excavation_unit || ''} L${l.data.levelno ?? '?'}`); });
  D.today.filter(r => r.tbl === 'features').forEach(f => { const e = get(f.parent_id); targets.set(f.id, `Feature ${f.data.featurnumbersite ?? '?'}: ${get(e?.site_id ?? null)?.data.sitename || ''} ${e?.data.excavation_name || ''}`); });
  for (const ph of D.recs.filter(r => r.tbl === 'photos' && r.parent_id && targets.has(r.parent_id) && r.data.path).slice(0, 12)) {
    const { data } = await sb.storage.from('photos').download((mode === 'test' ? 'test/' : '') + ph.data.path); if (!data) continue;
    const b = new Uint8Array(await data.arrayBuffer()), sz = imageSize(b); if (sz) photos.push({ bytes: b, ...sz, caption: `${targets.get(ph.parent_id!)} · ${ph.data.kind || 'photo'}${ph.data.caption ? ' · ' + ph.data.caption : ''}` });
  }
  const made = `${longDay(dayOf(new Date().toISOString()))} ${timeOf(new Date().toISOString())}`;
  const dn = dups.filter(p => p.isNew), dold = dups.length - dn.length;
  const dupTxt = [dn.length ? `${plural(dn.length, 'possible duplicate')} involving today's records (details in the attached duplicate check):` : 'No duplicate STPs, units or levels among the records entered or edited today ✓', ...dn.map(dupLine), ...(dold ? [`${plural(dold, 'older possible duplicate')} still not sorted out (listed in the duplicate check).`] : [])];
  const doc = await dailyDocx({ day: D.day, dayLong: longDay(D.day), test: mode === 'test', made, header, glance, dayNotes, sites, bag, bagMissing, open: S.open.filter(o => /^Missing bag/.test(o)), photos, dups: dupTxt });
  return { doc, S };
}

async function bagPdf(D: Day, mode: string) {
  const made = `${longDay(dayOf(new Date().toISOString()))} ${timeOf(new Date().toISOString())}`;
  const P = await newPdf(`KNF bag check ${D.day}`, mode, made);
  P.h1('End-of-Day Bag Check & Box Contents');
  if (!D.checks.length) { P.text(`No end-of-day bag check was done on ${longDay(D.day)}.`, { sz: 10, bold: true, color: P.RED }); return await P.finish(); }
  D.checks.sort((a, b) => (a.data.finished || a.created_at).localeCompare(b.data.finished || b.created_at)).forEach((c, ci) => {
    const d = c.data;
    if (D.checks.length > 1) P.h2(`Check ${ci + 1} of ${D.checks.length}`);
    P.info([['Date', longDay(D.day)], ['', ''], ['Checked by', dash(d.checked_by)], ['', ''], ['Scan time', `${timeOf(d.started || c.created_at)} - ${timeOf(d.finished || c.created_at)}`], ['', ''], ['Result', d.missing_n || d.extra_n ? `${n0(d.missing_n)} missing, ${n0(d.extra_n)} extra` : 'All bags accounted for'], ['', '']]);
    P.text(`Sites: ${dash(d.sites)}   ·   Boxes: ${dash(d.boxes)}`, { gap: 4 });
    P.table(['Expected', 'Scanned', 'Missing', 'Extra labels'], [[dash(d.expected_n), dash(d.scanned_n), dash(d.missing_n), dash(d.extra_n)]], [1, 1, 1, 1]);
    P.h2('Missing bags - by who bagged them');
    const miss = [...(d.missing || [])].sort((a: any, b: any) => String(a.by).localeCompare(String(b.by)));
    if (miss.length) P.table(['Bagged by', 'Bag', 'Provenience', 'Contents', 'Bagged'], miss.map((m: any) => [dash(m.by), dash(m.code), `${m.site || ''} ${m.exc || ''} ${m.level || ''} ${m.depth ? '(' + m.depth + ')' : ''}`, dash(m.contents), dash(m.date)]), [1, 0.9, 2.2, 1, 0.8], Object.fromEntries(miss.map((_: any, i: number) => [i, rgb(0.965, 0.863, 0.863)])));
    else P.text('No bags missing.');
    P.h2('Extra labels - scanned but not expected');
    if ((d.extras || []).length) P.table(['Label', 'Box', 'Why'], d.extras.map((x: any) => [dash(x.code), dash(x.box), dash(x.why)]), [0.9, 0.9, 4], Object.fromEntries(d.extras.map((_: any, i: number) => [i, rgb(0.984, 0.937, 0.816)])));
    else P.text('No extra labels.');
    if (d.notes) { P.h2('Notes'); P.text(d.notes); }
  });
  P.h2('Box contents');
  const scannedToday = new Set(D.checks.flatMap(c => (c.data.scanned || []).map((s: any) => s.code)));
  const boxes = [...new Set(D.checks.flatMap(c => (c.data.scanned || []).map((s: any) => s.box)).filter(Boolean))] as string[];
  boxes.forEach(bx => {
    const now = (D.boxNow[bx] || []).sort(), loc = D.recs.find(r => r.tbl === 'boxes' && r.data.qr === bx);
    P.text(`Box ${bx}${loc?.data.box_no ? ' (no. ' + loc.data.box_no + ')' : ''} · ${now.length} bag${now.length === 1 ? '' : 's'} in it now${loc?.data.location ? ' · ' + loc.data.location : ''}`, { bold: true, gap: 2 });
    if (now.length) P.table(['Bag', 'Provenience', 'Scanned today'], now.map(code => [code, bagInfo(D, code) || '(not linked to a level)', scannedToday.has(code) ? 'yes' : 'earlier']), [0.9, 4, 0.8]);
  });
  P.text('Box contents come from the custody log: each bag counts in the last box it was scanned into.', { sz: 7.5, color: GREY, gap: 0 });
  return await P.finish();
}

// ---------- duplicate check ----------
// The same STP / unit or the same level entered twice, usually on two phones or tablets that had not synced yet.
// Run with each daily report over the whole project; pairs that involve a record entered or edited that day are "new".
type DRec = Rec & { updated_by?: string | null; created_uid?: string | null };
const APP_URL = 'https://erlendjohnson-netizen.github.io/knf-field-data/';
type DupPair = { kind: 'exc' | 'level'; isNew: boolean; site: string; title: string; why: string; rel: string; rows: string[][]; advice: string; ids: [string, string] };
async function dupCheck(sb: any, table: string, day: string) {
  const recs: DRec[] = await page(() => sb.from(table).select(COLS + ',updated_by,created_uid').eq('deleted', false).in('tbl', ['sites', 'excavations', 'levels', 'bags']));
  const { data: prof } = await sb.from('profiles').select('id,email,name');
  const acct = new Map<string, string>((prof || []).map((p: any) => [p.id, p.name || p.email || '?']));
  const byId = new Map(recs.map(r => [r.id, r]));
  const levels = recs.filter(r => r.tbl === 'levels'), bags = recs.filter(r => r.tbl === 'bags');
  const lvOf = (id: string) => levels.filter(l => l.parent_id === id), bagsOf = (ids: string[]) => bags.filter(b => b.parent_id && ids.includes(b.parent_id));
  const norm = (s: any) => String(s ?? '').toLowerCase().replace(/[\s._\-#]+/g, '');
  const dev = (r: DRec) => r.data?._dev ? `${r.data._dev.name ? r.data._dev.name + ' (' : ''}${r.data._dev.kind} ${r.data._dev.id}${r.data._dev.name ? ')' : ''}` : 'not recorded';
  const when = (iso: string) => iso ? `${dayOf(iso)} ${timeOf(iso)}` : '-';
  const rel = (a: DRec, b: DRec) => {
    if (norm(a.created_by) !== norm(b.created_by)) return 'Different people';
    const dA = a.data?._dev?.id, dB = b.data?._dev?.id;
    if ((dA && dB && dA !== dB) || (a.created_uid && b.created_uid && a.created_uid !== b.created_uid)) return 'Same person, different devices';
    return 'Same person, entered twice';
  };
  const whoRows = (a: DRec, b: DRec) => [['Entered by', dash(a.created_by), dash(b.created_by)], ['Account', dash(acct.get(a.created_uid || '') || ''), dash(acct.get(b.created_uid || '') || '')],
    ['Device', dev(a), dev(b)], ['Entered', when(a.created_at), when(b.created_at)], ['Last edited', `${dash(a.updated_by)}, ${when(a.updated_at)}`, `${dash(b.updated_by)}, ${when(b.updated_at)}`]];
  const touched = (r: DRec) => dayOf(r.created_at) === day || dayOf(r.updated_at) === day;
  const status = (r: DRec) => ({ complete: 'closed / finished', open: 'open', draft: 'unfinished' } as any)[r.data?._status] || dash(r.data?._status);
  const pairs: DupPair[] = [];
  // ---- STPs and units ----
  const exc = recs.filter(r => r.tbl === 'excavations' && !r.data.planned && r.data._status !== 'planned');
  const bySite = new Map<string, DRec[]>(); exc.forEach(e => { const k = e.site_id || '?'; bySite.set(k, [...(bySite.get(k) || []), e]); });
  for (const [sid, list] of bySite) for (let i = 0; i < list.length; i++) for (let j = i + 1; j < list.length; j++) {
    const a = list[i], b = list[j], A = a.data, B = b.data, why: string[] = [];
    if (A.excavation_type && A.excavation_type === B.excavation_type && A.seq != null && String(A.seq) === String(B.seq)) why.push(`same number (${A.excavation_type} ${A.seq})`);
    else if (norm(A.excavation_name) && norm(A.excavation_name) === norm(B.excavation_name)) why.push(`same name (${A.excavation_name})`);
    let dist: number | null = null;
    if ([A.utme, A.utmn, B.utme, B.utmn].every(v => Number.isFinite(Number(v))) && A.utme !== '' && B.utme !== '') dist = Math.hypot(A.utme - B.utme, A.utmn - B.utmn);
    if (!why.length && A.excavation_type === 'STP' && B.excavation_type === 'STP' && dist != null && dist < 2.5 && Math.abs(Date.parse(a.created_at) - Date.parse(b.created_at)) < 864e5) why.push(`two STPs ${dist.toFixed(1)} m apart, entered the same day`);
    if (!why.length) continue;
    const la = lvOf(a.id), lb = lvOf(b.id), ba = bagsOf(la.map(l => l.id)), bb = bagsOf(lb.map(l => l.id));
    const deep = (l: DRec[]) => l.length ? Math.max(...l.map(x => n0(x.data.bgscm))) : null;
    const art = (l: DRec[]) => l.reduce((s, x) => s + n0(x.data.field_count), 0);
    const score = (e: DRec, l: DRec[], bg: DRec[]) => l.length * 2 + bg.length * 3 + (e.data._status === 'complete' ? 1 : 0);
    const sa = score(a, la, ba), sbb = score(b, lb, bb);
    const site = byId.get(sid)?.data.sitename || '?';
    pairs.push({ kind: 'exc', isNew: touched(a) || touched(b), site, title: `${site} · ${A.excavation_name || A.excavation_type + ' ' + A.seq} and ${B.excavation_name || B.excavation_type + ' ' + B.seq}`, why: why.join('; ') + (dist != null && !/apart/.test(why[0]) ? `; ${dist.toFixed(1)} m apart` : ''), rel: rel(a, b),
      rows: [...whoRows(a, b), ['Status', status(a), status(b)], ['Excavation ID', dash(A.excavationid), dash(B.excavationid)],
        ['Levels', la.length ? `${la.length}, to ${deep(la)} cmbs` : 'none', lb.length ? `${lb.length}, to ${deep(lb)} cmbs` : 'none'],
        ['Result', A.not_excavated_reason && !la.length ? 'not dug' : A.positive ? `positive (${art(la)} artifacts)` : 'negative', B.not_excavated_reason && !lb.length ? 'not dug' : B.positive ? `positive (${art(lb)} artifacts)` : 'negative'],
        ['Bags', ba.map(x => x.data.qr).join(', ') || 'none', bb.map(x => x.data.qr).join(', ') || 'none'], ['Record', a.id.slice(0, 8), b.id.slice(0, 8)]],
      advice: sa === sbb ? 'Both look equally complete. Compare them in the app, keep one, copy anything that is only on the other, then delete the extra one.'
        : `${sa > sbb ? 'Record 1' : 'Record 2'} looks more complete. Check the other one for levels, bags or photos it alone has (move or re-enter them), then delete it in the app.`,
      ids: [a.id, b.id] });
  }
  // ---- levels in the same STP / unit ----
  const byExc = new Map<string, DRec[]>(); levels.forEach(l => { const k = l.parent_id || '?'; byExc.set(k, [...(byExc.get(k) || []), l]); });
  for (const [eid, list] of byExc) for (let i = 0; i < list.length; i++) for (let j = i + 1; j < list.length; j++) {
    const a = list[i], b = list[j], A = a.data, B = b.data;
    if (String(A.excavation_unit || 'A').toUpperCase() !== String(B.excavation_unit || 'A').toUpperCase()) continue;
    let why = '';
    if (A.levelno != null && String(A.levelno) === String(B.levelno)) why = `level ${A.levelno} entered twice`;
    else if (A.top_cm != null && A.bgscm != null && A.top_cm !== '' && Number(A.top_cm) === Number(B.top_cm) && Number(A.bgscm) === Number(B.bgscm)) why = `levels ${A.levelno} and ${B.levelno} have the same depths (${A.top_cm}-${A.bgscm} cmbs)`;
    if (!why) continue;
    const e = byId.get(eid), site = byId.get(e?.site_id || '')?.data.sitename || '?', ba = bagsOf([a.id]), bb = bagsOf([b.id]);
    const unit = isUnit(e?.data), eu = unit ? `subunit ${A.excavation_unit || 'A'} ` : '';
    const sa = ba.length * 3 + (A._status === 'complete' ? 1 : 0) + (A.munsell ? 1 : 0), sbb = bb.length * 3 + (B._status === 'complete' ? 1 : 0) + (B.munsell ? 1 : 0);
    pairs.push({ kind: 'level', isNew: touched(a) || touched(b), site, title: `${site} · ${e?.data.excavation_name || '?'} · ${eu}level ${A.levelno}${A.levelno !== B.levelno ? ' / ' + B.levelno : ''}`, why, rel: rel(a, b),
      rows: [...whoRows(a, b), ['Status', status(a), status(b)], ['Depth', `${dash(A.top_cm)}-${dash(A.bgscm)} cmbs`, `${dash(B.top_cm)}-${dash(B.bgscm)} cmbs`],
        ['Soil', [A.munsell, A.soil_texture].filter(Boolean).join(', ') || '-', [B.munsell, B.soil_texture].filter(Boolean).join(', ') || '-'],
        ['Artifacts', A.artifacts ? `yes (${n0(A.field_count)})` : 'no', B.artifacts ? `yes (${n0(B.field_count)})` : 'no'], ['Bags', ba.map(x => x.data.qr).join(', ') || 'none', bb.map(x => x.data.qr).join(', ') || 'none'],
        ['Last level?', A.terminal_level ? 'yes' : 'no', B.terminal_level ? 'yes' : 'no'], ['Record', a.id.slice(0, 8), b.id.slice(0, 8)]],
      advice: why.startsWith('levels') ? 'Two level numbers with the same depths: probably one level entered twice under different numbers, or a depth typed wrong. Check the level forms.'
        : sa === sbb ? 'Compare the two levels, keep one, and delete the extra one in the app.' : `${sa > sbb ? 'Record 1' : 'Record 2'} looks more complete (bags / soil). Check the other for a bag label or notes it alone has, then delete it.`,
      ids: [a.id, b.id] });
  }
  const order = (p: DupPair) => (p.isNew ? 0 : 1) * 10 + (p.rel === 'Different people' ? 0 : p.rel.startsWith('Same person, different') ? 1 : 2);
  pairs.sort((x, y) => order(x) - order(y) || x.site.localeCompare(y.site) || x.title.localeCompare(y.title, undefined, { numeric: true }));
  return { pairs, newN: pairs.filter(p => p.isNew).length };
}
const dupLine = (p: DupPair) => `${p.title}: ${p.why} (${p.rel.toLowerCase()})`;

// ---------- email ----------
const b64 = (u: Uint8Array) => { let s = ''; for (let i = 0; i < u.length; i += 0x8000) s += String.fromCharCode(...u.subarray(i, i + 0x8000)); return btoa(s); };
async function sendMail(to: string, subject: string, html: string, files: { name: string; pdf: Uint8Array }[]) {
  const key = Deno.env.get('RESEND_API_KEY'); if (!key) throw new Error('RESEND_API_KEY is not set in the Edge Function secrets');
  const r = await fetch('https://api.resend.com/emails', { method: 'POST', headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ from: Deno.env.get('REPORT_FROM') || 'KNF Field Data <onboarding@resend.dev>', to: [to], subject, html, attachments: files.map(f => ({ filename: f.name, content: b64(f.pdf) })) }) });
  if (!r.ok) throw new Error(`${r.status} ${(await r.text()).slice(0, 200)}`);
}
async function recipients(sb: any) {
  const { data, error } = await sb.from('profiles').select('email,name,role,disabled,email_reports');
  if (error) throw new Error(error.message);
  return (data || []).filter((p: any) => !p.disabled && p.email && (p.email_reports ?? DEFAULT_ON.includes(p.role)));
}
async function build(sb: any, day: string, mode: string) {
  const D = await loadDay(sb, mode === 'test' ? 'records_test' : 'records', day);
  const DC = await dupCheck(sb, mode === 'test' ? 'records_test' : 'records', day);
  const { doc, S } = await reportDocx(D, mode, sb, DC.pairs), bag = await bagPdf(D, mode);
  const made = `${longDay(dayOf(new Date().toISOString()))} ${timeOf(new Date().toISOString())}`;
  const dup = await dupDocx({ day, dayLong: longDay(day), test: mode === 'test', made, pairs: DC.pairs, appUrl: APP_URL });
  const tag = mode === 'test' ? '_TEST' : '';
  return { D, S, DC, files: [{ name: `KNF_daily_report_${day}${tag}.docx`, pdf: doc }, { name: `KNF_bag_check_${day}${tag}.pdf`, pdf: bag }, { name: `KNF_duplicate_check_${day}${tag}.docx`, pdf: dup }] };
}
async function deliver(sb: any, day: string, mode: string, to: { email: string; name?: string }[]) {
  const { D, S, DC, files } = await build(sb, day, mode);
  const miss = D.checks.reduce((s, c) => s + n0(c.data.missing_n), 0), extra = D.checks.reduce((s, c) => s + n0(c.data.extra_n), 0);
  const subject = `${mode === 'test' ? '[TEST] ' : ''}KNF daily report ${day}${D.checks.length ? ` · ${miss ? miss + ' bag' + (miss > 1 ? 's' : '') + ' missing' : 'all bags checked'}${D.checks.some(c => c.data.partial) ? ' (check not finished in the app)' : ''}` : ' · no bag check'}${DC.newN ? ` · ${plural(DC.newN, 'possible duplicate')}` : ''}`;
  const html = `<p>KNF Phase II field reports for <b>${longDay(day)}</b>${mode === 'test' ? ' (<b>test mode data</b>)' : ''}.</p>
    <p>Sites / areas: ${clean(S.sites.join(', ') || '-')}<br>STPs ${S.counts[0]} · units ${S.counts[1]} · levels ${S.counts[2]} · bags ${S.counts[3]} · special finds ${S.counts[4]} · features ${S.counts[5]}<br>
    Bag check: ${D.checks.length ? `${miss} missing, ${extra} extra` : '<b>not done</b>'}<br>
    Duplicate check: ${DC.newN ? `<b>${plural(DC.newN, 'possible duplicate')}</b> involving today's records` : 'nothing new'}${DC.pairs.length - DC.newN ? ` (${DC.pairs.length - DC.newN} older still open)` : ''}</p>
    <p>Attached: the daily field report (Word: one section per site with a map, positive/negative and soils summaries, and space for notes), the bag check with box contents (PDF), and the duplicate check (Word: STPs, units or levels entered twice, with who entered each and on which device).</p>
    <p style="color:#777;font-size:12px">You get these because "Email me the daily reports" is on for you in the KNF Field Data app (Settings). Switch it off there to stop them.</p>`;
  const sent: string[] = [], failed: string[] = [];
  for (const p of to) { try { await sendMail(p.email, subject, html, files); sent.push(p.email); } catch (e) { failed.push(`${p.email}: ${(e as Error).message}`); } }
  return { sent, failed, checks: D.checks.length };
}

// ---------- UL timesheet reminders ----------
// UL biweekly payroll: Saturday–Friday periods from 12/23/2023, timesheets due the period's last day (Friday),
// paid the Friday after (UL's 2026-27 schedule moves two pay dates). Same rules as the app (ulPay in index.html).
// Reminder emails go out at 8 am the day before the due date and at 8 am on the due date, to the PI(s) and to
// whoever is "in charge" in that week's plan (or led a field day that week), only in periods with field days.
const PAY_ANCHOR = '2023-12-23', UL_PAY_OFFICIAL_TO = '2027-07-02', UL_PAY_MOVED: Record<string, string> = { '2026-11-20': '2026-11-25', '2026-12-18': '2026-12-23' };
const DMS = 864e5, ymdU = (t: number) => new Date(t).toISOString().slice(0, 10), utcD = (d: string) => Date.parse(d + 'T00:00:00Z');
function payPeriodOf(d: string) { const a = utcD(PAY_ANCHOR), n = Math.floor((utcD(d) - a) / (14 * DMS)), s = a + n * 14 * DMS; return { start: ymdU(s), end: ymdU(s + 13 * DMS) }; }
function ulPayOf(end: string) {
  const first = payPeriodOf(end.slice(0, 4) + '-01-01').end;
  return { pay: UL_PAY_MOVED[end] || ymdU(utcD(end) + 7 * DMS), bw: 'BW' + (Math.floor((utcD(end) - utcD(first)) / (14 * DMS)) + 1), projected: end > UL_PAY_OFFICIAL_TO };
}
const escH = (x: string) => String(x).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' } as any)[c]);
const usdD = (d: string) => { const [y, m, x] = d.split('-'); return `${+m}/${+x}/${y.slice(2)}`; };
const tminS = (t: string) => { const m = /^(\d{1,2}):(\d{2})/.exec(t || ''); return m ? +m[1] * 60 + +m[2] : null; };
function crewHoursS(day: any, c: any) {   // same rules as the app's crewHours
  const adj = Number(c.adj_h) || 0;
  if (/^travel/.test(day.kind || '') && day.travel_h != null && !c.by_clock) { if (tminS(c.start) == null) return null; return Math.max(0, Number(day.travel_h) + adj); }
  const s = tminS(c.start), e = tminS(c.end); if (s == null || e == null || e <= s) return null;
  return Math.max(0, (e - s - 30) / 60 + (c.own_vehicle && !/^travel/.test(day.kind || '') ? 1 : 0) + adj);
}
async function timesheetReminder(sb: any) {
  const today = dayOf(new Date().toISOString()), per = payPeriodOf(today), when = today === shiftDay(per.end, -1) ? 'ts-1' : today === per.end ? 'ts-0' : null;
  if (!when || hourNow() < 8) return null;
  const { data: log } = await sb.from('report_log').select('day').eq('mode', when).eq('day', per.end);
  if (log?.length) return null;
  const rows = await page(() => sb.from('records').select('id,tbl,data,updated_at').eq('deleted', false).in('tbl', ['fielddays', 'weekplans']));
  const days = rows.filter((r: any) => r.tbl === 'fielddays' && r.data.date >= per.start && r.data.date <= per.end);
  if (!days.length) { await sb.from('report_log').upsert({ day: per.end, mode: when, checks_n: 0, sent_at: new Date().toISOString(), sent_to: '', failed: 'no field days this period' }); return { skipped: 'no field days' }; }
  const mon = ymdU(utcD(today) - ((new Date(utcD(today)).getUTCDay() + 6) % 7) * DMS), plan = rows.find((r: any) => r.tbl === 'weekplans' && r.data.week_start === mon);
  const leads = new Set<string>(); if (plan?.data.lead) leads.add(plan.data.lead);
  if (!leads.size) days.filter((r: any) => r.data.date >= mon).forEach((r: any) => r.data.lead && leads.add(r.data.lead));
  const { data: profs, error } = await sb.from('profiles').select('email,name,role,disabled'); if (error) throw new Error(error.message);
  const to = (profs || []).filter((p: any) => !p.disabled && p.email && (p.role === 'PI / Co-PI' || leads.has((p.name || '').trim())));
  const people = new Map<string, { days: number; h: number }>(); let open = 0;
  for (const r of days) { if (r.data.day_status === 'open') open++; for (const c of r.data.crew || []) { const h = crewHoursS(r.data, c); if (h == null) continue; const o = people.get(c.name) || { days: 0, h: 0 }; people.set(c.name, { days: o.days + 1, h: o.h + h }); } }
  const u = ulPayOf(per.end), app = 'https://erlendjohnson-netizen.github.io/knf-field-data/#/hours?p=' + per.start;
  const subject = `KNF timesheets ${u.bw} due ${when === 'ts-0' ? 'TODAY' : 'tomorrow'} (${usdD(per.end)})`;
  const html = `<p>UL timesheets for pay period <b>${usdD(per.start)} – ${usdD(per.end)}</b> (${u.bw}) are due <b>${when === 'ts-0' ? 'today' : 'tomorrow'}, ${longDay(per.end)}</b>. Pay date ${usdD(u.pay)}${u.projected ? ' (projected)' : ''}.</p>
    ${open ? `<p style="color:#b00"><b>${open} field day${open > 1 ? 's are' : ' is'} still open.</b> Close ${open > 1 ? 'them' : 'it'} before printing the timesheets.</p>` : ''}
    <table cellpadding="4" style="border-collapse:collapse;font-size:14px"><tr><th align="left">Name</th><th>Days</th><th>Hours so far</th></tr>
    ${[...people].sort((a, b) => a[0].localeCompare(b[0])).map(([n, v]) => `<tr><td>${escH(n)}</td><td align="center">${v.days}</td><td align="center">${+v.h.toFixed(2)}</td></tr>`).join('')}</table>
    <p><a href="${app}">Open the Time tab</a> to check the hours and print each person's UL timesheet.${when === 'ts-1' ? ' Tomorrow is still a work day, so finish it before printing.' : ''}</p>
    <p style="color:#777;font-size:12px">Sent to the PI and to whoever is in charge in this week's plan in the KNF Field Data app.</p>`;
  const sent: string[] = [], failed: string[] = [];
  for (const p of to) { try { await sendMail(p.email, subject, html, []); sent.push(p.email); } catch (e) { failed.push(`${p.email}: ${(e as Error).message}`); } }
  await sb.from('report_log').upsert({ day: per.end, mode: when, checks_n: days.length, sent_at: new Date().toISOString(), sent_to: sent.join(', '), failed: failed.join('; ') || null });
  return { sent: sent.length, failed };
}

// which days are due (cron)
async function due(sb: any, mode: string) {
  const table = mode === 'test' ? 'records_test' : 'records', since = new Date(Date.now() - 3 * 864e5).toISOString(), today = dayOf(new Date().toISOString());
  const checks = await page(() => sb.from(table).select('id,data,created_at').eq('deleted', false).eq('tbl', 'daychecks').gte('created_at', since));
  const byDay = new Map<string, { n: number; last: string }>();
  checks.forEach((c: any) => { const d = c.data.date || dayOf(c.created_at), f = c.data.finished || c.created_at, o = byDay.get(d) || { n: 0, last: '' }; byDay.set(d, { n: o.n + 1, last: f > o.last ? f : o.last }); });
  // a check saved late for an older day (e.g. one left unfinished on a phone) is not emailed automatically: staff can send it from the app
  for (const d of [...byDay.keys()]) if (d < shiftDay(today, -3)) byDay.delete(d);
  // what was already sent, for exactly these days (an older day must never look unsent and be emailed every 15 minutes)
  const { data: log } = await sb.from('report_log').select('day,checks_n').eq('mode', mode).in('day', [...byDay.keys(), today]);
  const sentN = new Map((log || []).map((l: any) => [l.day, l.checks_n]));
  // a day only gets reports if new fieldwork (excavations, levels, bags or features) was recorded that day
  const fieldwork = async (d: string) => {
    const lo = new Date(Date.parse(d + 'T00:00:00Z') - 864e5).toISOString(), hi = new Date(Date.parse(d + 'T00:00:00Z') + 2 * 864e5).toISOString();
    const rows = await page(() => sb.from(table).select('tbl,data,created_at').eq('deleted', false).in('tbl', ['excavations', 'levels', 'bags', 'features']).gte('created_at', lo).lt('created_at', hi));
    // planned STPs loaded in the office are not fieldwork
    return rows.some((r: any) => dayOf(r.created_at) === d && !(r.tbl === 'excavations' && r.data?._status === 'planned'));
  };
  const out: { day: string; n: number }[] = [];
  for (const [d, v] of byDay) if (Date.now() - Date.parse(v.last) >= WAIT_MIN * 6e4 && !(sentN.has(d) && (sentN.get(d) as number) >= v.n) && await fieldwork(d)) out.push({ day: d, n: v.n });
  // fieldwork but no bag check by 9 pm
  if (!byDay.has(today) && !sentN.has(today) && hourNow() >= FALLBACK_HOUR && await fieldwork(today)) out.push({ day: today, n: 0 });
  return out.sort((a, b) => (a.day < b.day ? 1 : -1));   // newest day first
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors });
  try {
    const sb = createClient(Deno.env.get('SUPABASE_URL')!, serverKey(), { auth: { persistSession: false } });
    const b = await req.json().catch(() => ({}));
    if (!b.action) {
      // scheduled run: send whatever is due, to everyone who has the reports switched on
      const to = await recipients(sb), done: unknown[] = [];
      for (const mode of ['live']) for (const d of await due(sb, mode)) {
        // log it before building, so a run that times out part-way never sends the same day again and again
        await sb.from('report_log').upsert({ day: d.day, mode, checks_n: d.n, sent_at: new Date().toISOString(), sent_to: '', failed: 'sending…' });
        const r = to.length ? await deliver(sb, d.day, mode, to) : { sent: [], failed: ['nobody has the reports switched on'], checks: d.n };
        await sb.from('report_log').upsert({ day: d.day, mode, checks_n: d.n, sent_at: new Date().toISOString(), sent_to: r.sent.join(', '), failed: r.failed.join('; ') || null });
        done.push({ day: d.day, mode, sent: r.sent.length, failed: r.failed.length });
      }
      try { const ts = await timesheetReminder(sb); if (ts) done.push({ timesheets: ts }); } catch (e) { done.push({ timesheets_error: (e as Error).message }); }
      return reply({ ok: true, done });
    }
    // from the app: staff only
    const jwt = (req.headers.get('Authorization') || '').replace(/^Bearer\s+/i, '');
    const { data: who } = await sb.auth.getUser(jwt);
    if (!who?.user) return reply({ error: 'Not signed in' }, 401);
    const { data: me } = await sb.from('profiles').select('email,name,role,disabled').eq('id', who.user.id).single();
    if (!me || me.disabled || !STAFF.includes(me.role)) return reply({ error: 'Only staff can make the daily reports' }, 403);
    const day = /^\d{4}-\d{2}-\d{2}$/.test(b.date || '') ? b.date : dayOf(new Date().toISOString()), mode = b.mode === 'test' ? 'test' : 'live';
    if (b.action === 'preview') {
      const { files } = await build(sb, day, mode);
      return reply({ ok: true, files: files.map(f => ({ name: f.name, base64: b64(f.pdf) })) });
    }
    if (b.action === 'send') {
      const to = b.to === 'all' ? await recipients(sb) : [{ email: me.email || who.user.email, name: me.name }];
      if (!to.length) return reply({ error: 'Nobody has the daily reports switched on' }, 400);
      const r = await deliver(sb, day, mode, to);
      if (!r.sent.length) return reply({ error: 'Not sent: ' + r.failed.join('; ') }, 500);
      return reply({ ok: true, ...r });
    }
    return reply({ error: 'Unknown action' }, 400);
  } catch (e) {
    return reply({ error: (e as Error).message }, 500);
  }
});
