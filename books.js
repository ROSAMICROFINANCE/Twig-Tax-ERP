// Twig's own books: Expenses register + Financials (Sales report, Income statement, Expense report, Balance sheet)
import { db, $, esc, money, can, isAdmin, ctx, toast, iso, nice, docTotal, balanceOf,
  collection, doc, setDoc, updateDoc, serverTimestamp } from './fb.js';
import { safeDelete } from './safety.js';

export const CATS = ['Rent', 'Salaries & wages', 'Fuel & transport', 'Telephone & internet', 'Stationery & printing', 'Utilities (ZESA, water)', 'Professional & subscription fees',
  'Bank charges', 'Marketing & advertising', 'Repairs & maintenance', 'Insurance', 'Training & CPD', 'Meals & entertainment', 'Licences & council fees', 'Other expenses'];
// special categories: kept out of the income statement, shown on the balance sheet instead
export const SPECIAL = { 'Equipment / asset purchase': 'asset', 'VAT paid to ZIMRA': 'vat', 'Owner drawings': 'drawings' };
const MN = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const START = '2025-12-01';
let bound = false, cur = null, q = '', delArm = false, tab = 'sales';
const RO = () => !can('books');
const c$ = () => ctx.settings?.currency || 'US$';
const m2 = n => money(n, '');

// ---------- figures ----------
const exNet = e => (+e.amount || 0) - (+e.vat || 0);
const invs = (from, to) => ctx.docs.filter(d => d.type === 'invoice' && !['draft', 'cancelled'].includes(d.status) && d.date >= from && d.date <= to);
const rcts = (from, to) => ctx.docs.filter(d => d.type === 'receipt' && d.status !== 'cancelled' && d.date >= from && d.date <= to);
const exps = (from, to) => (ctx.expenses || []).filter(e => e.date >= from && e.date <= to);
function invSplit(d) { const sub = (d.items || []).reduce((a, it) => a + (+it.qty || 0) * (+it.price || 0), 0); const vat = d.vatOn ? sub * (+d.vatRate || 0) / 100 : 0; return { net: sub, vat, gross: sub + vat }; }
function pnl(from, to) {
  const sales = invs(from, to).reduce((a, d) => a + invSplit(d).net, 0);
  const by = {};
  exps(from, to).filter(e => !SPECIAL[e.category]).forEach(e => { by[e.category || 'Other expenses'] = (by[e.category || 'Other expenses'] || 0) + exNet(e); });
  const totalEx = Object.values(by).reduce((a, b) => a + b, 0);
  return { sales, by, totalEx, profit: sales - totalEx };
}
function balanceSheet(at) {
  const items = ctx.bsitems || [];
  const sum = t => items.filter(i => i.kind === t).reduce((a, i) => a + (+i.amount || 0), 0);
  const cash0 = sum('cash'), mA = sum('asset'), mL = sum('liability');
  const clientsOpen = ctx.clients.reduce((a, c) => a + (+c.opening || 0), 0);
  const I = invs('0000', at), R = rcts('0000', at), E = exps('0000', at);
  const invGross = I.reduce((a, d) => a + invSplit(d).gross, 0), outVat = I.reduce((a, d) => a + invSplit(d).vat, 0);
  const rec = R.reduce((a, d) => a + docTotal(d), 0), paid = E.reduce((a, e) => a + (+e.amount || 0), 0);
  const inVat = E.reduce((a, e) => a + (+e.vat || 0), 0);
  const eqBought = E.filter(e => SPECIAL[e.category] === 'asset').reduce((a, e) => a + exNet(e), 0);
  const vatPaid = E.filter(e => SPECIAL[e.category] === 'vat').reduce((a, e) => a + (+e.amount || 0), 0);
  const draw = E.filter(e => SPECIAL[e.category] === 'drawings').reduce((a, e) => a + (+e.amount || 0), 0);
  const cash = cash0 + rec - paid, receivable = clientsOpen + invGross - rec, vatPay = outVat - inVat - vatPaid;
  const profit = pnl(START, at).profit, capital = cash0 + clientsOpen + mA - mL;
  const assets = { nc: [...items.filter(i => i.kind === 'asset' && i.group === 'nc').map(i => [i.name, +i.amount || 0]), ...(eqBought ? [['Equipment bought since 1 Dec 2025', eqBought]] : [])],
    cur: [['Trade receivables (clients owe)', receivable], ['Cash & bank', cash], ...items.filter(i => i.kind === 'asset' && i.group !== 'nc').map(i => [i.name, +i.amount || 0])] };
  const liabs = [...items.filter(i => i.kind === 'liability').map(i => [i.name, +i.amount || 0]), [vatPay >= 0 ? 'VAT owed to ZIMRA' : 'VAT refund due from ZIMRA (shown as minus)', vatPay]];
  const equity = [['Opening capital (1 Dec 2025)', capital], ['Profit since 1 Dec 2025', profit], ...(draw ? [['Less owner drawings', -draw]] : [])];
  const tA = [...assets.nc, ...assets.cur].reduce((a, r) => a + r[1], 0), tL = liabs.reduce((a, r) => a + r[1], 0), tE = equity.reduce((a, r) => a + r[1], 0);
  return { assets, liabs, equity, tA, tL, tE };
}
function salesData(from, to) {
  const months = {}, clients = {}, svc = {};
  for (const d of invs(from, to)) {
    const k = d.date.slice(0, 7), s = invSplit(d);
    months[k] = months[k] || { net: 0, vat: 0, gross: 0, rec: 0, n: 0 }; months[k].net += s.net; months[k].vat += s.vat; months[k].gross += s.gross; months[k].n++;
    const cn = d.client?.name || '—'; clients[cn] = (clients[cn] || 0) + s.net;
    (d.items || []).forEach(it => { const n = (it.desc || 'Other').trim() || 'Other'; svc[n] = (svc[n] || 0) + (+it.qty || 0) * (+it.price || 0); });
  }
  for (const r of rcts(from, to)) { const k = r.date.slice(0, 7); months[k] = months[k] || { net: 0, vat: 0, gross: 0, rec: 0, n: 0 }; months[k].rec += docTotal(r); }
  return { months: Object.entries(months).sort(), clients: Object.entries(clients).sort((a, b) => b[1] - a[1]), svc: Object.entries(svc).sort((a, b) => b[1] - a[1]) };
}

// ---------- expenses register ----------
function renderExList() {
  $('exBtns').innerHTML = RO() ? '' : '<button class="btn" data-ex="new">+ Add expense</button>';
  const from = $('exFrom').value, to = $('exTo').value, qq = q.toLowerCase();
  const rows = exps(from, to).filter(e => !qq || [e.supplier, e.category, e.desc, e.ref].join(' ').toLowerCase().includes(qq)).sort((a, b) => b.date.localeCompare(a.date));
  const tot = rows.reduce((a, e) => a + (+e.amount || 0), 0);
  $('exSum').textContent = `${rows.length} expense${rows.length === 1 ? '' : 's'} · ${money(tot, c$())} paid in this period`;
  document.querySelector('#extbl tbody').innerHTML = rows.length ? rows.map(e => `<tr class="click" data-exopen="${esc(e.id)}"><td>${nice(e.date)}</td><td><b>${esc(e.supplier)}</b><br><span class="note">${esc(e.desc || '')}</span></td>
    <td>${esc(e.category)}${SPECIAL[e.category] ? ' <span class="tag">not in P&amp;L</span>' : ''}</td><td>${esc(e.method || '')}</td><td class="num">${m2(e.amount)}</td><td class="num">${+e.vat ? m2(e.vat) : ''}</td></tr>`).join('')
    : '<tr><td colspan="6">No expenses in this period.</td></tr>';
}
function renderExEdit() {
  const e = cur, ro = RO() ? 'disabled' : '';
  const cats = [...CATS, ...Object.keys(SPECIAL), ...new Set((ctx.expenses || []).map(x => x.category).filter(c => c && !CATS.includes(c) && !SPECIAL[c]))];
  const sups = [...new Set((ctx.expenses || []).map(x => x.supplier).filter(Boolean))].sort();
  $('exEdit').innerHTML = `<div class="row"><div><h1>${e._new ? 'New expense' : esc(e.supplier)}</h1><p class="sub">Money Twig Tax Consultancy paid out</p></div><button class="btn o" data-ex="close">← Back</button></div>
  <div class="panel"><div class="cgrid">
    <div><label for="e_date">Date paid</label><input id="e_date" type="date" value="${esc(e.date)}" ${ro}></div>
    <div class="s2"><label for="e_supplier">Paid to (supplier)</label><input id="e_supplier" list="supList" value="${esc(e.supplier)}" ${ro}><datalist id="supList">${sups.map(s => `<option value="${esc(s)}">`).join('')}</datalist></div>
    <div><label for="e_ref">Receipt / invoice no.</label><input id="e_ref" value="${esc(e.ref)}" ${ro}></div>
    <div class="s2"><label for="e_category">Category</label><input id="e_category" list="catList" value="${esc(e.category)}" ${ro}><datalist id="catList">${cats.map(s => `<option value="${esc(s)}">`).join('')}</datalist></div>
    <div><label for="e_method">Paid by</label><input id="e_method" list="mList2" value="${esc(e.method)}" ${ro}><datalist id="mList2"><option value="Cash"><option value="Bank transfer"><option value="EcoCash"><option value="Swipe"></datalist></div>
    <div></div>
    <div><label for="e_amount">Total paid (${c$()})</label><input id="e_amount" type="number" step="0.01" min="0" value="${esc(e.amount)}" ${ro}></div>
    <div><label for="e_vat">VAT included (if on a tax invoice)</label><input id="e_vat" type="number" step="0.01" min="0" value="${esc(e.vat)}" ${ro}></div>
    <div class="s2 note" style="align-self:end">Tip: VAT inside a total at 15.5% = total × 15.5 ÷ 115.5. <button type="button" class="lnk" data-ex="calcvat" ${ro}>Work it out</button></div>
    <div class="s4"><label for="e_desc">What for</label><input id="e_desc" value="${esc(e.desc)}" ${ro}></div>
  </div>
  <p class="note">“Equipment / asset purchase”, “VAT paid to ZIMRA” and “Owner drawings” go to the balance sheet, not the income statement.</p>
  <div class="bar">${RO() ? '' : '<button class="btn" data-ex="save">Save expense</button>'}${!e._new && !RO() ? '<button class="btn o" data-ex="dup">Duplicate</button>' : ''}${!e._new && isAdmin() ? '<button class="btn r" data-ex="del">Delete</button>' : ''}<span class="note" id="exMsg"></span></div></div>`;
}
function openEx(e) { cur = e; delArm = false; $('exList').classList.add('hide'); $('exEdit').classList.remove('hide'); renderExEdit(); scrollTo(0, 0); }
function closeEx() { cur = null; $('exEdit').classList.add('hide'); $('exList').classList.remove('hide'); renderExList(); }

// ---------- financials ----------
const head = (title, sub) => { const s = ctx.settings, co = s.company; return `<div class="hd"><img src="${esc(s.logo || 'logo-doc.png')}" alt=""><div class="co"><b>${esc(co.name)}</b>${co.tagline ? '<br>' + esc(co.tagline) : ''}<br>${esc(co.address).replace(/\n/g, '<br>')}${co.tin ? '<br>TIN: ' + esc(co.tin) : ''}</div></div>
  <div class="tt"><h1>${title}</h1><table class="meta"><tr><td>${sub}</td></tr></table></div>`; };
const tr = (l, v, b) => `<tr><td>${b ? '<b>' + esc(l) + '</b>' : esc(l)}</td><td class="num">${b ? '<b>' + m2(v) + '</b>' : m2(v)}</td></tr>`;
function report(pr) {
  const from = $('fFrom').value, to = $('fTo').value, at = $('fAt').value, cls = pr ? 'st' : 'rep';
  if (tab === 'sales') {
    const D = salesData(from, to), T = D.months.reduce((a, [, v]) => ({ net: a.net + v.net, vat: a.vat + v.vat, gross: a.gross + v.gross, rec: a.rec + v.rec, n: a.n + v.n }), { net: 0, vat: 0, gross: 0, rec: 0, n: 0 });
    const max = Math.max(1, ...D.months.map(([, v]) => v.net));
    return { title: 'SALES REPORT', sub: `${nice(from)} – ${nice(to)}`, html: `
      ${pr ? '' : `<div class="bars">${D.months.map(([k, v]) => `<div class="bm"><span class="bl">${MN[+k.slice(5) - 1]} ${k.slice(2, 4)}</span><span class="bt"><i style="width:${(v.net / max * 100).toFixed(1)}%"></i></span><span class="bv">${m2(v.net)}</span></div>`).join('') || '<p class="note">No sales in this period.</p>'}</div>`}
      <h3>Sales per month</h3><table class="${cls}"><thead><tr><th>Month</th><th class="num">Invoices</th><th class="num">Sales excl. VAT</th><th class="num">VAT</th><th class="num">Total invoiced</th><th class="num">Money received</th></tr></thead><tbody>
      ${D.months.map(([k, v]) => `<tr><td>${MN[+k.slice(5) - 1]} ${k.slice(0, 4)}</td><td class="num">${v.n}</td><td class="num">${m2(v.net)}</td><td class="num">${m2(v.vat)}</td><td class="num">${m2(v.gross)}</td><td class="num">${m2(v.rec)}</td></tr>`).join('')}
      <tr class="tot"><td>Total</td><td class="num">${T.n}</td><td class="num">${m2(T.net)}</td><td class="num">${m2(T.vat)}</td><td class="num">${m2(T.gross)}</td><td class="num">${m2(T.rec)}</td></tr></tbody></table>
      <div class="grid2" style="margin-top:16px"><div><h3>Sales per client (excl. VAT)</h3><table class="${cls}"><tbody>${D.clients.map(([n, v]) => tr(n, v)).join('') || '<tr><td>None</td></tr>'}</tbody></table></div>
      <div><h3>Sales per service (excl. VAT)</h3><table class="${cls}"><tbody>${D.svc.map(([n, v]) => tr(n, v)).join('') || '<tr><td>None</td></tr>'}</tbody></table></div></div>` };
  }
  if (tab === 'pnl') {
    const P = pnl(from, to);
    return { title: 'INCOME STATEMENT', sub: `${nice(from)} – ${nice(to)}`, html: `<table class="${cls}"><tbody>
      <tr class="sec"><td colspan="2">Income</td></tr>${tr('Fees invoiced (excl. VAT)', P.sales)}${tr('Total income', P.sales, 1)}
      <tr class="sec"><td colspan="2">Less: expenses</td></tr>${Object.entries(P.by).sort((a, b) => b[1] - a[1]).map(([k, v]) => tr(k, v)).join('') || '<tr><td>No expenses</td><td></td></tr>'}${tr('Total expenses', P.totalEx, 1)}
      <tr class="tot"><td>${P.profit >= 0 ? 'Net profit' : 'Net loss'}</td><td class="num">${m2(P.profit)}</td></tr></tbody></table>
      <p class="note">Income is counted when invoiced (draft and cancelled invoices left out). Expenses exclude VAT you can claim back, equipment purchases, VAT paid to ZIMRA and owner drawings. Before income tax.</p>` };
  }
  if (tab === 'exp') {
    const E = exps(from, to).filter(e => !SPECIAL[e.category]), by = {}, sup = {};
    E.forEach(e => { by[e.category] = (by[e.category] || 0) + exNet(e); sup[e.supplier || '—'] = (sup[e.supplier || '—'] || 0) + exNet(e); });
    const tot = Object.values(by).reduce((a, b) => a + b, 0);
    return { title: 'EXPENSE REPORT', sub: `${nice(from)} – ${nice(to)}`, html: `<div class="grid2"><div><h3>By category (excl. VAT)</h3><table class="${cls}"><tbody>
      ${Object.entries(by).sort((a, b) => b[1] - a[1]).map(([k, v]) => `<tr><td>${esc(k)}</td><td class="num">${m2(v)}</td><td class="num note">${tot ? (v / tot * 100).toFixed(0) + '%' : ''}</td></tr>`).join('') || '<tr><td>None</td></tr>'}
      <tr class="tot"><td>Total</td><td class="num">${m2(tot)}</td><td></td></tr></tbody></table></div>
      <div><h3>By supplier (excl. VAT)</h3><table class="${cls}"><tbody>${Object.entries(sup).sort((a, b) => b[1] - a[1]).map(([k, v]) => tr(k, v)).join('') || '<tr><td>None</td></tr>'}</tbody></table></div></div>
      <h3>All expenses</h3><table class="${cls}"><thead><tr><th>Date</th><th>Supplier</th><th>Category</th><th class="num">Excl. VAT</th><th class="num">VAT</th></tr></thead><tbody>
      ${E.sort((a, b) => a.date.localeCompare(b.date)).map(e => `<tr><td>${nice(e.date)}</td><td>${esc(e.supplier)}</td><td>${esc(e.category)}</td><td class="num">${m2(exNet(e))}</td><td class="num">${+e.vat ? m2(e.vat) : ''}</td></tr>`).join('')}</tbody></table>` };
  }
  const B = balanceSheet(at), rows = L => L.map(([n, v]) => tr(n, v)).join('');
  return { title: 'BALANCE SHEET', sub: `As at ${nice(at)}`, html: `<table class="${cls}"><tbody>
    <tr class="sec"><td colspan="2">Assets</td></tr>${B.assets.nc.length ? '<tr><td colspan="2" class="note">Non-current assets</td></tr>' + rows(B.assets.nc) : ''}<tr><td colspan="2" class="note">Current assets</td></tr>${rows(B.assets.cur)}${tr('Total assets', B.tA, 1)}
    <tr class="sec"><td colspan="2">Liabilities</td></tr>${rows(B.liabs)}${tr('Total liabilities', B.tL, 1)}
    <tr class="tot"><td>Net assets</td><td class="num">${m2(B.tA - B.tL)}</td></tr>
    <tr class="sec"><td colspan="2">Equity</td></tr>${rows(B.equity)}<tr class="tot"><td>Total equity</td><td class="num">${m2(B.tE)}</td></tr></tbody></table>
    ${Math.abs(B.tA - B.tL - B.tE) > 0.01 ? `<p class="err">Out of balance by ${m2(B.tA - B.tL - B.tE)}</p>` : ''}` };
}
function renderOpening() {
  const items = ctx.bsitems || [], ro = RO() ? 'disabled' : '';
  const K = { cash: 'Cash & bank (total)', asset: 'Asset', liability: 'Liability (loan, money owed)' };
  $('bsItems').innerHTML = `<table class="stack"><thead><tr><th>Type</th><th>Name</th><th class="num">Amount at 1 Dec 2025</th><th></th></tr></thead><tbody>
    ${items.map(i => `<tr><td>${K[i.kind] || i.kind}${i.kind === 'asset' ? (i.group === 'nc' ? ' · equipment / long-term' : ' · current') : ''}</td><td>${esc(i.name)}</td><td class="num">${m2(i.amount)}</td><td class="num">${!isAdmin() ? '' : `<button class="x" data-bsdel="${esc(i.id)}" aria-label="Remove">×</button>`}</td></tr>`).join('') || '<tr><td colspan="4" class="note">Nothing yet. Start with your cash &amp; bank balance on 1 December 2025.</td></tr>'}</tbody></table>
    ${RO() ? '' : `<div class="cgrid" style="margin-top:10px"><div><label for="b_kind">Type</label><select id="b_kind"><option value="cash">Cash &amp; bank</option><option value="asset|nc">Equipment / long-term asset</option><option value="asset|cur">Other current asset</option><option value="liability">Liability (loan, owed)</option></select></div>
    <div class="s2"><label for="b_name">Name</label><input id="b_name" placeholder="e.g. CBZ account + cash, Laptop, Loan from bank"></div><div><label for="b_amt">Amount</label><input id="b_amt" type="number" step="0.01"></div>
    <div class="s4"><button class="btn o" data-bs="add">Add to opening position</button></div></div>`}`;
}
function renderFin() {
  if (!$('fFrom').value) $('fFrom').value = START;
  if (!$('fTo').value) $('fTo').value = iso(new Date());
  if (!$('fAt').value) $('fAt').value = iso(new Date());
  document.querySelectorAll('#finTabs [data-tab]').forEach(b => b.setAttribute('aria-pressed', b.dataset.tab === tab));
  $('fPeriod').classList.toggle('hide', tab === 'bs'); $('fAtWrap').classList.toggle('hide', tab !== 'bs'); $('bsOpen').classList.toggle('hide', tab !== 'bs');
  const r = report(false);
  $('finOut').innerHTML = `<h2>${r.title.charAt(0) + r.title.slice(1).toLowerCase()}</h2><p class="sub" style="margin-bottom:12px">${r.sub}</p>${r.html}`;
  if (tab === 'bs') renderOpening();
}
function printFin() {
  const r = report(true);
  $('print').innerHTML = `<div class="doc">${head(r.title, r.sub)}<div class="rp">${r.html}</div><div class="by">Done by Twig Tax ERP</div></div>`;
  const img = $('print').querySelector('img'), go = () => setTimeout(() => window.print(), 100);
  img.complete ? go() : (img.onload = img.onerror = go);
}

// ---------- events ----------
function bind() {
  if (bound) return; bound = true;
  if (!$('exFrom').value) $('exFrom').value = START;
  if (!$('exTo').value) $('exTo').value = iso(new Date());
  ['exFrom', 'exTo'].forEach(id => $(id).addEventListener('change', renderExList));
  $('exSearch').addEventListener('input', e => { q = e.target.value; renderExList(); });
  $('v-expenses').addEventListener('click', async ev => {
    const b = ev.target.closest('[data-ex],[data-exopen]'); if (!b) return;
    if (b.dataset.exopen) { const e = ctx.expenses.find(x => x.id === b.dataset.exopen); if (e) openEx(structuredClone(e)); return; }
    const a = b.dataset.ex, v = id => $('e_' + id).value;
    if (a === 'new') return openEx({ date: iso(new Date()), supplier: '', ref: '', category: '', method: '', amount: '', vat: '', desc: '', _new: true });
    if (a === 'close') return closeEx();
    if (a === 'calcvat') { const t = +v('amount') || 0; $('e_vat').value = (t * (+ctx.settings.vatRate || 15.5) / (100 + (+ctx.settings.vatRate || 15.5))).toFixed(2); return; }
    if (a === 'dup') { const n = { ...cur, _new: true, date: iso(new Date()), ref: '' }; delete n.id; return openEx(n); }
    if (a === 'save') {
      const d = { date: v('date'), supplier: v('supplier').trim(), ref: v('ref'), category: v('category').trim() || 'Other expenses', method: v('method'), amount: +v('amount') || 0, vat: +v('vat') || 0, desc: v('desc'), updatedAt: serverTimestamp(), updatedBy: ctx.user.email };
      if (!d.supplier || !d.amount || !d.date) { $('exMsg').textContent = 'Enter date, supplier and amount.'; return; }
      if (SPECIAL[d.category] && SPECIAL[d.category] !== 'asset') d.vat = 0;
      if (d.vat > d.amount) { $('exMsg').textContent = 'VAT can’t be more than the total.'; return; }
      try {
        if (cur._new) { const ref = doc(collection(db, 'expenses')); await setDoc(ref, { ...d, createdAt: serverTimestamp(), createdBy: ctx.user.email }); }
        else await updateDoc(doc(db, 'expenses', cur.id), d);
        toast('Expense saved'); closeEx();
      } catch (err) { $('exMsg').textContent = 'Not saved: ' + err.code; }
      return;
    }
    if (a === 'del') {
      if (!delArm) { delArm = true; b.textContent = 'Tap again to delete'; setTimeout(() => { delArm = false; if (b.isConnected) b.textContent = 'Delete'; }, 4000); return; }
      try { await safeDelete('expenses', cur.id, cur.supplier + ' · ' + cur.amount); toast('Moved to recycle bin'); closeEx(); } catch (err) { toast('Delete failed: ' + err.code); }
    }
  });
  $('v-financials').addEventListener('click', async ev => {
    const b = ev.target.closest('[data-tab],[data-bs],[data-bsdel],#finPrint'); if (!b) return;
    if (b.id === 'finPrint') return printFin();
    if (b.dataset.tab) { tab = b.dataset.tab; return renderFin(); }
    if (RO()) return;
    if (b.dataset.bsdel) { if (!isAdmin()) return; const it = (ctx.bsitems || []).find(x => x.id === b.dataset.bsdel); try { await safeDelete('bsitems', b.dataset.bsdel, it?.name); } catch (err) { toast(err.code); } return; }
    if (b.dataset.bs === 'add') {
      const [kind, group] = $('b_kind').value.split('|'), name = $('b_name').value.trim() || (kind === 'cash' ? 'Cash & bank' : ''), amount = +$('b_amt').value || 0;
      if (!name || !amount) { toast('Enter a name and amount'); return; }
      try { await setDoc(doc(collection(db, 'bsitems')), { kind, group: group || '', name, amount, by: ctx.user.email, at: serverTimestamp() }); toast('Added'); } catch (err) { toast(err.code); }
    }
  });
  ['fFrom', 'fTo', 'fAt'].forEach(id => $(id).addEventListener('change', renderFin));
  const re = () => { if (!$('v-expenses').classList.contains('hide') && !cur) renderExList(); if (!$('v-financials').classList.contains('hide')) renderFin(); };
  ['docs', 'expenses', 'bsitems', 'clients', 'settings'].forEach(n => window.addEventListener('twig:' + n, re));
}
export function startExpenses() { bind(); renderExList(); }
export function startFin() { bind(); renderFin(); }
export function refreshExpenses() { if (!cur) renderExList(); }
export function refreshFin() { renderFin(); }
export function stop() { cur = null; if ($('exEdit')) { $('exEdit').classList.add('hide'); $('exList').classList.remove('hide'); } }
