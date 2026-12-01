/* =====================================================================
   Supply chain control tower: a live map of suppliers, the workshop /
   warehouse and the stores. Display only - it reads S and D and never
   changes any data. Clicks only select what the side panel shows.
   ===================================================================== */
'use strict';

ICON_PATHS.tower = '<path d="M4.9 16.1C1 12.2 1 5.8 4.9 1.9" /> <path d="M7.8 4.7a6.14 6.14 0 0 0-.8 7.5" /> <circle cx="12" cy="9" r="2" /> <path d="M16.2 4.8c2 2 2.26 5.11.8 7.47" /> <path d="M19.1 1.9a9.96 9.96 0 0 1 0 14.1" /> <path d="M9.5 18h5" /> <path d="m8 22 4-11 4 11" />';
NAV_ICON.tower = 'tower';
NAV[0][1].push(['tower', 'Control Tower']);

// map positions in a 1000 x 580 view (Provo / Orem in the middle, suppliers placed by direction)
const CT_CITY = [[/salt lake/i, 395, 46], [/orem/i, 715, 112], [/denver/i, 918, 215], [/moab/i, 800, 418], [/albuquerque/i, 900, 520],
  [/los angeles/i, 100, 468], [/las vegas/i, 140, 360], [/phoenix/i, 430, 540], [/boise/i, 190, 70], [/ogden/i, 300, 40]];
const CT_SPARE = [[95, 175], [95, 290], [250, 538], [610, 540], [930, 360], [600, 36], [160, 520], [860, 90]];
const CT_HUB = [470, 352], CT_STORES = [[388, 232], [592, 182], [612, 322], [356, 360]];
const CT_TONE = { ok: '#12925A', warn: '#D99A12', bad: '#C7354B' };
let CT_PREV = null;

const ctClamp = (v, a, b) => Math.max(a, Math.min(b, v));
function ctCurve(a, b, bend = 0.16) {            // quadratic curve between two points, bowed to one side
  const mx = (a[0] + b[0]) / 2, my = (a[1] + b[1]) / 2, dx = b[0] - a[0], dy = b[1] - a[1];
  const c = [mx - dy * bend, my + dx * bend];
  return { a, b, c, d: `M${a[0].toFixed(1)} ${a[1].toFixed(1)} Q${c[0].toFixed(1)} ${c[1].toFixed(1)} ${b[0].toFixed(1)} ${b[1].toFixed(1)}`,
    at: t => [(1 - t) ** 2 * a[0] + 2 * (1 - t) * t * c[0] + t * t * b[0], (1 - t) ** 2 * a[1] + 2 * (1 - t) * t * c[1] + t * t * b[1]],
    len: Math.hypot(dx, dy) };
}
// trim a curve so it starts / ends at the edge of the nodes instead of their centres
function ctTrimmed(a, b, ra, rb, bend) {
  const full = ctCurve(a, b, bend), L = Math.max(1, full.len);
  const p = full.at(ctClamp(ra / L, 0, 0.45)), q = full.at(1 - ctClamp(rb / L, 0, 0.45));
  return ctCurve(p, q, bend);
}

function ctData() {
  const t = S.today, pl = planner();
  const hub = pl.hub, fc = Object.fromEntries(pl.items.map(f => [f.it.id, f]));
  const carries = (i, l) => D.inv[i] && Object.prototype.hasOwnProperty.call(D.inv[i], l);
  const todayLoc = {}; for (const [d, l, n, sub] of S.sales_loc_daily) if (d === t) todayLoc[l] = { n: N(n), sub: N(sub) };

  // ----- locations and their stock health -----
  let si = 0;
  const locs = S.locations.map(l => {
    const isHub = l.id === hub.id, xy = isHub ? CT_HUB : (CT_STORES[si++] || [480 + si * 40, 470]);
    const rows = S.items.filter(i => i.active && carries(i.id, l.id) && (isHub || i.sellable));
    const back = [], low = []; let ok = 0;
    for (const it of rows) {
      const have = D.qtyAt(it.id, l.id), orders = D.soDemLoc[it.id + ':' + l.id] || 0;
      if (orders > have) { back.push({ it, n: orders - have }); continue; }
      if (isHub) { if (D.stat[it.id]?.low) low.push({ it, why: `position ${qty(D.stat[it.id].position)} vs reorder point ${qty(it.reorder_point)}` }); else ok++; continue; }
      const rate = fc[it.id] ? fc[it.id].daily * pl.share(l.id) : 0, free = have - orders;
      if (free <= 0) low.push({ it, why: 'none left after open orders' });
      else if (rate > 0 && free / rate < 7) low.push({ it, why: `about ${Math.floor(free / rate)} day(s) of sales left` });
      else ok++;
    }
    const health = rows.length ? ok / rows.length * 100 : 100;
    const tone = health >= 90 ? 'ok' : health >= 75 ? 'warn' : 'bad';
    const units = sum(rows, it => Math.max(0, D.qtyAt(it.id, l.id)));
    const value = sum(S.items, it => D.qtyAt(it.id, l.id) * N(it.cost));
    const so = D.openSO.filter(o => o.location_id === l.id);
    const prod = isHub ? S.production_orders.filter(w => w.status === 'Planned' || w.status === 'In Process') : [];
    return { l, isHub, xy, r: isHub ? 34 : 27, rows, back: back.sort((a, b) => b.n - a.n), low, ok, health, tone, units, value,
      today: todayLoc[l.id] || { n: 0, sub: 0 }, so, soValue: sum(so, soValue), prod };
  });
  const locById = Object.fromEntries(locs.map(x => [x.l.id, x]));

  // ----- suppliers -----
  let sp = 0; const used = new Set();
  const sups = S.suppliers.filter(s => s.active !== false || S.purchase_orders.some(p => p.supplier_id === s.id && (p.status === 'Order Sent' || p.status === 'Draft'))).map(s => {
    let xy = null;
    for (const [re, x, y] of CT_CITY) if (re.test(s.address || '') && !used.has(x + ':' + y)) { xy = [x, y]; used.add(x + ':' + y); break; }
    if (!xy) xy = CT_SPARE[sp++ % CT_SPARE.length];
    return { s, xy, sc: D.score[s.id] || {} };
  });
  const supById = Object.fromEntries(sups.map(x => [x.s.id, x]));

  // ----- purchase orders on the road -----
  const pos = S.purchase_orders.filter(p => (p.status === 'Order Sent' || p.status === 'Draft') && supById[p.supplier_id] && locById[p.location_id]).map(p => {
    const sent = dstr(p.sent_at) || dstr(p.created_at) || t, exp = p.expected_date || t;
    const span = Math.max(1, diffDays(exp, sent));
    const open = sum(p.lines, l => Math.max(0, N(l.qty_ordered) - N(l.qty_received)));
    const val = sum(p.lines, l => Math.max(0, N(l.qty_ordered) - N(l.qty_received)) * N(l.unit_cost));
    const draft = p.status === 'Draft', late = !draft && exp < t;
    return { p, draft, late, daysLate: late ? diffDays(t, exp) : 0, daysLeft: diffDays(exp, t), units: open, value: val,
      prog: draft ? 0 : late ? 1 : ctClamp(diffDays(t, sent) / span, 0.06, 0.97), partial: p.lines.some(l => N(l.qty_received) > 0) };
  });

  // ----- recent transfers (from the latest stock movements) -----
  const byRef = {};
  for (const x of S.txns) if (x.type === 'transfer_in' || x.type === 'transfer_out') {
    const r = (byRef[x.ref || x.id] ??= { ref: x.ref, ts: x.ts, units: 0 });
    if (x.type === 'transfer_out') r.from = x.location_id; else { r.to = x.location_id; r.units += N(x.qty_change); r.item = x.item_id; }
  }
  const moves = Object.values(byRef).filter(r => r.from && r.to && dstr(r.ts) >= addDays(t, -6));
  const pairs = {};
  for (const m of moves) { const k = m.from + '>' + m.to; const pr = (pairs[k] ??= { from: m.from, to: m.to, units: 0, n: 0, today: false, last: m.ts }); pr.units += m.units; pr.n++; if (dstr(m.ts) === t) pr.today = true; if (m.ts > pr.last) pr.last = m.ts; }

  // ----- live feed -----
  const feed = [];
  for (const x of S.txns) {
    if (feed.length >= 4) break;
    if (x.type === 'transfer_out' || x.type === 'opening') continue;
    const it = D.item[x.item_id], l = D.loc[x.location_id];
    let text;
    if (x.type === 'transfer_in') { const r = byRef[x.ref || x.id]; text = `Transfer ${D.loc[r?.from]?.code || '?'} → ${l?.code || '?'}: ${qty(x.qty_change)} × ${it?.name || 'item'}`; }
    else text = `${TXN[x.type] || x.type} at ${l?.code || '?'}: ${N(x.qty_change) > 0 ? '+' : ''}${qty(x.qty_change)} × ${it?.name || 'item'}`;
    feed.push({ ts: x.ts, type: x.type, text, who: x.user_name });
  }
  return { t, hub, locs, locById, sups, supById, pos, pairs: Object.values(pairs), moves, feed };
}

// ring split into healthy / running low / backordered, clockwise from the top
function ctSegments(L, R) {
  const C = 2 * Math.PI * R, n = Math.max(1, L.rows.length), parts = [[L.ok, CT_TONE.ok], [L.low.length, CT_TONE.warn], [L.back.length, CT_TONE.bad]].filter(p => p[0] > 0);
  if (!L.rows.length) return `<circle class="arc" r="${R}" style="stroke:${CT_TONE.ok}"/>`;
  const gap = parts.length > 1 ? 3 : 0; let at = 0;
  return parts.map(([q, col]) => { const len = C * q / n, seg = Math.max(0.5, len - gap);
    const el = `<circle class="arc" r="${R}" style="stroke:${col};stroke-dasharray:${seg.toFixed(1)} ${C.toFixed(1)};stroke-dashoffset:${(-at).toFixed(1)}" transform="rotate(-90)"/>`; at += len; return el; }).join('');
}
function ctSvg(d, ping) {
  const sel = UI.ct.sel || '';
  const out = [];
  const hubXY = d.locById[d.hub.id].xy;
  // backdrop: radar rings around the valley
  out.push(`<circle class="ct-zone" cx="490" cy="272" r="172"/><text class="ct-zone-l" x="490" y="462" text-anchor="middle">UTAH VALLEY · PROVO / OREM</text>`);
  for (const r of [260, 360, 470]) out.push(`<circle class="ct-ring" cx="${hubXY[0]}" cy="${hubXY[1]}" r="${r}"/>`);

  // supplier network (faint) and live shipments
  const routes = {};
  for (const x of d.pos) (routes[x.p.supplier_id + '>' + x.p.location_id] ??= []).push(x);
  for (const s of d.sups) if (!Object.keys(routes).some(k => k.startsWith(s.s.id + '>'))) {
    const c = ctTrimmed(s.xy, hubXY, 12, d.locById[d.hub.id].r + 6, 0.12);
    out.push(`<path class="ct-idle" d="${c.d}"/>`);
  }
  for (const [k, list] of Object.entries(routes)) {
    const [sid, lid] = k.split('>').map(Number), s = d.supById[sid], L = d.locById[lid];
    const c = ctTrimmed(s.xy, L.xy, 12, L.r + 8, 0.12);
    const live = list.filter(x => !x.draft), late = live.some(x => x.late), focus = sel === 'S' + sid || sel === 'L' + lid;
    if (!live.length) { out.push(`<path class="ct-draft${focus ? ' on' : ''}" d="${c.d}"/>`); continue; }
    out.push(`<path class="ct-route${late ? ' late' : ''}${focus ? ' on' : ''}" d="${c.d}"/>`);
    const dur = (2.6 + c.len / 160).toFixed(1);
    for (let i = 0; i < 3; i++) out.push(`<circle class="ct-dot${late ? ' late' : ''}" r="2.6"><animateMotion dur="${dur}s" begin="-${(i * dur / 3).toFixed(2)}s" repeatCount="indefinite" path="${c.d}"/></circle>`);
    for (const x of live) {
      const [px, py] = c.at(x.prog);
      const tip = `${x.p.number} · ${s.s.name} → ${L.l.code} · ${qty(x.units)} units · ${x.late ? `${x.daysLate} day(s) late` : `due ${fshort(x.p.expected_date)}`}`;
      out.push(`<g class="ct-truck${x.late ? ' late' : ''}" transform="translate(${px.toFixed(1)} ${py.toFixed(1)})" data-act="ct.sel" data-k="S${sid}"><title>${esc(tip)}</title>
        <circle r="11" class="halo"/><rect x="-8" y="-5" width="10" height="8" rx="1.5"/><path d="M2.6 -2.6h3l2.4 2.6v3h-5.4z"/><circle cx="-5" cy="4" r="1.6" class="w"/><circle cx="4.6" cy="4" r="1.6" class="w"/></g>`);
    }
  }

  // transfers between our own locations
  const linked = new Set();
  for (const pr of d.pairs) {
    const A = d.locById[pr.from], B = d.locById[pr.to]; if (!A || !B) continue;
    linked.add([pr.from, pr.to].sort().join('-'));
    const c = ctTrimmed(A.xy, B.xy, A.r + 6, B.r + 8, 0.2);
    const w = (2 + Math.min(4, pr.units / 25)).toFixed(1);
    out.push(`<path class="ct-xfer${pr.today ? ' today' : ''}" style="stroke-width:${w}px" d="${c.d}"><title>${esc(`${qty(pr.units)} units moved ${A.l.code} → ${B.l.code} in ${pr.n} transfer(s) this week`)}</title></path>`);
  }
  for (const L of d.locs) if (!L.isHub && !linked.has([d.hub.id, L.l.id].sort().join('-'))) {
    const H = d.locById[d.hub.id], c = ctTrimmed(H.xy, L.xy, H.r + 6, L.r + 8, 0.2);
    out.push(`<path class="ct-link" d="${c.d}"/>`);
  }

  // supplier nodes
  for (const s of d.sups) {
    const [x, y] = s.xy, side = Math.abs(x - hubXY[0]) < 170;      // suppliers straight above / below the hub get their label beside them, off the route
    const anchor = side ? 'start' : x > 840 ? 'end' : x < 160 ? 'start' : 'middle';
    const lx = side ? 20 : anchor === 'end' ? 14 : anchor === 'start' ? -14 : 0, ny = side ? -1 : 29, sy = side ? 14 : 44;
    const hit = side ? [-16, -18, 240, 40] : [anchor === 'end' ? -170 : anchor === 'start' ? -16 : -90, -16, anchor === 'middle' ? 180 : 186, 66];
    const city = (s.s.address || '').split(',')[0];
    const open = d.pos.filter(p => p.p.supplier_id === s.s.id && !p.draft), late = open.some(p => p.late);
    out.push(`<g class="ct-sup${sel === 'S' + s.s.id ? ' sel' : ''}${late ? ' late' : open.length ? ' busy' : ''}" transform="translate(${x} ${y})" data-act="ct.sel" data-k="S${s.s.id}" tabindex="0" role="button" aria-label="${esc(s.s.name)}">
      <rect class="hit" x="${hit[0]}" y="${hit[1]}" width="${hit[2]}" height="${hit[3]}" rx="8"/><rect x="-11" y="-11" width="22" height="22" rx="6" transform="rotate(45)"/><text class="ct-n" x="${lx}" y="${ny}" text-anchor="${anchor}">${esc(s.s.name)}</text>
      <text class="ct-s" x="${lx}" y="${sy}" text-anchor="${anchor}">${esc(city)} · ${N(s.s.lead_time_days)}-day lead${open.length ? ` · ${open.length} on the way` : ''}</text></g>`);
  }

  // our locations: ring = stock health
  for (const L of d.locs) {
    const [x, y] = L.xy, R = L.r, col = CT_TONE[L.tone];
    const sub = L.isHub ? `${L.prod.length} production order(s) · ${qty(sum(L.prod, w => w.qty_planned))} units` : `${L.today.n} sale(s) today · ${money(L.today.sub)}`;
    out.push(`<g class="ct-loc${L.isHub ? ' hub' : ''}${sel === 'L' + L.l.id ? ' sel' : ''}" transform="translate(${x} ${y})" data-act="ct.sel" data-k="L${L.l.id}" tabindex="0" role="button" aria-label="${esc(L.l.name)}, stock health ${Math.round(L.health)}%">
      ${ping.has(L.l.id) ? `<circle class="ct-ping" r="${R}" style="stroke:${col}"/><circle class="ct-ping p2" r="${R}" style="stroke:${col}"/>` : ''}
      <rect class="hit" x="-80" y="${-R - 8}" width="160" height="${2 * R + 52}" rx="10"/>
      <circle class="core" r="${R - 5}"/><circle class="track" r="${R}"/>${ctSegments(L, R)}
      <text class="code" y="${L.isHub ? -3 : -2}" text-anchor="middle">${esc(L.l.code)}</text><text class="pct" y="${L.isHub ? 13 : 12}" text-anchor="middle" style="fill:${col}">${Math.round(L.health)}%</text>
      <text class="ct-n" y="${R + 20}" text-anchor="middle">${esc(L.l.name)}</text><text class="ct-s" y="${R + 35}" text-anchor="middle">${esc(sub)}</text>
      ${L.so.length ? `<g transform="translate(${R * 0.72} ${-R * 0.72})"><circle r="10" class="sob"/><text class="sobt" y="3.6" text-anchor="middle">${L.so.length}</text><title>${L.so.length} open customer order(s)</title></g>` : ''}</g>`);
  }
  return `<svg class="ct-map" viewBox="0 0 1000 580" role="img" aria-label="Supply chain map: suppliers, workshop and stores">
    <defs><radialGradient id="ct-bg" cx="47%" cy="55%" r="80%"><stop offset="0" stop-color="#FFFFFF"/><stop offset="1" stop-color="#F2F5FA"/></radialGradient>
    <pattern id="ct-grid" width="24" height="24" patternUnits="userSpaceOnUse"><circle cx="1" cy="1" r="1" fill="#0F1E3C" fill-opacity=".07"/></pattern></defs>
    <rect width="1000" height="580" fill="url(#ct-bg)"/><rect width="1000" height="580" fill="url(#ct-grid)"/>${out.join('')}</svg>`;
}

function ctPanel(d) {
  const sel = UI.ct.sel || '', close = `<a class="ct-x" data-act="ct.sel" data-k="" title="Back to overview">×</a>`;
  const poRow = x => `<div class="ct-po"><div class="ct-po-h"><b>${esc(x.p.number)}</b><span>${x.draft ? badge('Draft', '') : x.late ? badge(`${x.daysLate} day(s) late`, 'bad') : badge(x.daysLeft === 0 ? 'Due today' : `Due in ${x.daysLeft} day(s)`, 'info')}</span></div>
      <div class="ct-s2">${esc(D.sup[x.p.supplier_id]?.name || '')} → ${esc(D.loc[x.p.location_id]?.code || '')} · ${qty(x.units)} units · ${money(x.value)}${x.partial ? ' · partly received' : ''}</div>
      ${x.draft ? '' : `<div class="ct-bar"><i style="width:${Math.round(x.prog * 100)}%" class="${x.late ? 'late' : ''}"></i></div>`}</div>`;
  if (sel.startsWith('S') && d.supById[+sel.slice(1)]) {
    const s = d.supById[+sel.slice(1)], sc = s.sc, list = d.pos.filter(x => x.p.supplier_id === s.s.id);
    const items = S.items.filter(i => i.supplier_id === s.s.id);
    return `<div class="ct-panel">${close}<div class="ct-k">Supplier</div><h3>${esc(s.s.name)}</h3><div class="ct-s2">${esc(s.s.address || '')} · quoted lead time ${N(s.s.lead_time_days)} days · Net ${N(s.s.terms_days)}</div>
      <div class="ct-stats"><div><b>${sc.onTimePct == null ? '—' : pct(sc.onTimePct, 0)}</b><span>on time</span></div><div><b>${sc.fillPct == null ? '—' : pct(sc.fillPct, 0)}</b><span>fill rate</span></div><div><b>${sc.rating ?? '—'}</b><span>score · ${esc(sc.verdict || 'New')}</span></div></div>
      <div class="ct-h">On the way (${list.filter(x => !x.draft).length})</div>${list.map(poRow).join('') || '<div class="ct-empty">No open purchase orders.</div>'}
      <div class="ct-h">Supplies</div><div class="ct-s2">${items.map(i => esc(i.name)).join(', ') || '—'}</div>
      <div class="ct-acts"><button class="btn sm" data-act="go" data-to="purchasing">Open Purchase Orders</button><button class="btn sm" data-act="go" data-to="suppliers">Scorecard</button></div></div>`;
  }
  if (sel.startsWith('L') && d.locById[+sel.slice(1)]) {
    const L = d.locById[+sel.slice(1)], inc = d.pos.filter(x => x.p.location_id === L.l.id && !x.draft);
    const xin = d.pairs.filter(p => p.to === L.l.id), xout = d.pairs.filter(p => p.from === L.l.id);
    const itemRow = (r, tone) => `<div class="ct-li"><span>${esc(r.it.name)}</span>${tone === 'bad' ? badge(`${qty(r.n)} backordered`, 'bad') : `<em>${esc(r.why)}</em>`}</div>`;
    return `<div class="ct-panel">${close}<div class="ct-k">${L.isHub ? 'Workshop & warehouse' : 'Store'}</div><h3>${esc(L.l.name)}</h3><div class="ct-s2">${esc(L.l.address || '')}</div>
      <div class="ct-stats"><div><b style="color:${CT_TONE[L.tone]}">${Math.round(L.health)}%</b><span>stock health</span></div><div><b>${qty(L.units)}</b><span>units · ${money(L.value)}</span></div><div><b>${L.isHub ? L.prod.length : L.today.n}</b><span>${L.isHub ? 'production orders' : 'sales today'}</span></div></div>
      <div class="ct-s2">${L.ok} of ${L.rows.length} items healthy${L.back.length ? ` · <b class="bad">${L.back.length} backordered</b>` : ''}${L.low.length ? ` · <b class="warn">${L.low.length} running low</b>` : ''}</div>
      ${L.back.length ? `<div class="ct-h">Backordered</div>${L.back.slice(0, 5).map(r => itemRow(r, 'bad')).join('')}` : ''}
      ${L.low.length ? `<div class="ct-h">Running low</div>${L.low.slice(0, 5).map(r => itemRow(r, 'warn')).join('')}${L.low.length > 5 ? `<div class="ct-s2">+ ${L.low.length - 5} more</div>` : ''}` : ''}
      ${L.so.length ? `<div class="ct-h">Open customer orders (${L.so.length})</div><div class="ct-s2">${L.so.slice(0, 4).map(o => `${esc(o.number)} · due ${fshort(o.required_date)}`).join('<br>')} <br>${money(L.soValue)} in total</div>` : ''}
      ${L.prod.length ? `<div class="ct-h">In production</div><div class="ct-s2">${L.prod.map(w => `${esc(w.number)} · ${qty(w.qty_planned)} × ${esc(D.item[w.item_id]?.name || '')} · ${esc(w.status)}`).join('<br>')}</div>` : ''}
      ${inc.length ? `<div class="ct-h">Incoming purchase orders</div>${inc.map(poRow).join('')}` : ''}
      ${xin.length || xout.length ? `<div class="ct-h">Transfers this week</div><div class="ct-s2">${[...xin.map(p => `In from ${esc(D.loc[p.from].code)}: ${qty(p.units)} units`), ...xout.map(p => `Out to ${esc(D.loc[p.to].code)}: ${qty(p.units)} units`)].join('<br>')}</div>` : ''}
      <div class="ct-acts"><button class="btn sm" data-act="go" data-to="inventory">Open Inventory</button><button class="btn sm" data-act="plan.open">Stock planner</button></div></div>`;
  }
  // overview
  const live = d.pos.filter(x => !x.draft);
  return `<div class="ct-panel"><div class="ct-k">Network status</div><h3>Locations</h3>
    ${d.locs.map(L => `<a class="ct-row" data-act="ct.sel" data-k="L${L.l.id}"><span class="ct-dotc" style="background:${CT_TONE[L.tone]}"></span><span class="ct-rn">${esc(L.l.name)}</span><span class="ct-hb"><i style="width:${Math.round(L.health)}%;background:${CT_TONE[L.tone]}"></i></span><b>${Math.round(L.health)}%</b></a>`).join('')}
    <div class="ct-h">Shipments on the way (${live.length})</div>
    ${live.sort((a, b) => b.late - a.late || a.daysLeft - b.daysLeft).slice(0, 3).map(poRow).join('') || '<div class="ct-empty">No open purchase orders.</div>'}
    ${live.length > 3 ? `<div class="ct-s2">+ ${live.length - 3} more · click a supplier for details</div>` : ''}
    <div class="ct-h">Live feed <span class="ct-live"></span></div>
    ${d.feed.map(f => `<div class="ct-feed"><time>${dstr(f.ts) === d.t ? esc(new Date(f.ts).toLocaleTimeString('en-US', { timeZone: 'America/Denver', hour: 'numeric', minute: '2-digit' })) : esc(fshort(f.ts))}</time><span>${esc(f.text)}</span></div>`).join('') || '<div class="ct-empty">No recent activity.</div>'}</div>`;
}

PAGES.tower = () => {
  UI.ct ??= { sel: '', full: false };
  const d = ctData();
  // which locations changed since the last draw (a sale, transfer or receipt) -> ripple on the map
  const snap = Object.fromEntries(d.locs.map(L => [L.l.id, `${L.today.n}|${L.units}|${Math.round(L.health)}`]));
  const ping = new Set(CT_PREV ? d.locs.filter(L => CT_PREV[L.l.id] !== undefined && CT_PREV[L.l.id] !== snap[L.l.id]).map(L => L.l.id) : []);
  CT_PREV = snap;
  const live = d.pos.filter(x => !x.draft), late = live.filter(x => x.late);
  const moved = sum(d.pairs, p => p.units), salesN = sum(d.locs, L => L.today.n), salesV = sum(d.locs, L => L.today.sub);
  return head('Supply Chain Control Tower', 'Suppliers, shipments, transfers and stock health across the whole network on one map. It updates by itself whenever anyone records a sale, transfer or receipt.',
    `<button class="btn" data-act="ct.full">${UI.ct.full ? 'Exit full screen' : 'Full screen'}</button>`) + `
    <div class="kpis ct-kpis">
      <div class="kpi"><div class="l">Shipments on the way</div><div class="v">${live.length}</div><div class="s">${qty(sum(live, x => x.units))} units · ${money(sum(live, x => x.value))}</div></div>
      <div class="kpi"><div class="l">Late shipments</div><div class="v">${late.length}</div><div class="s">${late.length ? `oldest ${Math.max(...late.map(x => x.daysLate))} day(s) past due` : 'everything on schedule'}</div></div>
      <div class="kpi"><div class="l">Moved between locations</div><div class="v">${qty(moved)} units</div><div class="s">${d.moves.length} transfer(s) in the last 7 days</div></div>
      <div class="kpi"><div class="l">Store sales today</div><div class="v">${salesN}</div><div class="s">${money(salesV)} before tax</div></div></div>
    <div class="ct-wrap">
      <div class="ct-stage"><div class="cardhead ct-head"><div><h2>Network map</h2><span class="muted small">Click any location or supplier for details</span></div><span class="ct-upd"><span class="ct-live"></span>Live · updated ${new Date().toLocaleTimeString('en-US', { timeZone: 'America/Denver', hour: 'numeric', minute: '2-digit', second: '2-digit' })}</span></div>${ctSvg(d, ping)}
        <div class="ct-legend"><span><i class="lg-route"></i>On schedule</span><span><i class="lg-late"></i>Late</span><span><i class="lg-draft"></i>Draft PO</span><span><i class="lg-xfer"></i>Transfer</span>
          <span class="ct-lg-ring">Rings: <b style="background:${CT_TONE.ok}"></b>healthy <b style="background:${CT_TONE.warn}"></b>running low <b style="background:${CT_TONE.bad}"></b>backordered</span></div></div>
      ${ctPanel(d)}</div>
    <p class="muted small">Stock health = share of the items a location carries that are not backordered or running low. Stores: running low = under 7 days of expected sales after open orders. Workshop: at or below the reorder point (counting what's incoming). Transfers are from the latest stock movements.</p>`;
};
AFTER.tower = () => { $('.shell')?.classList.toggle('ct-full', !!UI.ct?.full); };

ACT['ct.sel'] = d => { UI.ct.sel = UI.ct.sel === d.k ? '' : (d.k || ''); render(); };
ACT['ct.full'] = () => {
  UI.ct.full = !UI.ct.full;
  try {
    if (UI.ct.full && !document.fullscreenElement) document.documentElement.requestFullscreen?.()?.catch?.(() => {});
    if (!UI.ct.full && document.fullscreenElement) document.exitFullscreen?.()?.catch?.(() => {});
  } catch (e) { /* the focus layout still works without the browser's full-screen mode */ }
  render();
};
document.addEventListener('fullscreenchange', () => { if (!document.fullscreenElement && UI.ct?.full) { UI.ct.full = false; if (ROUTE === 'tower') render(); } });
document.addEventListener('keydown', e => {
  if (ROUTE !== 'tower' || !UI.ct) return;
  if (e.key === 'Escape' && UI.ct.full && !modalFn) { UI.ct.full = false; try { if (document.fullscreenElement) document.exitFullscreen?.()?.catch?.(() => {}); } catch (x) { /* n/a */ } render(); }
  if ((e.key === 'Enter' || e.key === ' ') && e.target?.closest?.('.ct-map [data-act]')) { e.preventDefault(); e.target.closest('[data-act]').dispatchEvent(new MouseEvent('click', { bubbles: true })); }
});
// leaving the tower always ends the full-screen layout
window.addEventListener('hashchange', () => {
  if (ROUTE !== 'tower' && UI.ct?.full) { UI.ct.full = false; try { if (document.fullscreenElement) document.exitFullscreen?.()?.catch?.(() => {}); } catch (e) { /* n/a */ } }
});
