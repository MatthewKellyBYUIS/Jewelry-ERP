/* =====================================================================
   Product Scanner: scan ANY retail barcode (UPC / EAN) and look the
   product up in the free Open Food Facts family of public databases.
   Look-ups stay on this page only - nothing is written to the ERP.
   ===================================================================== */
'use strict';

ICON_PATHS.scanner = '<path d="M3 7V5a2 2 0 0 1 2-2h2" /> <path d="M17 3h2a2 2 0 0 1 2 2v2" /> <path d="M21 17v2a2 2 0 0 1-2 2h-2" /> <path d="M7 21H5a2 2 0 0 1-2-2v-2" /> <path d="M8 7v10" /> <path d="M12 7v10" /> <path d="M17 7v10" />';
NAV_ICON.scanner = 'scanner';
NAV.find(g => g[0] === 'Setup')[1].splice(1, 0, ['scanner', 'Product Scanner']);

const SCN_DBS = [['Open Food Facts', 'https://world.openfoodfacts.org'], ['Open Products Facts', 'https://world.openproductsfacts.org'], ['Open Beauty Facts', 'https://world.openbeautyfacts.org']];
const SCN_FIELDS = 'code,product_name,product_name_en,generic_name,brands,quantity,image_front_url,image_url,categories,nutriscore_grade,ecoscore_grade,environmental_score_grade,manufacturing_places,origins,countries,packaging,labels,ecoscore_data,environmental_score_data';
const SCN_EXAMPLES = [['3017620422003', 'Nutella'], ['5449000000996', 'Coca-Cola'], ['7622210449283', 'Oreo cookies']];

// GS1 company prefix -> country where the barcode was registered (not necessarily where it was made)
const GS1 = [[0, 19, 'United States / Canada'], [30, 37, 'France'], [40, 44, 'Germany'], [45, 45, 'Japan'], [46, 46, 'Russia'], [49, 49, 'Japan'], [50, 50, 'United Kingdom'],
  [54, 54, 'Belgium / Luxembourg'], [57, 57, 'Denmark'], [64, 64, 'Finland'], [69, 69, 'China'], [70, 70, 'Norway'], [73, 73, 'Sweden'], [76, 76, 'Switzerland'], [80, 83, 'Italy'],
  [84, 84, 'Spain'], [87, 87, 'Netherlands'], [88, 88, 'South Korea'], [89, 89, 'India'], [90, 91, 'Austria'], [93, 93, 'Australia'], [94, 94, 'New Zealand']];
const GS1_3 = [[750, 750, 'Mexico'], [754, 755, 'Canada'], [778, 779, 'Argentina'], [789, 790, 'Brazil'], [480, 480, 'Philippines'], [489, 489, 'Hong Kong'], [471, 471, 'Taiwan'],
  [600, 601, 'South Africa'], [628, 628, 'Saudi Arabia'], [729, 729, 'Israel'], [599, 599, 'Hungary'], [590, 590, 'Poland'], [560, 560, 'Portugal'], [520, 521, 'Greece'], [539, 539, 'Ireland'], [885, 885, 'Thailand'], [893, 893, 'Vietnam'], [899, 899, 'Indonesia'], [955, 955, 'Malaysia'], [888, 888, 'Singapore'], [868, 869, 'Turkey']];

// short UPC-E (8 digits, common on small snacks) -> full 12-digit UPC-A
function upcEtoA(e) {
  if (!/^[01]\d{7}$/.test(e)) return null;
  const [n, a, b, c, d, f, g, ck] = e.split(''), m = +g;
  const mid = m <= 2 ? a + b + g + '0000' + c + d + f : m === 3 ? a + b + c + '00000' + d + f : m === 4 ? a + b + c + d + '00000' + f : a + b + c + d + f + '0000' + g;
  return n + mid + ck;
}
const gtinValid = d => { const body = d.slice(0, -1); let s = 0; for (let i = 0; i < body.length; i++) s += +body[body.length - 1 - i] * (i % 2 === 0 ? 3 : 1); return (10 - s % 10) % 10 === +d.slice(-1); };
// what the digits alone can tell us (works offline)
function scnDecode(code) {
  const raw = String(code).replace(/\D/g, '');   // 8 digits starting with 0 / 1 are UPC-E in practice
  if (raw.length === 8 && upcEtoA(raw) && gtinValid(upcEtoA(raw))) { const r = scnDecode(upcEtoA(raw)); return { ...r, kind: 'UPC-E (short UPC)' }; }
  const d = raw;
  const kind = d.length === 12 ? 'UPC-A' : d.length === 13 ? 'EAN-13' : d.length === 8 ? 'EAN-8' : d.length === 14 ? 'GTIN-14' : null;
  if (!kind || d.length !== String(code).trim().length) return { kind: null };
  const body = d.slice(0, -1), check = +d.slice(-1);
  let s = 0; for (let i = 0; i < body.length; i++) s += +body[body.length - 1 - i] * (i % 2 === 0 ? 3 : 1);
  const valid = (10 - s % 10) % 10 === check;
  const e13 = d.length === 12 ? '0' + d : d;
  let country = null;
  if (d.length >= 12) {
    const p3 = +e13.slice(0, 3), p2 = Math.floor(p3 / 10);
    country = GS1_3.find(([a, b]) => p3 >= a && p3 <= b)?.[2] || GS1.find(([a, b]) => p2 >= a && p2 <= b)?.[2] || null;
    if (p3 >= 20 && p3 <= 29) country = 'In-store code (not a global product barcode)';
    if (p3 === 978 || p3 === 979) country = 'Book (ISBN)';
  }
  return { kind, valid, country };
}
const scnList = v => String(v || '').split(',').map(x => x.trim().replace(/^[a-z]{2}:/, '')).filter(Boolean);
const scnGrade = (label, g) => g && /^[a-e]$/i.test(g) ? `<span class="scn-grade g-${g.toLowerCase()}" title="${label} ${g.toUpperCase()}">${label} <b>${g.toUpperCase()}</b></span>` : '';

function scnCandidates(code) {
  const c = [code], a = code.length === 8 ? upcEtoA(code) : null;
  if (a && gtinValid(a)) c.push(a, '0' + a);
  if (code.length === 12) c.push('0' + code);
  if (code.length === 13 && code[0] === '0') c.push(code.slice(1));
  return [...new Set(c)];
}
async function scnFetch(code) {
  for (const cand of scnCandidates(code)) { const r = await scnFetchOne(cand); if (r.found || r.offline) return r; }
  return { found: false };
}
async function scnFetchOne(code) {
  for (const [name, base] of SCN_DBS) {
    const ctl = new AbortController(), timer = setTimeout(() => ctl.abort(), 7000);
    try {
      const r = await fetch(`${base}/api/v2/product/${encodeURIComponent(code)}.json?fields=${SCN_FIELDS}`, { signal: ctl.signal });
      const j = await r.json().catch(() => null);
      if (j && j.product && (j.status === 1 || j.status === undefined || j.status_verbose === 'product found')) return { found: true, db: name, url: `${base}/product/${encodeURIComponent(code)}`, p: j.product };
    } catch (e) {
      if (e?.name === 'AbortError' || e instanceof TypeError) { clearTimeout(timer); return { found: false, offline: true }; }
    } finally { clearTimeout(timer); }
  }
  return { found: false };
}
function scnSave() { try { localStorage.setItem('ioc-scans', JSON.stringify(UI.scn.hist.slice(0, 12))); } catch (e) { /* storage unavailable */ } }
function scnLoad() { try { return JSON.parse(localStorage.getItem('ioc-scans') || '[]').filter(h => h && h.code); } catch (e) { return []; } }

async function scnLookup(code) {
  code = String(code || '').trim(); if (!code) return;
  const u = UI.scn ??= { hist: scnLoad(), cur: null };
  const ours = findItemByCode(code) || null;
  u.cur = { code, ours: ours?.id || null, loading: true, at: new Date().toISOString() };
  render();
  const res = ours ? { found: false, internal: true } : (/^\d{8,14}$/.test(code)) ? await scnFetch(code) : { found: false, notGtin: true };
  if (UI.scn.cur?.code !== code) return;                  // a newer scan replaced this one
  Object.assign(u.cur, res, { loading: false });
  const name = res.found ? (res.p.product_name || res.p.product_name_en || res.p.generic_name || 'Unnamed product') : ours ? ours.name : 'Unknown product';
  u.hist = [{ code, name, brand: res.found ? scnList(res.p.brands)[0] || '' : ours ? 'Iced-Out Cougs' : '', img: res.found ? (res.p.image_front_url || res.p.image_url || '') : '', at: u.cur.at, data: u.cur },
    ...u.hist.filter(h => h.code !== code)].slice(0, 12);
  scnSave();
  if (ROUTE === 'scanner') render();
}

// camera tuned for retail product barcodes (this page only): more formats, sharper video, the browser's built-in barcode reader when available
ACT['scn.camera'] = async () => {
  if (!window.Html5Qrcode) return toast('Camera scanner library did not load', 'error');
  $('#scan-root').innerHTML = `<div class="overlay"><div class="modal narrow"><header><h2>Scan a product barcode</h2><a data-act="scan.stop">×</a></header>
    <div class="body"><div id="reader"></div><p class="muted small" style="margin:8px 0 0">Hold the barcode flat, about 10–20 cm (4–8 in) from the camera, filling most of the box, and tilt it slightly to avoid glare. Small or curved barcodes: type the numbers under the bars instead.</p></div>
    <footer><button class="btn primary" data-act="scan.stop">Cancel</button></footer></div></div>`;
  try {
    const F = window.Html5QrcodeSupportedFormats;
    scanner = new Html5Qrcode('reader', { formatsToSupport: [F.EAN_13, F.UPC_A, F.UPC_E, F.EAN_8, F.CODE_128, F.CODE_39, F.ITF, F.QR_CODE].filter(x => x !== undefined), verbose: false,
      experimentalFeatures: { useBarCodeDetectorIfSupported: true } });
    await scanner.start({ facingMode: 'environment' }, {
      fps: 15, qrbox: (w, h) => ({ width: Math.floor(w * 0.92), height: Math.floor(Math.min(h * 0.62, 260)) }),
      videoConstraints: { facingMode: 'environment', width: { ideal: 1920 }, height: { ideal: 1080 }, advanced: [{ focusMode: 'continuous' }] }
    }, text => {
      const t = String(text || '').trim();
      if (/^\d{8,14}$/.test(t) && !gtinValid(t) && !(t.length === 8 && upcEtoA(t) && gtinValid(upcEtoA(t)))) return;   // ignore partial misreads
      handleScan(t);
    }, () => {});
  } catch (e) { stopScanner(); toast('Could not open the camera: ' + (e?.message || e) + '. Allow camera access, or type the number under the barcode.', 'error'); }
};

// every scan (camera, USB scanner or the box) on this page is looked up here instead of the normal item search
const scnBaseHandleScan = handleScan;
handleScan = function (code) {
  if (ROUTE === 'scanner' && ME?.role === 'staff' && !UI.scanHandler) {
    const c = String(code || '').trim(); if (!c) return;
    beep(); if (scanner) stopScanner(); scnLookup(c); return;
  }
  return scnBaseHandleScan(code);
};

function scnResult(c) {
  if (!c) return `<div class="card scn-empty">${icon('scanner')}<h3>Scan any product to look it up</h3>
    <p class="muted">Use the camera, a USB barcode scanner, or type the number under the barcode (UPC or EAN). Try a chocolate bar, a drink or a shampoo bottle.</p>
    <div class="scn-ex"><span class="muted small">Or try an example:</span>${SCN_EXAMPLES.map(([k, n]) => `<button class="btn sm" data-act="scn.try" data-code="${k}">${esc(n)}</button>`).join('')}
      ${S.items[0] ? `<button class="btn sm" data-act="scn.try" data-code="${esc(S.items.find(i => i.kind === 'finished')?.barcode || S.items[0].barcode)}">One of our items</button>` : ''}</div></div>`;
  const ours = c.ours ? D.item[c.ours] : null, dec = ours ? { kind: 'Iced-Out Cougs barcode (Code 128)', internal: true } : scnDecode(c.code);
  const decode = `<div class="scn-dec"><div><span>Barcode</span><b>${esc(c.code)}</b></div><div><span>Format</span><b>${dec.kind || 'Not a retail product code'}</b></div>
      ${dec.kind && !dec.internal ? `<div><span>Check digit</span><b class="${dec.valid ? 'up' : 'neg'}">${dec.valid ? 'Valid' : 'Invalid'}</b></div>` : ''}${dec.country ? `<div><span>Registered in</span><b>${esc(dec.country)}</b></div>` : ''}</div>`;
  const oursCard = ours ? `<div class="scn-ours"><div class="scn-ours-h">${prodImg(ours, 'sm')}<div><div class="ct-k">In our catalog</div><b>${esc(ours.name)}</b><div class="muted small">${esc(ours.sku)} · ${esc(ours.category || '')} · price ${money(ours.price)} · cost ${money(ours.cost)}</div></div></div>
      <div class="scn-locs">${S.locations.map(l => `<div><span>${esc(l.code)}</span><b>${qty(D.qtyAt(ours.id, l.id))}</b></div>`).join('')}<div><span>Total on hand</span><b>${qty(D.onHand(ours.id))}</b></div></div>
      <p class="muted small" style="margin:8px 0 0">Shown for reference only. To sell or move it, scan it on Point of Sale or Inventory.</p></div>` : '';
  if (c.loading) return `<div class="card scn-card"><div class="scn-load"><span class="scn-spin"></span>Looking up ${esc(c.code)} in public product databases…</div>${decode}${oursCard}</div>`;
  if (!c.found) {
    const why = c.internal ? 'This is one of our own barcodes, so it is looked up in our catalog instead of online.' : c.notGtin ? 'This isn\'t a retail product barcode (UPC / EAN), so there is nothing to look up online.'
      : c.offline ? 'The product databases could not be reached. Check the internet connection and scan again. The barcode details below are worked out from the digits alone.'
      : 'None of the public product databases know this barcode yet. That is common for small brands and non-food items.';
    return `<div class="card scn-card"><div class="scn-top"><div class="scn-ph ${ours ? '' : 'none'}">${ours ? prodImg(ours) : icon('scanner')}</div><div><div class="ct-k">${ours ? 'Iced-Out Cougs item' : 'Not found online'}</div><h3>${esc(ours ? ours.name : 'Unknown product')}</h3><p class="muted small" style="margin:4px 0 0">${why}</p></div></div>${decode}${oursCard}</div>`;
  }
  const p = c.p, name = p.product_name || p.product_name_en || p.generic_name || 'Unnamed product', img = p.image_front_url || p.image_url;
  const eco = p.environmental_score_grade || p.ecoscore_grade, co2 = p.environmental_score_data?.agribalyse?.co2_total ?? p.ecoscore_data?.agribalyse?.co2_total;
  const row = (label, list, empty = 'Not listed') => `<div class="scn-row"><span>${label}</span><div>${list.length ? list.slice(0, 8).map(x => `<em>${esc(x)}</em>`).join('') + (list.length > 8 ? `<em>+${list.length - 8} more</em>` : '') : `<i>${empty}</i>`}</div></div>`;
  const countries = scnList(p.countries);
  return `<div class="card scn-card">
    <div class="scn-top"><div class="scn-ph">${img ? `<img src="${esc(img)}" alt="${esc(name)}" loading="lazy" referrerpolicy="no-referrer">` : icon('scanner')}</div>
      <div class="scn-id"><div class="ct-k">${esc(scnList(p.brands).join(', ') || 'Brand not listed')}</div><h3>${esc(name)}</h3>
        <div class="muted small">${[p.quantity, scnList(p.categories).slice(-2).join(' · ')].filter(Boolean).map(esc).join(' · ')}</div>
        <div class="scn-grades">${scnGrade('Nutri-Score', p.nutriscore_grade)}${scnGrade('Green-Score', eco)}${co2 != null && isFinite(+co2) ? `<span class="scn-grade co2">${num(+co2, 2)} kg CO₂e / kg</span>` : ''}</div></div></div>
    <div class="scn-h">Where it comes from</div>
    ${row('Made in', scnList(p.manufacturing_places))}${row('Ingredient origins', scnList(p.origins))}${row('Packaging', scnList(p.packaging))}${row('Certifications', scnList(p.labels), 'None listed')}
    ${row(`Sold in ${countries.length} countr${countries.length === 1 ? 'y' : 'ies'}`, countries)}
    ${decode}${oursCard}
    <p class="muted small scn-src">Source: <a href="${esc(c.url)}" target="_blank" rel="noopener">${esc(c.db)}</a>, a free, crowd-sourced public database. Details depend on what contributors have entered.</p></div>`;
}

PAGES.scanner = () => {
  const u = UI.scn ??= { hist: scnLoad(), cur: null };
  return head('Product Scanner', 'Scan any barcode, not just ours, to see what the product is, who makes it and where it comes from. Look-ups stay on this page: nothing is added to inventory or the reports.') +
    `<div class="scn-wrap"><div><div class="scanbar noprint"><input data-model="scn.q" data-enter="scan.enter" placeholder="Scan or type any barcode (UPC / EAN)…" autocomplete="off" inputmode="numeric" id="scanbox">
        <button class="btn" data-act="scn.camera">Use camera</button></div>${scnResult(u.cur)}</div>
      <div class="card scn-hist"><div class="cardhead"><h2>Recent scans</h2>${u.hist.length ? '<a class="small" data-act="scn.clear">Clear</a>' : ''}</div>
        ${u.hist.length ? u.hist.map(h => `<a class="scn-hi${u.cur?.code === h.code ? ' on' : ''}" data-act="scn.show" data-code="${esc(h.code)}">
          <span class="scn-th">${h.img ? `<img src="${esc(h.img)}" alt="" loading="lazy" referrerpolicy="no-referrer">` : icon('scanner')}</span>
          <span class="scn-hx"><b>${esc(h.name)}</b><small>${esc(h.brand ? h.brand + ' · ' : '')}${esc(h.code)}</small></span></a>`).join('')
        : '<div class="empty">Scans you make on this page appear here. They are kept in this browser only.</div>'}</div></div>`;
};
AFTER.scanner = () => { if (!UI.scn?.cur) $('#scanbox')?.focus(); };
ACT['scn.try'] = d => scnLookup(d.code);
ACT['scn.show'] = d => { const h = UI.scn.hist.find(x => x.code === d.code); if (!h) return; if (h.data?.loading) return scnLookup(d.code); UI.scn.cur = { ...h.data, ours: findItemByCode(d.code)?.id || null }; render(); };
ACT['scn.clear'] = () => { UI.scn.hist = []; UI.scn.cur = null; scnSave(); render(); };
