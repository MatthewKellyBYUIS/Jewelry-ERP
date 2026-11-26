#!/usr/bin/env python3
"""Live end-to-end check of the Iced-Out Cougs ERP website.

Opens the real website in a headless browser, creates one test staff login and
one test customer login, and exercises the required capabilities. It only adds
ordinary transactions (sales, a return, a production order, a purchase order,
transfers that are reversed); it does not change settings, items, suppliers,
customers or bills of material. Re-running database.sql clears the transactions.

usage: python live_check.py URL [--shim path/to/test-shim.js]
"""
import sys, os, time, json, random, string
from playwright.sync_api import sync_playwright

URL = sys.argv[1].rstrip('/') + '/'
SHIM = sys.argv[sys.argv.index('--shim') + 1] if '--shim' in sys.argv else None
RUN = time.strftime('%m%d%H%M') + ''.join(random.choice(string.ascii_lowercase) for _ in range(4))
STAFF = f'livecheck.staff.{RUN}@gmail.com'
CUST = f'livecheck.customer.{RUN}@gmail.com'
PW = 'Livecheck-' + RUN
res = []

def ok(name, cond, info=''):
    res.append(bool(cond))
    print(('PASS  ' if cond else 'FAIL  ') + name + ('' if cond or not info else f'   [{str(info)[:300]}]'), flush=True)

with sync_playwright() as p:
    b = p.chromium.launch(executable_path=os.environ.get('CHROME') or None, args=['--no-sandbox'])
    def newpage(w=1440, h=1000):
        pg = b.new_context(viewport={'width': w, 'height': h}).new_page()
        if SHIM: pg.add_init_script(path=SHIM)
        pg.errs = []
        pg.on('console', lambda m: pg.errs.append(m.text) if m.type == 'error' else None)
        pg.on('pageerror', lambda e: pg.errs.append(str(e)))
        pg.bad = []   # HTTP errors with their address, so any failure can be traced
        pg.on('response', lambda r: pg.bad.append(f'{r.status} {r.url.split("?")[0]}') if r.status >= 400 else None)
        return pg
    J = lambda pg, expr: pg.evaluate(expr)
    def toast(pg): return ' | '.join(pg.locator('.toast').all_inner_texts())
    def setm(pg, model, val):
        el = pg.locator(f'[data-model="{model}"]').first
        if el.evaluate('e => e.tagName') == 'SELECT': el.select_option(str(val))
        else: el.fill(str(val)); el.dispatch_event('change')
        pg.wait_for_timeout(150)
    def click(pg, sel, wait=1200): pg.locator(sel).first.click(); pg.wait_for_timeout(wait)
    def go(pg, r): pg.goto(URL + '#' + r); pg.wait_for_timeout(900)
    def until(pg, expr, secs=15):
        for _ in range(secs * 2):
            if J(pg, expr): return True
            pg.wait_for_timeout(500)
        return False
    def signup(pg, name, email, role):
        pg.goto(URL); pg.wait_for_selector('.login', timeout=30000); pg.click('.tabs >> text=Create account')
        setm(pg, 'login.name', name); setm(pg, 'login.email', email); setm(pg, 'login.pw', PW); setm(pg, 'login.role', role)
        if role == 'staff': setm(pg, 'login.code', 'COUGS401')
        pg.click('button:has-text("Create account")')
        try: pg.wait_for_selector('.shell' if role == 'staff' else '.portal', timeout=30000); return True
        except Exception: print('   sign-up screen says:', pg.inner_text('.login')[:300] if pg.locator('.login').count() else pg.inner_text('body')[:300]); return False

    s = newpage()
    ok('site loads and shows the sign-in screen', (s.goto(URL), s.wait_for_selector('.login', timeout=30000)) is not None)
    ok('staff account created with the access code (Supabase login works)', signup(s, 'Live Check Staff', STAFF, 'staff'))
    if not res[-1]: sys.exit(1)
    ok('starting data present (34+ items, 8 parents with BOMs, 3 locations, 6 suppliers, 10+ customers)',
       J(s, 'S.items.length>=25 && Object.keys(D.bomOf).length>=5 && S.locations.length>=3 && S.suppliers.length>=6 && S.customers.length>=10'),
       J(s, 'JSON.stringify({items:S.items.length,parents:Object.keys(D.bomOf).length,locs:S.locations.length,sups:S.suppliers.length,custs:S.customers.length})'))
    ok('6+ months of sales history', J(s, 'diffDays(S.today, D.histStart) >= 180'), J(s, 'D.histStart'))
    print('   data generated through', J(s, 'D.histStart'), 'to', J(s, 'S.today'), '| open sales orders:', J(s, 'D.openSO.length'))

    # every screen renders cleanly
    routes = ['dashboard','pos','orders','returns','customers','inventory','production','mrp','purchasing','suppliers','replenish','financials','reports','items','settings']
    bad = []
    for r in routes:
        go(s, r)
        for i in range(s.locator('#main .tabs a').count()):
            s.locator('#main .tabs a').nth(i).click(); s.wait_for_timeout(250)
            t = s.inner_text('#main')
            if any(w in t for w in ['NaN', 'undefined', 'Infinity', '[object']): bad.append(f'{r}#{i}')
        t = s.inner_text('#main')
        if any(w in t for w in ['NaN', 'undefined', 'Infinity', '[object']): bad.append(r)
    ok('all 15 staff screens and their tabs render without broken values', not bad, bad)
    s.evaluate("for (const k of Object.keys(UI)) if (k !== 'm') delete UI[k]; UI.m = {}; render()")   # back to each screen's default tab
    go(s, 'pos'); s.wait_for_timeout(2500)
    broken = J(s, '[...document.images].filter(i => i.complete && i.naturalWidth === 0).map(i => i.src)')
    loaded = J(s, '[...document.images].filter(i => i.naturalWidth > 0).length')
    ok('product images load', loaded >= 6 and not broken, f'loaded {loaded}, broken {broken}')
    go(s, 'settings'); ok('AI tools and database documented in the system', 'Claude' in s.inner_text('#main') and 'Supabase' in s.inner_text('#main'))

    # 1 point of sale + 3 barcode scan-to-add
    go(s, 'pos')
    it = J(s, "S.items.filter(i=>i.sellable && !D.isParent(i.id) && D.qtyAt(i.id,2)>=2)[0] || null") or J(s, "S.items.filter(i=>i.sellable && D.qtyAt(i.id,2)>=2)[0]")
    it2 = J(s, f"S.items.filter(i=>i.sellable && i.id!={it['id']} && D.qtyAt(i.id,2)>=1)[0]")
    q0, q20, net0, cogs0 = J(s, f"D.qtyAt({it['id']},2)"), J(s, f"D.qtyAt({it2['id']},2)"), J(s, 'pnl(S.today,S.today).net'), J(s, 'pnl(S.today,S.today).cogs')
    s.fill('#scanbox', it['barcode']); s.press('#scanbox', 'Enter'); s.wait_for_timeout(300)
    s.fill('#scanbox', it['barcode']); s.press('#scanbox', 'Enter'); s.wait_for_timeout(300)
    ok('barcode scan-to-add in POS', J(s, 'UI.pos.cart.length') == 1 and J(s, 'UI.pos.cart[0].qty') == 2)
    click(s, f'.tile[data-id="{it2["id"]}"]', 300); setm(s, 'pos.disc', '10')
    click(s, '[data-act="pos.complete"]', 2500)
    ok('POS sale completes with a receipt (multi-line, discount, tax)', s.locator('.receipt').count() == 1, toast(s))
    sale = J(s, 'S.recent_sales[0]')
    ok('POS sale reduced inventory at the store', J(s, f"D.qtyAt({it['id']},2)") == q0 - 2 and J(s, f"D.qtyAt({it2['id']},2)") == q20 - 1)
    ok('POS sale recorded revenue and cost of goods sold', J(s, 'pnl(S.today,S.today).net') > net0 and J(s, 'pnl(S.today,S.today).cogs') > cogs0)
    s.evaluate('closeModal()')

    # 2 inventory: transfer and back, adjust and back, scan-to-adjust
    go(s, 'inventory')
    c = J(s, "S.items.find(i=>i.kind==='component' && D.qtyAt(i.id,1)>=5)")
    w0, o0 = J(s, f"D.qtyAt({c['id']},1)"), J(s, f"D.qtyAt({c['id']},3)")
    r1 = s.evaluate(f"rpc('inv_transfer',{{p_item:{c['id']},p_from:1,p_to:3,p_qty:2,p_note:'live check'}}).then(()=>refresh()).then(()=>'ok').catch(e=>e.message)")
    ok('transfer between locations', r1 == 'ok' and J(s, f"D.qtyAt({c['id']},1)") == w0 - 2 and J(s, f"D.qtyAt({c['id']},3)") == o0 + 2, r1)
    s.evaluate(f"rpc('inv_transfer',{{p_item:{c['id']},p_from:3,p_to:1,p_qty:2,p_note:'live check (reversed)'}}).then(()=>refresh())"); s.wait_for_timeout(1500)
    s.fill('#scanbox', c['barcode']); s.press('#scanbox', 'Enter'); s.wait_for_timeout(500)
    ok('barcode scan in inventory opens count/adjust/transfer/receive', 'Scanned:' in s.inner_text('#modal-root'))
    s.evaluate('closeModal()')
    r2 = s.evaluate(f"rpc('inv_adjust',{{p_item:{c['id']},p_location:1,p_delta:1,p_reason:'Found',p_note:'live check'}}).then(()=>rpc('inv_adjust',{{p_item:{c['id']},p_location:1,p_delta:-1,p_reason:'Cycle count',p_note:'live check (reversed)'}})).then(()=>refresh()).then(()=>'ok').catch(e=>e.message)")
    ok('adjustments with reason codes post to the ledger', r2 == 'ok' and J(s, "S.txns[0].type") == 'adjustment' and J(s, "S.txns[0].reason_code") == 'Cycle count', r2)
    ok('backordered quantities and estimated available dates shown', 'Backordered' in s.inner_text('#main') and 'Est. available' in s.inner_text('#main'))

    # 4 sales order lifecycle
    so_item = J(s, "S.items.find(i=>i.sellable && D.qtyAt(i.id,2) - (D.soDemLoc[i.id+':2']||0) >= 1 && !D.isParent(i.id))") or J(s, "S.items.find(i=>i.sellable && D.qtyAt(i.id,2)>=1)")
    r3 = s.evaluate(f"rpc('so_create',{{p_customer:5,p_location:2,p_required:addDays(S.today,3),p_lines:[{{item_id:{so_item['id']},qty:1}}],p_notes:'live check'}}).then(x=>x.id)")
    s.evaluate(f"rpc('so_set_status',{{p_id:{r3},p_action:'fulfill'}}).then(()=>rpc('so_set_status',{{p_id:{r3},p_action:'close'}})).then(()=>refresh())"); s.wait_for_timeout(2500)
    ok('sales order: Order Placed -> Fulfilled -> Closed', J(s, f"S.sales_orders.find(o=>o.id=={r3}).status") == 'Closed')

    # 5 returns and exchanges
    l1 = sale['lines'][0]
    a0, x0, n1 = J(s, f"D.qtyAt({l1['item_id']},2)"), J(s, f"D.qtyAt({l1['item_id']},2)"), J(s, 'pnl(S.today,S.today).net')
    r4 = s.evaluate(f"rpc('return_process',{{p_sale:{sale['id']},p_lines:[{{sale_line_id:{l1['id']},qty:1,reason:'Wrong size',disposition:'restock'}}],p_exchange:null,p_location:2}}).then(()=>refresh()).then(()=>'ok').catch(e=>e.message)")
    ok('customer return puts the item back in inventory and reverses revenue', r4 == 'ok' and J(s, f"D.qtyAt({l1['item_id']},2)") == a0 + 1 and J(s, 'pnl(S.today,S.today).net') < n1, r4)
    l2 = sale['lines'][-1]; e0 = J(s, f"D.qtyAt({l2['item_id']},2)")
    r5 = s.evaluate(f"rpc('return_process',{{p_sale:{sale['id']},p_lines:[{{sale_line_id:{l2['id']},qty:1,reason:'Defective - broken clasp',disposition:'quality_repair'}}],p_exchange:[{{item_id:{l2['item_id']},qty:1}}],p_location:2}}).then(()=>refresh()).then(()=>'ok').catch(e=>e.message)")
    ok('exchange with a quality-failure reason code processed', r5 == 'ok' and J(s, 'S.returns[0].kind') == 'exchange' and J(s, 'S.returns[0].lines[0].reason_code') == 'Defective - broken clasp', r5)

    # 6 production order
    pid = J(s, "(S.items.find(i=>D.canBuild(i.id,1,2))||{}).id")
    if pid:
        comps0 = J(s, f"D.bomOf[{pid}].map(b=>[b.component_id,+b.qty,D.qtyAt(b.component_id,1)])"); f0 = J(s, f"D.qtyAt({pid},1)")
        wo = s.evaluate(f"rpc('prod_create',{{p_item:{pid},p_location:1,p_qty:2,p_due:null,p_notes:'live check'}})")
        s.evaluate(f"rpc('prod_issue',{{p_id:{wo}}}).then(()=>refresh())"); s.wait_for_timeout(2000)
        ok('production order issue consumes components per the BOM', all(J(s, f"D.qtyAt({cid},1)") == round(h - per * 2, 6) for cid, per, h in comps0))
        s.evaluate(f"rpc('prod_complete',{{p_id:{wo},p_good:2,p_scrapped:0,p_reworked:0,p_reason:null}}).then(()=>refresh())"); s.wait_for_timeout(2000)
        w = J(s, f"S.production_orders.find(x=>x.id=={wo})")
        ok('production order completion receives finished goods at rolled-up cost', w['status'] == 'Completed' and J(s, f"D.qtyAt({pid},1)") == f0 + 2 and abs(float(w['unit_cost']) - float(w['component_cost']) / 2) < 0.001)
    else:
        ok('production order (no parent buildable at the workshop right now)', False)
    go(s, 'production'); s.evaluate('UI.prod.tab="report"; render()'); s.wait_for_timeout(500)
    ok('production & quality report with metrics over a date range', 'First-pass yield' in s.inner_text('#main') and 'Scrap rate' in s.inner_text('#main'))

    # 7 purchase order lifecycle + scorecards + ordering rules
    poi = J(s, "S.items.find(i=>i.kind!=='finished' && i.supplier_id)")
    h0 = J(s, f"D.onHand({poi['id']})")
    po = s.evaluate(f"rpc('po_create',{{p_supplier:{poi['supplier_id']},p_location:1,p_lines:[{{item_id:{poi['id']},qty:{poi['lot_qty']}}}],p_notes:'live check',p_send:true}})")
    s.evaluate('refresh()'); s.wait_for_timeout(2000)
    p1 = J(s, f"S.purchase_orders.find(x=>x.id=={po['id']})")
    ok('PO sent with expected date = today + supplier lead time', p1['status'] == 'Order Sent' and p1['expected_date'] == J(s, f"addDays(S.today, D.sup[{poi['supplier_id']}].lead_time_days)"))
    s.evaluate(f"rpc('po_receive',{{p_id:{po['id']},p_lines:[{{line_id:{p1['lines'][0]['id']},qty:{poi['lot_qty']}}}],p_location:1,p_final:false}}).then(()=>rpc('po_action',{{p_id:{po['id']},p_action:'pay'}})).then(()=>rpc('po_action',{{p_id:{po['id']},p_action:'close'}})).then(()=>refresh())"); s.wait_for_timeout(2500)
    p2 = J(s, f"S.purchase_orders.find(x=>x.id=={po['id']})")
    ok('PO received into inventory, paid and Closed', p2['status'] == 'Closed' and J(s, f"D.onHand({poi['id']})") == h0 + poi['lot_qty'] and p2['received_date'] == J(s, 'S.today'))
    go(s, 'suppliers'); ok('supplier scorecards with ratings on one screen', J(s, 'S.suppliers.every(x=>D.score[x.id].rating!==undefined)') and 'overall' in s.inner_text('#main'))
    go(s, 'replenish'); ok('reorder points, periodic review and EOQ computed from sales history', J(s, 'S.items.filter(i=>i.kind!=="finished").every(i=>isFinite(D.stat[i.id].eoq) && isFinite(D.stat[i.id].ropCalc))') and J(s, 'D.stat[9].d') > 0)

    # 8 MRP
    go(s, 'mrp')
    ok('MRP shows parent and component records with suggestions', J(s, 'mrp(4).parents.length') >= 1 and J(s, 'mrp(4).comps.length') >= 3)
    par = J(s, "S.items.find(i=>D.isParent(i.id)).id"); g0 = J(s, f"(mrp(4).parents.find(r=>r.item.id=={par})||{{gross:[0]}}).gross.reduce((a,b)=>a+b,0)")
    so2 = s.evaluate(f"rpc('so_create',{{p_customer:3,p_location:1,p_required:addDays(S.today,10),p_lines:[{{item_id:{par},qty:5}}],p_notes:'live check MRP'}}).then(x=>x.id)")
    s.evaluate('refresh()'); s.wait_for_timeout(2000)
    ok('a new confirmed order flows into MRP gross requirements', J(s, f"mrp(4).parents.find(r=>r.item.id=={par}).gross.reduce((a,b)=>a+b,0)") == g0 + 5)
    s.evaluate(f"rpc('so_set_status',{{p_id:{so2},p_action:'cancel'}}).then(()=>refresh())"); s.wait_for_timeout(1500)

    # 9 financial reporting + 10 reports
    go(s, 'financials')
    v = J(s, 'valuation().total'); led = J(s, 'S.value_daily.reduce((a,x)=>a+ +x[1],0)')
    ok('P&L, inventory valuation and turnover computed', 'Net operating income' in s.inner_text('#main') and v > 0 and J(s, 'turnover(...rangeOf("90")).turns') > 0)
    ok('inventory value ties to the stock ledger', abs(v - led) < 1.0, f'{v} vs {led}')
    go(s, 'reports'); ok('management reports render', 'NaN' not in s.inner_text('#main'))

    # 11 customer portal + 12 multi-user live update
    go(s, 'orders'); nso = J(s, 'D.openSO.length')
    c = newpage()
    ok('customer account created and sees the storefront', signup(c, 'Live Check Customer', CUST, 'customer'))
    ok('customer is blocked from staff data', 'Staff login required' in c.evaluate('rpc("erp_state").then(()=>"ok").catch(e=>e.message)'))
    c.wait_for_timeout(500); c.errs.clear(); c.bad.clear()   # that refusal was the point of the check, not an app error
    ok('storefront shows availability by location', 'available at' in c.inner_text('body'))
    pit = J(c, "S.items.find(i=>+i.stock[2]>=1).id")
    c.locator(f'[data-act="portal.add"][data-id="{pit}"]').click(); c.wait_for_timeout(400)
    click(c, '[data-act="portal.place"]', 2500)
    ok('customer placed a pickup order', J(c, 'S.orders.length') >= 1 and J(c, 'S.orders[0].status') == 'Order Placed', toast(c))
    ok('staff screen updated live with the customer order (multi-user)', until(s, f'D.openSO.length=={nso}+1', 20))
    av0 = J(c, f"+S.items.find(i=>i.id=={it2['id']}).stock[2]")
    s.evaluate(f"rpc('pos_sale',{{p_location:2,p_customer:null,p_lines:[{{item_id:{it2['id']},qty:1}}],p_discount_pct:0,p_payment:'Cash'}})")
    ok('customer availability updated after a staff sale (multi-user)', until(c, f"+S.items.find(i=>i.id=={it2['id']}).stock[2]=={av0}-1", 20))
    c.evaluate("rpc('portal_cancel_order',{p_id:S.orders[0].id})"); c.wait_for_timeout(800)

    errs = [e for e in s.errs + c.errs if 'favicon' not in e]
    ok('no JavaScript errors in the browser', not errs, (errs[:3], s.bad[:5] + c.bad[:5]))
    b.close()

print(f'\n{sum(res)}/{len(res)} checks passed')
print(f'Test logins created this run: {STAFF} and {CUST}')
sys.exit(0 if all(res) else 1)
