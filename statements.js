// Statements of account per client (invoices = debit, receipts = credit)
import { $, esc, money, ctx, iso, nice, accountLines, balanceOf } from './fb.js';

let bound = false;
const cur$ = () => ctx.settings?.currency || 'US$';
const sorted = () => ctx.clients.slice().sort((a, b) => a.name.localeCompare(b.name));

function build(c, from, to) {
  const lines = accountLines(c);
  let open = +c.opening || 0;
  lines.filter(l => l.date < from).forEach(l => { open += l.dr - l.cr; });
  let bal = open, dr = 0, cr = 0;
  const rows = lines.filter(l => l.date >= from && l.date <= to).map(l => { bal += l.dr - l.cr; dr += l.dr; cr += l.cr; return { ...l, bal }; });
  return { open, rows, dr, cr, close: bal, from };
}
const sd = s => s ? new Date(s + 'T00:00:00').toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: '2-digit' }) : '';
function table(st, forPrint) {
  const cls = forPrint ? 'st ledger' : 'ledger', m = v => v ? money(v, '') : '';
  return `${forPrint ? '' : '<div class="scroll">'}<table class="${cls}"><thead><tr><th>Date</th><th>Details</th><th class="num">Debit</th><th class="num">Credit</th><th class="num">Balance</th></tr></thead><tbody>
    <tr class="ob"><td class="dt">${sd(st.from)}</td><td>Opening balance</td><td></td><td></td><td class="num">${money(st.open, '')}</td></tr>
    ${st.rows.map(r => `<tr class="${r.rev ? 'rev' : ''}"><td class="dt">${sd(r.date)}</td><td><b>${esc(r.no)}</b><small>${esc(r.desc)}</small></td><td class="num">${m(r.dr)}</td><td class="num">${m(r.cr)}</td><td class="num">${money(r.bal, '')}</td></tr>`).join('')}
    <tr class="tt"><td></td><td>Totals / closing balance</td><td class="num">${money(st.dr, '')}</td><td class="num">${money(st.cr, '')}</td><td class="num">${money(st.close, '')}</td></tr>
  </tbody></table>${forPrint ? '' : '</div>'}<p class="note" style="margin-top:8px">Debit = invoiced to the client · Credit = payments received and cancellations.</p>`;
}
function render() {
  const sel = $('sClient').value || ctx.pendingStmt || '';
  ctx.pendingStmt = null;
  $('sClient').innerHTML = `<option value="">All clients — balances</option>` + sorted().map(c => `<option value="${esc(c.id)}" ${c.id === sel ? 'selected' : ''}>${esc(c.name)}</option>`).join('');
  if (!$('sFrom').value) $('sFrom').value = '2025-12-01';
  if (!$('sTo').value) $('sTo').value = iso(new Date());
  const c = ctx.clients.find(x => x.id === $('sClient').value);
  $('sPrint').disabled = !c;
  if (!c) {
    const rows = sorted().map(c => ({ c, b: balanceOf(c) })).filter(r => r.c.active !== false || Math.abs(r.b) > 0.005);
    const tot = rows.reduce((a, r) => a + r.b, 0);
    $('sOut').innerHTML = `<h2>Balances owing</h2><table class="stack"><thead><tr><th>Client</th><th>Phone</th><th class="num">Balance</th><th></th></tr></thead><tbody>
      ${rows.length ? rows.map(r => `<tr><td class="cl">${esc(r.c.name)}</td><td>${esc(r.c.phone || '')}</td><td class="num ${r.b > 0.005 ? 'neg' : ''}">${money(r.b, cur$())}</td><td class="num"><button class="lnk" data-pick="${esc(r.c.id)}">Statement</button></td></tr>`).join('') : '<tr><td colspan="4">No clients yet.</td></tr>'}
      <tr class="mh"><td>Total owed to you</td><td></td><td class="num">${money(tot, cur$())}</td><td></td></tr></tbody></table>`;
    return;
  }
  const st = build(c, $('sFrom').value, $('sTo').value);
  $('sOut').innerHTML = `<div class="row"><div><h2 style="margin:0">${esc(c.name)}</h2><p class="sub">${nice($('sFrom').value)} – ${nice($('sTo').value)}</p></div>
    <div class="stat ${st.close > 0.005 ? 'r' : ''}"><b>${money(st.close, cur$())}</b><span>${st.close >= 0 ? 'amount due' : 'in credit'}</span></div></div>
    ${table(st, false)}`;
}
function printIt() {
  const c = ctx.clients.find(x => x.id === $('sClient').value); if (!c) return;
  const s = ctx.settings, co = s.company, from = $('sFrom').value, to = $('sTo').value, st = build(c, from, to);
  $('print').innerHTML = `<div class="doc">
    <div class="hd"><img src="${esc(s.logo || 'logo-doc.png')}" alt=""><div class="co"><b>${esc(co.name)}</b>${co.tagline ? '<br>' + esc(co.tagline) : ''}<br>${esc(co.address).replace(/\n/g, '<br>')}
      ${co.phone ? '<br>Tel: ' + esc(co.phone) : ''}${co.email ? '<br>' + esc(co.email) : ''}${co.tin ? '<br>TIN: ' + esc(co.tin) : ''}${co.vat ? '<br>VAT No: ' + esc(co.vat) : ''}</div></div>
    <div class="tt"><h1>STATEMENT</h1><table class="meta"><tr><td>Date</td><td>${nice(iso(new Date()))}</td></tr><tr><td>Period</td><td>${nice(from)} – ${nice(to)}</td></tr></table></div>
    <div class="bill"><b>Statement for</b><br>${esc(c.name)}${c.trade ? ' t/a ' + esc(c.trade) : ''}${c.address ? '<br>' + esc(c.address).replace(/\n/g, '<br>') : ''}${c.phone ? '<br>' + esc(c.phone) : ''}${c.email ? ' · ' + esc(c.email) : ''}${c.tin ? '<br>TIN: ' + esc(c.tin) : ''}${c.vatNo ? ' · VAT: ' + esc(c.vatNo) : ''}</div>
    ${table(st, true)}
    <div class="due"><div>${st.close >= 0 ? 'Amount due' : 'In credit'}: ${money(Math.abs(st.close), s.currency)}</div></div>
    <div class="foot"><div></div><div>${s.bank ? `<h4>Banking details</h4>${esc(s.bank)}` : ''}</div></div>
    <div class="by">Done by Twig Tax ERP</div></div>`;
  const img = $('print').querySelector('img'), go = () => setTimeout(() => window.print(), 100);
  img.complete ? go() : (img.onload = img.onerror = go);
}
function bind() {
  if (bound) return; bound = true;
  ['sClient', 'sFrom', 'sTo'].forEach(id => $(id).addEventListener('change', render));
  $('sPrint').addEventListener('click', printIt);
  $('sOut').addEventListener('click', e => { const b = e.target.closest('[data-pick]'); if (b) { $('sClient').value = b.dataset.pick; render(); } });
  const re = () => { if (!$('v-statements').classList.contains('hide')) render(); };
  window.addEventListener('twig:clients', re); window.addEventListener('twig:docs', re); window.addEventListener('twig:settings', re);
}
export function start() { bind(); }
export function refresh() {
  if (ctx.pending?.stmt) { ctx.pendingStmt = ctx.pending.stmt; ctx.pending = null; $('sClient').value = ''; }
  render();
}
export function stop() {}
