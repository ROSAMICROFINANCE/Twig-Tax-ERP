// Clients register — collection "clients"
import { db, $, esc, money, can, isAdmin, ctx, toast, iso, nice, balanceOf,
  collection, doc, setDoc, updateDoc, serverTimestamp, writeBatch } from './fb.js';
import { safeDelete } from './safety.js';
import { SERV, FREQ, allServices, obligations, nextFor, tagFor, isDone, S } from './tax.js';

let bound = false, cur = null, q = '', showOff = false, delArm = false;
const RO = () => !can('taxEdit');
const MN = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const cur$ = () => ctx.settings?.currency || 'US$';
const canMoney = () => can('docsView') || can('docsEdit');
const blank = () => ({ name: '', trade: '', tin: '', vatNo: '', bp: '', vatCat: '', contact: '', phone: '', email: '', address: '', start: iso(new Date()), fee: '', opening: '', services: {}, notes: '', active: true, _new: true });

function renderList() {
  $('cliBtns').innerHTML = RO() ? '' : '<button class="btn" data-act="new">+ Add client</button>';
  const qq = q.toLowerCase();
  const rows = ctx.clients.filter(c => (showOff || c.active !== false) && (!qq || [c.name, c.trade, c.tin, c.vatNo, c.contact].join(' ').toLowerCase().includes(qq)))
    .sort((a, b) => a.name.localeCompare(b.name));
  const act = ctx.clients.filter(c => c.active !== false).length;
  $('cliSum').textContent = `${act} active client${act === 1 ? '' : 's'}`;
  document.querySelector('#ctbl tbody').innerHTML = rows.length ? rows.map(c => {
    const nx = c.active !== false ? nextFor(c) : null, bal = canMoney() ? balanceOf(c) : null;
    return `<tr class="click" data-open="${esc(c.id)}"><td><b>${esc(c.name)}</b>${c.active === false ? ' <span class="tag">inactive</span>' : ''}<br><span class="note">${esc(c.contact || c.phone || '')}</span></td>
      <td>${esc(c.vatCat || '—')}</td><td><div class="svc">${allServices().filter(([k]) => c.services?.[k]).map(([, l]) => `<span>${l}</span>`).join('') || '<span class="note">none</span>'}</div></td>
      <td>${nx ? `${nx.date.getDate()} ${MN[nx.date.getMonth()]} · ${esc(nx.t)} ${tagFor(nx)}` : '—'}</td>
      <td class="num ${bal > 0.005 ? 'neg' : ''}">${bal == null ? '' : money(bal, cur$())}</td><td class="num"><button class="lnk" data-open="${esc(c.id)}">Open</button></td></tr>`;
  }).join('') : `<tr><td colspan="6">${ctx.clients.length ? 'No match.' : 'No clients yet. Click “+ Add client”.'}</td></tr>`;
}

const overdue = c => { const t = new Date(); t.setHours(0, 0, 0, 0); return [2025, ...Array.from({ length: t.getFullYear() - 2025 }, (_, i) => 2026 + i)].flatMap(y => obligations(c, y)).filter(it => it.date < t && !isDone(it)); };
function renderEdit() {
  const c = cur, ro = RO() ? 'disabled' : '';
  const inp = (id, l, v, t = 'text', cls = '') => `<div class="${cls}"><label for="c_${id}">${l}</label><input id="c_${id}" type="${t}" value="${esc(v ?? '')}" ${ro}></div>`;
  let tasks = '', bal = '';
  if (!c._new) {
    const y = new Date().getFullYear(), all = [y - 1, y, y + 1].flatMap(yy => obligations(c, yy));
    const open = all.filter(it => !isDone(it)).slice(0, 8);
    tasks = `<div class="panel" style="margin-top:16px"><h2>Next tasks for ${esc(c.name)}</h2><ul class="list">${open.length ? open.map(it => `<li><div class="d">${it.date.getDate()} ${MN[it.date.getMonth()]}<small>${it.date.getFullYear()}</small></div><div class="lbl"><b>${esc(it.t)}</b><span>${esc(it.p)}</span></div>${tagFor(it)}</li>`).join('') : '<li><div></div><div class="lbl">No open tasks. Tick services below to create reminders.</div></li>'}</ul>
      ${!RO() && overdue(c).length ? `<div class="bar"><button class="btn o" data-act="catchup">Mark all ${overdue(c).length} past tasks as done</button><span class="note">Use this once if work before today is already finished.</span></div>` : ''}
      <p class="note">Tick tasks off in the Client calendar.</p></div>`;
    if (canMoney()) bal = `<div class="stat ${balanceOf(c) > 0.005 ? 'r' : ''}"><b>${money(balanceOf(c), cur$())}</b><span>balance owing</span></div>`;
  }
  $('cliEdit').innerHTML = `
  <div class="row"><div><h1>${c._new ? 'New client' : esc(c.name)}</h1><p class="sub">${c._new ? 'Fill in the details and tick the services you do for them.' : 'Client since ' + nice(c.start)}</p></div>
    <div class="chips">${bal}<button class="btn o" data-act="close">← Back</button></div></div>
  <div class="panel">
    <h2>Details</h2>
    <div class="cgrid">
      ${inp('name', 'Client / company name *', c.name, 'text', 's2')}${inp('trade', 'Trading as', c.trade, 'text', 's2')}
      ${inp('tin', 'TIN', c.tin)}${inp('vatNo', 'VAT number', c.vatNo)}${inp('bp', 'BP number', c.bp)}
      ${inp('contact', 'Contact person', c.contact)}${inp('phone', 'Phone', c.phone)}${inp('email', 'Email', c.email, 'email', 's2')}
      <div class="s4"><label for="c_address">Address</label><textarea id="c_address" rows="2" ${ro}>${esc(c.address)}</textarea></div>
    </div>
    <h2 style="margin-top:20px">Services &amp; reminders</h2>
    <div class="svcs">${SERV.map(([k]) => {
      const lbl = { vat: 'VAT returns & payments', paye: 'PAYE (P2) returns & payments', nssa: 'NSSA', qpd: 'QPDs (provisional tax)', itf: 'Annual income tax return (ITF12C)', books: 'Monthly bookkeeping' }[k];
      const on = !!c.services?.[k];
      let extra = '';
      if (k === 'vat') extra = `<div class="svx ${on ? '' : 'hide'}" data-x="vat"><label for="c_vatCat">VAT category — sets when VAT reminders come</label>
        <select id="c_vatCat" ${ro}>${[['', '— choose category —'], ['A', 'Category A · Dec/Jan, Feb/Mar… due Feb, Apr, Jun, Aug, Oct, Dec'], ['B', 'Category B · Jan/Feb, Mar/Apr… due Mar, May, Jul, Sep, Nov, Jan'], ['C', 'Category C · monthly, due every month']].map(([v, l]) => `<option value="${v}" ${c.vatCat === v ? 'selected' : ''}>${l}</option>`).join('')}</select></div>`;
      if (k === 'qpd') extra = `<div class="svx ${on ? '' : 'hide'}" data-x="qpd"><div class="cgrid">
        <div class="s2"><label for="c_qInc">Estimated taxable income for the year (${cur$()})</label><input id="c_qInc" type="number" min="0" step="100" value="${esc(c.qpd?.inc ?? '')}" ${ro}></div>
        <div><label for="c_qRate">Tax rate incl. AIDS levy (%)</label><input id="c_qRate" type="number" step="0.01" value="${esc(c.qpd?.r ?? 25.75)}" ${ro}></div>
        <div><label>QPD amounts</label><div class="note" id="c_qOut"></div></div></div></div>`;
      return `<div class="svrow"><label class="ck"><input type="checkbox" data-sv="${k}" ${on ? 'checked' : ''} ${ro}> ${lbl}</label>${extra}</div>`;
    }).join('')}
    ${(S.custom || []).filter(x => x.name).map(x => `<div class="svrow"><label class="ck"><input type="checkbox" data-sv="${esc(x.id)}" ${c.services?.[x.id] ? 'checked' : ''} ${ro}> ${esc(x.name)} <span class="note">· ${FREQ[x.freq] || ''}${x.freq === 'yearly' ? ', due ' + x.day + ' ' + MN[(+x.month || 1) - 1] : ', day ' + x.day}</span></label></div>`).join('')}
    </div>
    <p class="note">Need another service? Add it under Calendar → <b>Services I offer</b>, then tick it here.</p>
    <p class="note">Reminders start from the day you register the client and only go forward — past returns are never shown.</p>
    <div class="cgrid" style="margin-top:12px">
      ${inp('start', 'Client since (registered)', c.start, 'date')}${inp('fee', 'Monthly fee (' + cur$() + ')', c.fee, 'number')}
      ${inp('opening', 'Opening balance owed at start (' + cur$() + ')', c.opening, 'number', 's2')}
      <div class="s4"><label for="c_notes">Notes</label><textarea id="c_notes" ${ro}>${esc(c.notes)}</textarea></div>
      <div class="s4"><label class="ck"><input type="checkbox" id="c_active" ${c.active !== false ? 'checked' : ''} ${ro}> Active client (show in calendar)</label></div>
    </div>
    <div class="bar">
      ${RO() ? '' : '<button class="btn" data-act="save">Save client</button>'}
      ${!c._new && canMoney() ? '<button class="btn n" data-act="stmt">Statement</button>' : ''}
      ${!c._new && can('docsEdit') ? '<button class="btn o" data-act="inv">New invoice</button><button class="btn o" data-act="qt">New quotation</button>' : ''}
      ${!c._new && isAdmin() ? '<button class="btn r" data-act="del">Delete</button>' : ''}
      <span class="note" id="cMsg"></span>
    </div>
  </div>${tasks}`;
}
function qOut() {
  const o = $('c_qOut'); if (!o) return;
  const tax = (+$('c_qInc').value || 0) * (+$('c_qRate').value || 0) / 100;
  o.innerHTML = tax ? S.q.map(([m, d, p], i) => `QPD ${i + 1} (${d} ${MN[m - 1]}): <b>${money(tax * p / 100, cur$())}</b>`).join('<br>') : 'Enter the estimate to see amounts.';
}
function read() {
  const v = id => $('c_' + id).value;
  const sv = {}; document.querySelectorAll('#cliEdit [data-sv]').forEach(x => { sv[x.dataset.sv] = x.checked; });
  return { name: v('name').trim(), trade: v('trade'), tin: v('tin'), vatNo: v('vatNo'), bp: v('bp'), vatCat: sv.vat ? v('vatCat') : '', qpd: { inc: +v('qInc') || 0, r: v('qRate') === '' ? 25.75 : +v('qRate') }, contact: v('contact'), phone: v('phone'), email: v('email'), address: v('address'),
    start: v('start') || iso(new Date()), fee: v('fee') === '' ? '' : +v('fee'), opening: v('opening') === '' ? '' : +v('opening'), services: sv, notes: v('notes'), active: $('c_active').checked };
}
function open(c) { cur = c; delArm = false; $('cliList').classList.add('hide'); $('cliEdit').classList.remove('hide'); renderEdit(); qOut(); scrollTo(0, 0); }
function close() { cur = null; $('cliEdit').classList.add('hide'); $('cliList').classList.remove('hide'); renderList(); }

function bind() {
  if (bound) return; bound = true;
  $('cSearch').addEventListener('input', e => { q = e.target.value; renderList(); });
  $('cShowOff').addEventListener('change', e => { showOff = e.target.checked; renderList(); });
  $('v-clients').addEventListener('click', async e => {
    const b = e.target.closest('[data-open],[data-act]'); if (!b) return;
    if (b.dataset.open) { const c = ctx.clients.find(x => x.id === b.dataset.open); if (c) open(structuredClone(c)); return; }
    const a = b.dataset.act;
    if (a === 'new') return open(blank());
    if (a === 'close') return close();
    if (a === 'save') {
      const d = read(); if (!d.name) { $('cMsg').textContent = 'Enter the client name.'; return; }
      if (d.services.vat && !d.vatCat) { $('cMsg').textContent = 'Choose a VAT category, or untick VAT.'; return; }
      d.updatedAt = serverTimestamp(); d.updatedBy = ctx.user.email;
      try {
        if (cur._new) { const ref = doc(collection(db, 'clients')); await setDoc(ref, { ...d, createdAt: serverTimestamp(), createdBy: ctx.user.email }); cur = { ...d, id: ref.id }; }
        else { await updateDoc(doc(db, 'clients', cur.id), d); cur = { ...cur, ...d }; }
        toast('Saved ' + d.name); renderEdit(); qOut();
      } catch (err) { $('cMsg').textContent = 'Not saved: ' + err.code; }
      return;
    }
    if (a === 'catchup') {
      const L = overdue(cur); b.disabled = true; b.textContent = 'Saving…';
      try {
        for (let i = 0; i < L.length; i += 400) { const wb = writeBatch(db); L.slice(i, i + 400).forEach(it => wb.set(doc(db, 'done', it.id), { done: true, client: cur.id, by: ctx.user.email, at: serverTimestamp(), bulk: true })); await wb.commit(); }
        toast(`${L.length} past tasks marked done`);
      } catch (err) { toast('Not saved: ' + err.code); b.disabled = false; }
      return;
    }
    if (a === 'stmt') { ctx.pending = { stmt: cur.id }; location.hash = '#statements'; return; }
    if (a === 'inv' || a === 'qt') { ctx.pending = { newDoc: a === 'inv' ? 'invoice' : 'quote', client: cur.id }; location.hash = a === 'inv' ? '#invoices' : '#quotes'; return; }
    if (a === 'del') {
      if (!delArm) { delArm = true; b.textContent = 'Tap again to delete'; setTimeout(() => { delArm = false; if (b.isConnected) b.textContent = 'Delete'; }, 4000); return; }
      try { await safeDelete('clients', cur.id, cur.name); toast('Client moved to recycle bin'); close(); } catch (err) { toast('Delete failed: ' + err.code); }
    }
  });
  $('v-clients').addEventListener('change', e => {
    const t = e.target;
    if (t.dataset.sv === 'vat' || t.dataset.sv === 'qpd') { const x = document.querySelector(`#cliEdit [data-x="${t.dataset.sv}"]`); if (x) x.classList.toggle('hide', !t.checked); }
  });
  $('v-clients').addEventListener('input', e => { if (e.target.id === 'c_qInc' || e.target.id === 'c_qRate') qOut(); });
  const re = () => { if (!$('v-clients').classList.contains('hide')) cur ? null : renderList(); };
  window.addEventListener('twig:clients', re); window.addEventListener('twig:docs', re); window.addEventListener('twig:done', () => { if (cur && !cur._new && !$('v-clients').classList.contains('hide')) { renderEdit(); qOut(); } else re(); }); window.addEventListener('twig:services', re);
}
export function start() { bind(); renderList(); }
export function refresh() { if (!cur) renderList(); }
export function stop() { cur = null; if ($('cliEdit')) { $('cliEdit').classList.add('hide'); $('cliList').classList.remove('hide'); } }
