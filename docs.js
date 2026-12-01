// Invoices, Quotations and Receipts — three separate pages over collection "docs"; numbering in org/counters.
// Saved invoices and receipts are locked: they can only be printed, paid (invoices) or cancelled — never edited or deleted.
import { db, $, esc, money, can, ctx, toast, iso, nice, docTotal,
  collection, doc, runTransaction, updateDoc, serverTimestamp, isAdmin } from './fb.js';
import { safeDelete } from './safety.js';

export const TYPES = { invoice: 'Invoice', quote: 'Quotation', receipt: 'Receipt' };
const PLURAL = { invoice: 'Invoices', quote: 'Quotations', receipt: 'Receipts' };
const QSTATUS = ['draft', 'sent', 'accepted', 'declined'];
const LABEL = { sent: 'Issued', 'part-paid': 'Part paid', paid: 'Paid', cancelled: 'Cancelled', draft: 'Draft', accepted: 'Accepted', declined: 'Declined', converted: 'Converted', issued: 'Issued' };
let type = 'invoice', started = false, bound = false, sf = 'all', q = '', cur = null, arm = '', editing = false;
const addDays = (s, n) => { const d = new Date(s + 'T00:00:00'); d.setDate(d.getDate() + (+n || 0)); return iso(d); };
const cur$ = () => ctx.settings?.currency || 'US$';
const RO = () => !can('docsEdit');
const locked = d => !d._new && (d.type !== 'quote' || d.status === 'converted');
const lbl = s => LABEL[s] || s;

function totals(d) {
  const sub = (d.items || []).reduce((a, it) => a + (+it.qty || 0) * (+it.price || 0), 0);
  const vat = d.vatOn ? sub * (+d.vatRate || 0) / 100 : 0;
  return { sub, vat, total: sub + vat };
}
// money received against an invoice (receipts not cancelled)
const paidOn = inv => ctx.docs.filter(r => r.type === 'receipt' && r.status !== 'cancelled' && (r.invId === inv.id || (!r.invId && r.ref === inv.number))).reduce((a, r) => a + docTotal(r), 0);
function blank(t, from) {
  const f = ctx.settings.types[t], today = iso(new Date());
  return {
    type: t, number: '', date: today, due: f.days ? addDays(today, f.days) : '', status: t === 'quote' ? 'draft' : t === 'invoice' ? 'sent' : 'issued',
    client: from?.client ? { ...from.client } : { name: '', address: '', email: '', phone: '', tin: '' }, clientId: from?.clientId || '',
    items: from?.items ? from.items.map(x => ({ ...x })) : [{ desc: '', qty: 1, price: 0 }],
    vatOn: from ? !!from.vatOn : true, vatRate: from?.vatRate ?? ctx.settings.vatRate,
    notes: f.notes, method: '', ref: from?.number || '', _new: true
  };
}

// ---------- list (one page per type) ----------
function filters() {
  if (type === 'invoice') return [['all', 'All'], ['unpaid', 'Unpaid'], ['paid', 'Paid'], ['cancelled', 'Cancelled']];
  if (type === 'quote') return [['all', 'All'], ['draft', 'Draft'], ['sent', 'Sent'], ['accepted', 'Accepted'], ['converted', 'Converted'], ['declined', 'Declined']];
  return [['all', 'All'], ['issued', 'Issued'], ['cancelled', 'Cancelled']];
}
function renderList() {
  $('docTitle').textContent = PLURAL[type];
  $('dsearch').placeholder = `Search ${PLURAL[type].toLowerCase()} by client or number`;
  $('newBtns').innerHTML = RO() ? '' : `<button class="btn" data-new="${type}">+ New ${TYPES[type].toLowerCase()}</button>`;
  $('dtype').innerHTML = filters().map(([k, l]) => `<button class="chip" data-sf="${k}" aria-pressed="${sf === k}">${l}</button>`).join('');
  const qq = q.toLowerCase();
  const all = ctx.docs.filter(d => d.type === type);
  const rows = all.filter(d => (sf === 'all' || (sf === 'unpaid' ? ['sent', 'part-paid'].includes(d.status) : d.status === sf)) && (!qq || ((d.number || '') + ' ' + (d.client?.name || '')).toLowerCase().includes(qq)));
  const head = { invoice: ['Number', 'Date', 'Client', 'Due', 'Status', 'Total', 'Still owing'], quote: ['Number', 'Date', 'Client', 'Valid until', 'Status', 'Total', ''], receipt: ['Number', 'Date', 'Client', 'For', 'Paid by', 'Amount', ''] }[type];
  $('dtbl').querySelector('thead').innerHTML = `<tr>${head.map((h, i) => `<th class="${i >= 5 ? 'num' : ''}">${h}</th>`).join('')}</tr>`;
  $('dtbl').querySelector('tbody').innerHTML = rows.length ? rows.map(d => {
    const T = totals(d).total, c4 = type === 'receipt' ? esc(d.ref || '—') : nice(d.due), owe = type === 'invoice' && d.status !== 'cancelled' ? T - paidOn(d) : null;
    return `<tr class="click ${d.status === 'cancelled' ? 'isdone' : ''}" data-open="${esc(d.id)}"><td><b>${esc(d.number || '—')}</b></td><td>${nice(d.date)}</td><td>${esc(d.client?.name)}</td><td>${c4}</td>
      <td>${type === 'receipt' ? esc(d.method || '') + (d.status === 'cancelled' ? ' <span class="tag cancelled">Cancelled</span>' : '') : `<span class="tag ${esc(d.status)}">${esc(lbl(d.status))}</span>`}</td>
      <td class="num">${money(T, cur$())}</td><td class="num ${owe > 0.005 ? 'neg' : ''}">${owe == null ? '' : money(owe, cur$())}</td></tr>`;
  }).join('') : `<tr><td colspan="7">No ${PLURAL[type].toLowerCase()} here yet.</td></tr>`;
  const live = all.filter(d => d.status !== 'cancelled');
  $('docSum').textContent = type === 'invoice' ? `${live.length} invoices · still owing ${money(live.reduce((a, d) => a + Math.max(0, totals(d).total - paidOn(d)), 0), cur$())}`
    : type === 'quote' ? `${all.length} quotations · ${all.filter(d => ['draft', 'sent'].includes(d.status)).length} open`
    : `${live.length} receipts · ${money(live.reduce((a, d) => a + totals(d).total, 0), cur$())} received`;
}

// ---------- editor / viewer ----------
function renderView() {
  const d = cur, T = totals(d), owe = d.type === 'invoice' ? T.total - paidOn(d) : 0, ed = !RO();
  const banner = d.status === 'cancelled' ? `<div class="cancelbox">Cancelled on ${nice(d.cancelledOn)}${d.cancelledBy ? ' by ' + esc(d.cancelledBy) : ''}${d.cancelReason ? ' — ' + esc(d.cancelReason) : ''}. It stays on the client's statement with a matching reversal.</div>` : '';
  $('docEdit').innerHTML = `
  <div class="row"><div><h1>${esc(TYPES[d.type])} ${esc(d.number)}</h1><p class="sub"><span class="tag ${esc(d.status)}">${esc(lbl(d.status))}</span>${d.type === 'invoice' && d.status !== 'cancelled' ? ` · still owing <b>${money(owe, cur$())}</b>` : ''}</p></div>
    <button class="btn o" data-act="close">← ${PLURAL[d.type]}</button></div>
  ${banner}
  <div class="bar" style="margin-top:0">
    <button class="btn n" data-act="print">Print / save PDF</button>
    ${ed && d.type === 'invoice' && ['sent', 'part-paid'].includes(d.status) ? '<button class="btn" data-act="toRct">Record payment → receipt</button>' : ''}
    ${ed && d.type === 'quote' && d.status !== 'converted' ? '<button class="btn" data-act="toInv">Convert to invoice</button><button class="btn o" data-act="edit">Edit quotation</button>' : ''}
    ${ed ? '<button class="btn o" data-act="dup">Copy as new</button>' : ''}
    ${ed && d.type !== 'quote' && d.status !== 'cancelled' ? `<button class="btn r" data-act="cancel">Cancel ${TYPES[d.type].toLowerCase()}</button>` : ''}
    ${isAdmin() && d.type === 'quote' ? '<button class="btn r" data-act="del">Delete</button>' : ''}
    <span class="note" id="dMsg"></span>
  </div>
  <div id="cancelForm" class="hide cancelbox" style="margin-top:12px"><label for="cReason">Reason for cancelling (shows on the statement)</label><input id="cReason" placeholder="e.g. Wrong amount — replaced by new invoice">
    <div class="bar"><button class="btn r" data-act="cancelGo">Confirm cancel</button><button class="btn o" data-act="cancelNo">Keep it</button></div></div>
  <div class="paper">${docHtml(d)}</div>`;
}
function renderEdit() {
  if (!cur._new && !editing) return renderView();
  const d = cur, t = ctx.settings.types[d.type], L = locked(d) || RO(), ro = L ? 'disabled' : '';
  const T = totals(d), names = [...new Set([...ctx.clients.filter(c => c.active !== false).map(c => c.name), ...ctx.docs.map(x => x.client?.name)].filter(Boolean))].sort();
  const dueLbl = d.type === 'quote' ? 'Valid until' : d.type === 'invoice' ? 'Due date' : '';
  const owe = d.type === 'invoice' && !d._new ? T.total - paidOn(d) : 0;
  const banner = d.status === 'cancelled' ? `<div class="cancelbox">Cancelled on ${nice(d.cancelledOn)}${d.cancelledBy ? ' by ' + esc(d.cancelledBy) : ''}${d.cancelReason ? ' — ' + esc(d.cancelReason) : ''}. It stays on the client's statement with a matching reversal.</div>`
    : locked(d) && d.type !== 'quote' ? `<div class="lockbox">🔒 Saved ${TYPES[d.type].toLowerCase()}s can't be changed. To correct it, cancel it and issue a new one.</div>` : '';
  $('docEdit').innerHTML = `
  <div class="row"><div><h1>${esc(t.title)} ${esc(d.number || '(new)')}</h1><p class="sub">${d._new ? 'Number is given when you save' : `<span class="tag ${esc(d.status)}">${esc(lbl(d.status))}</span>`}${d.ref ? ' · ref ' + esc(d.ref) : ''}${d.type === 'invoice' && !d._new && d.status !== 'cancelled' ? ` · still owing <b>${money(owe, cur$())}</b>` : ''}</p></div>
    <div class="chips"><button class="btn o" data-act="close">← ${PLURAL[d.type]}</button></div></div>
  ${banner}
  <div class="panel">
    <div class="dgrid">
      <div class="s2"><label for="cName">Client name</label><input id="cName" list="cList" value="${esc(d.client.name)}" ${ro}><datalist id="cList">${names.map(n => `<option value="${esc(n)}">`).join('')}</datalist></div>
      <div><label for="dDate">Date</label><input id="dDate" type="date" value="${esc(d.date)}" ${ro}></div>
      <div>${dueLbl ? `<label for="dDue">${dueLbl}</label><input id="dDue" type="date" value="${esc(d.due)}" ${ro}>` : `<label for="dMethod">Payment method</label><input id="dMethod" list="mList" value="${esc(d.method)}" ${ro}><datalist id="mList"><option value="Cash"><option value="Bank transfer"><option value="EcoCash"><option value="Swipe"></datalist>`}</div>
      <div class="s2"><label for="cAddr">Client address</label><textarea id="cAddr" rows="2" ${ro}>${esc(d.client.address)}</textarea></div>
      <div><label for="cEmail">Client email</label><input id="cEmail" type="email" value="${esc(d.client.email)}" ${ro}></div>
      <div><label for="cPhone">Client phone</label><input id="cPhone" value="${esc(d.client.phone)}" ${ro}></div>
      <div><label for="cTin">Client TIN / VAT no.</label><input id="cTin" value="${esc(d.client.tin)}" ${ro}></div>
      ${d.type === 'quote' && !L ? `<div><label for="dStatus">Status</label><select id="dStatus">${QSTATUS.map(s => `<option value="${s}" ${s === d.status ? 'selected' : ''}>${lbl(s)}</option>`).join('')}</select></div>` : ''}
      <div><label for="dRef">${d.type === 'receipt' ? 'For invoice no.' : 'Reference'}</label><input id="dRef" value="${esc(d.ref)}" ${ro}></div>
    </div>
    <h2 style="margin-top:22px">Items</h2>
    <table class="items"><thead><tr><th>Description</th><th class="num">Qty</th><th class="num">Unit price</th><th class="num">Amount</th><th></th></tr></thead><tbody>
    ${d.items.map((it, i) => `<tr><td><input data-i="${i}" data-k="desc" value="${esc(it.desc)}" aria-label="Description" ${ro}></td>
      <td class="num"><input class="q" type="number" step="any" data-i="${i}" data-k="qty" value="${esc(it.qty)}" aria-label="Quantity" ${ro}></td>
      <td class="num"><input class="p" type="number" step="0.01" data-i="${i}" data-k="price" value="${esc(it.price)}" aria-label="Unit price" ${ro}></td>
      <td class="num" id="lt${i}">${money((+it.qty || 0) * (+it.price || 0), '')}</td>
      <td>${L ? '' : `<button class="x" data-del="${i}" aria-label="Remove line">×</button>`}</td></tr>`).join('')}
    </tbody></table>
    ${L ? '' : '<button class="btn o" data-act="add" style="margin-top:8px">+ Add line</button>'}
    <div class="bar"><label class="ck"><input type="checkbox" id="vOn" ${d.vatOn ? 'checked' : ''} ${ro}> Charge VAT at</label><input id="vRate" type="number" step="0.01" value="${esc(d.vatRate)}" style="width:90px" ${ro}><span class="note">%</span></div>
    <div class="tots" id="tots">${totHtml(T)}</div>
    <label for="dNotes" style="margin-top:16px">Notes / terms</label><textarea id="dNotes" ${ro}>${esc(d.notes)}</textarea>
    <div class="bar">
      ${!L ? `<button class="btn" data-act="save">${d._new && d.type !== 'quote' ? 'Save ' + TYPES[d.type].toLowerCase() : 'Save'}</button>` : ''}
      ${d._new ? '' : '<button class="btn n" data-act="print">Print / save PDF</button>'}
      ${!RO() && !d._new && d.type === 'quote' && d.status !== 'converted' ? '<button class="btn o" data-act="toInv">Convert to invoice</button>' : ''}
      ${!RO() && !d._new && d.type === 'invoice' && ['sent', 'part-paid'].includes(d.status) ? '<button class="btn o" data-act="toRct">Record payment → receipt</button>' : ''}
      ${!RO() && !d._new ? '<button class="btn o" data-act="dup">Copy as new</button>' : ''}
      ${!RO() && !d._new && d.type !== 'quote' && d.status !== 'cancelled' ? `<button class="btn r" data-act="cancel">Cancel ${TYPES[d.type].toLowerCase()}</button>` : ''}
      ${isAdmin() && !d._new && d.type === 'quote' ? '<button class="btn r" data-act="del">Delete</button>' : ''}
      <span class="note" id="dMsg"></span>
    </div>
    <div id="cancelForm" class="hide cancelbox" style="margin-top:12px"><label for="cReason">Reason for cancelling (shows on the statement)</label><input id="cReason" placeholder="e.g. Wrong amount — replaced by new invoice">
      <div class="bar"><button class="btn r" data-act="cancelGo">Confirm cancel</button><button class="btn o" data-act="cancelNo">Keep it</button></div></div>
  </div>`;
}
const totHtml = T => `<div><span>Subtotal</span><span>${money(T.sub, cur$())}</span></div><div><span>VAT</span><span>${money(T.vat, cur$())}</span></div><div class="gt"><span>Total</span><span>${money(T.total, cur$())}</span></div>`;
function readForm() {
  const v = id => $(id) ? $(id).value : '';
  cur.client = { name: v('cName').trim(), address: v('cAddr'), email: v('cEmail'), phone: v('cPhone'), tin: v('cTin') };
  const reg = ctx.clients.find(c => c.name.trim().toLowerCase() === cur.client.name.toLowerCase()); cur.clientId = reg ? reg.id : '';
  cur.date = v('dDate'); if ($('dDue')) cur.due = v('dDue'); if ($('dMethod')) cur.method = v('dMethod');
  if ($('dStatus')) cur.status = v('dStatus'); cur.ref = v('dRef'); cur.notes = v('dNotes');
  cur.vatOn = $('vOn').checked; cur.vatRate = +v('vRate') || 0;
}
function open(d) { cur = d; arm = ''; editing = !!d._new; $('docList').classList.add('hide'); $('docEdit').classList.remove('hide'); renderEdit(); scrollTo(0, 0); }
function close() { cur = null; $('docEdit').classList.add('hide'); $('docList').classList.remove('hide'); renderList(); }

// create a new document (any type) or save a quote's changes
async function saveDoc(d = cur) {
  const clean = { ...d }; delete clean._new; delete clean.id;
  clean.items = clean.items.filter(it => it.desc || +it.price);
  if (!clean.client.name) throw new Error('Enter the client name.');
  if (!clean.items.length) throw new Error('Add at least one item.');
  clean.total = totals(clean).total; clean.updatedAt = serverTimestamp(); clean.updatedBy = ctx.user.email;
  if (d._new) {
    const t = ctx.settings.types[d.type], ref = doc(collection(db, 'docs'));
    await runTransaction(db, async tx => {
      const cRef = doc(db, 'org', 'counters'), c = await tx.get(cRef);
      const n = Math.max((c.exists() ? (+c.data()[d.type] || 0) : 0) + 1, +t.start || 1);
      tx.set(cRef, { [d.type]: n }, { merge: true });
      clean.number = (t.prefix || '') + n;
      tx.set(ref, { ...clean, createdAt: serverTimestamp(), createdBy: ctx.user.email });
    });
    return { ...clean, id: ref.id };
  }
  if (d.type !== 'quote') throw new Error('Saved documents cannot be changed.');
  await updateDoc(doc(db, 'docs', d.id), clean);
  return { ...clean, id: d.id };
}
const setStatus = (d, status, extra = {}) => updateDoc(doc(db, 'docs', d.id), { status, ...extra, updatedAt: serverTimestamp(), updatedBy: ctx.user.email });
// after a receipt is saved or cancelled, work out the invoice's status from what's been paid
async function refreshInvoice(invId, rcpt, add) {
  const inv = ctx.docs.find(x => x.id === invId); if (!inv || inv.status === 'cancelled') return;
  const others = ctx.docs.filter(r => r.type === 'receipt' && r.status !== 'cancelled' && r.id !== rcpt && (r.invId === inv.id || (!r.invId && r.ref === inv.number))).reduce((a, r) => a + docTotal(r), 0);
  const paid = others + add, tot = totals(inv).total;
  const st = paid >= tot - 0.005 ? 'paid' : paid > 0.005 ? 'part-paid' : 'sent';
  if (st !== inv.status) await setStatus(inv, st);
}

// ---------- print ----------
function docHtml(d) {
  const s = ctx.settings, c = s.company, t = s.types[d.type], T = totals(d);
  const dueLbl = d.type === 'quote' ? 'Valid until' : 'Due date';
  return `<div class="doc">${d.status === 'cancelled' ? '<div class="void">CANCELLED</div>' : ''}
    <div class="hd"><img src="${esc(s.logo || 'logo-doc.png')}" alt=""><div class="co"><b>${esc(c.name)}</b>${c.tagline ? '<br><i>' + esc(c.tagline) + '</i>' : ''}<br>${esc(c.address).replace(/\n/g, '<br>')}
      ${c.phone ? '<br>Tel: ' + esc(c.phone) : ''}${c.email ? '<br>' + esc(c.email) : ''}${c.website ? '<br>' + esc(c.website) : ''}
      ${c.tin ? '<br>TIN: ' + esc(c.tin) : ''}${c.vat ? '<br>VAT No: ' + esc(c.vat) : ''}</div></div>
    <div class="tt"><h1>${esc(t.title)}</h1><table class="meta"><tr><td>No.</td><td><b>${esc(d.number)}</b></td></tr><tr><td>Date</td><td>${nice(d.date)}</td></tr>
      ${d.type !== 'receipt' && d.due ? `<tr><td>${dueLbl}</td><td>${nice(d.due)}</td></tr>` : ''}${d.method ? `<tr><td>Paid by</td><td>${esc(d.method)}</td></tr>` : ''}${d.ref ? `<tr><td>${d.type === 'receipt' ? 'For invoice' : 'Ref'}</td><td>${esc(d.ref)}</td></tr>` : ''}</table></div>
    <div class="bill"><b>${d.type === 'receipt' ? 'Received from' : d.type === 'quote' ? 'Prepared for' : 'Bill to'}</b><br>${esc(d.client.name)}${d.client.address ? '<br>' + esc(d.client.address).replace(/\n/g, '<br>') : ''}
      ${d.client.phone ? '<br>' + esc(d.client.phone) : ''}${d.client.email ? ' · ' + esc(d.client.email) : ''}${d.client.tin ? '<br>TIN/VAT: ' + esc(d.client.tin) : ''}</div>
    <table class="it"><thead><tr><th>#</th><th>Description</th><th class="num">Qty</th><th class="num">Unit price</th><th class="num">Amount</th></tr></thead><tbody>
      ${d.items.map((it, i) => `<tr><td>${i + 1}</td><td>${esc(it.desc)}</td><td class="num">${esc(it.qty)}</td><td class="num">${money(it.price, '')}</td><td class="num">${money((+it.qty || 0) * (+it.price || 0), '')}</td></tr>`).join('')}
    </tbody></table>
    <div class="tots" style="margin-top:10px"><div><span>Subtotal</span><span>${money(T.sub, s.currency)}</span></div>
      ${d.vatOn ? `<div><span>VAT ${esc(d.vatRate)}%</span><span>${money(T.vat, s.currency)}</span></div>` : ''}
      <div class="gt"><span>${d.type === 'receipt' ? 'Amount received' : 'Total'}</span><span>${money(T.total, s.currency)}</span></div></div>
    <div class="foot"><div>${d.notes ? `<h4>Notes</h4>${esc(d.notes)}` : ''}</div><div>${d.type !== 'receipt' && s.bank ? `<h4>Banking details</h4>${esc(s.bank)}` : ''}</div></div>
    <div class="by">Done by Twig Tax ERP</div></div>`;
}
function printDoc(d) {
  $('print').innerHTML = docHtml(d);
  const img = $('print').querySelector('img'), go = () => setTimeout(() => window.print(), 100);
  img.complete ? go() : (img.onload = img.onerror = go);
}

// ---------- events ----------
function bind() {
  if (bound) return; bound = true;
  const root = $('v-docs');
  $('dsearch').addEventListener('input', e => { q = e.target.value; renderList(); });
  root.addEventListener('click', async e => {
    const b = e.target.closest('[data-new],[data-sf],[data-open],[data-act],[data-del]'); if (!b) return;
    if (b.dataset.new) return open(blank(b.dataset.new));
    if (b.dataset.sf) { sf = b.dataset.sf; return renderList(); }
    if (b.dataset.open) { const d = ctx.docs.find(x => x.id === b.dataset.open); if (d) open(structuredClone(d)); return; }
    if (b.dataset.del != null) { readForm(); cur.items.splice(+b.dataset.del, 1); if (!cur.items.length) cur.items.push({ desc: '', qty: 1, price: 0 }); return renderEdit(); }
    const a = b.dataset.act, msg = t => { if ($('dMsg')) $('dMsg').textContent = t; };
    if (a === 'close' && editing && !cur._new) { editing = false; return renderEdit(); }
    if (a === 'close') { location.hash = '#' + { invoice: 'invoices', quote: 'quotes', receipt: 'receipts' }[cur.type]; return close(); }
    if (a === 'add') { readForm(); cur.items.push({ desc: '', qty: 1, price: 0 }); return renderEdit(); }
    if (a === 'print') { if (editing) readForm(); return printDoc(cur); }
    if (a === 'edit') { editing = true; return renderEdit(); }
    if (a === 'save') {
      readForm();
      if (cur._new && cur.type !== 'quote' && arm !== 'save') { arm = 'save'; b.textContent = 'Tap again to confirm — it can’t be edited after saving'; setTimeout(() => { if (arm === 'save') { arm = ''; if (b.isConnected) b.textContent = 'Save ' + TYPES[cur.type].toLowerCase(); } }, 6000); return; }
      arm = ''; b.disabled = true; msg('Saving…');
      try {
        const wasNew = cur._new;
        if (cur.type === 'receipt' && !cur.invId && cur.ref) { const m = ctx.docs.find(x => x.type === 'invoice' && x.number === cur.ref.trim()); if (m) cur.invId = m.id; }
        cur = await saveDoc();
        if (wasNew && cur.type === 'receipt' && cur.invId) await refreshInvoice(cur.invId, cur.id, totals(cur).total);
        editing = false; toast('Saved ' + cur.number); renderEdit();
      } catch (err) { msg(err.code === 'unavailable' || /offline/i.test(err.message) ? 'You need internet to give a new document its number.' : 'Not saved: ' + (err.code || err.message)); b.disabled = false; }
      return;
    }
    if (a === 'dup') { if (editing) readForm(); const n = blank(cur.type, cur); n.ref = ''; return open(n); }
    if (a === 'toInv') {
      if (editing) readForm();
      try { await saveDoc({ ...cur, status: 'converted' }); const n = blank('invoice', cur); location.hash = '#invoices'; open(n); toast('Quotation marked converted — check and save the invoice.'); }
      catch (err) { toast('Failed: ' + (err.code || err.message)); }
      return;
    }
    if (a === 'toRct') {
      const owe = totals(cur).total - paidOn(cur), r = blank('receipt', cur);
      r.items = [{ desc: `Payment for ${cur.number}`, qty: 1, price: +owe.toFixed(2) }]; r.vatOn = false; r.invId = cur.id; r.ref = cur.number;
      location.hash = '#receipts'; open(r); toast('Check the amount received, then save the receipt.');
      return;
    }
    if (a === 'cancel') { $('cancelForm').classList.remove('hide'); $('cReason').focus(); return; }
    if (a === 'cancelNo') { $('cancelForm').classList.add('hide'); return; }
    if (a === 'cancelGo') {
      const reason = $('cReason').value.trim(); if (!reason) { $('cReason').focus(); toast('Type a reason first'); return; }
      try {
        await setStatus(cur, 'cancelled', { cancelReason: reason, cancelledOn: iso(new Date()), cancelledBy: ctx.user.email });
        if (cur.type === 'receipt' && cur.invId) await refreshInvoice(cur.invId, cur.id, 0);
        cur = { ...cur, status: 'cancelled', cancelReason: reason, cancelledOn: iso(new Date()), cancelledBy: ctx.user.email };
        toast(`${cur.number} cancelled`); renderEdit();
      } catch (err) { toast('Cancel failed: ' + (err.code || err.message)); }
      return;
    }
    if (a === 'del') {
      if (arm !== 'del') { arm = 'del'; b.textContent = 'Tap again to delete'; setTimeout(() => { if (arm === 'del') { arm = ''; if (b.isConnected) b.textContent = 'Delete'; } }, 4000); return; }
      try { await safeDelete('docs', cur.id, cur.number + ' · ' + cur.client.name); toast('Moved to recycle bin'); close(); } catch (err) { toast('Delete failed: ' + err.code); }
    }
  });
  root.addEventListener('input', e => {
    if (!cur || RO() || locked(cur)) return;
    const t = e.target;
    if (t.dataset.k) { const it = cur.items[+t.dataset.i]; it[t.dataset.k] = t.dataset.k === 'desc' ? t.value : (t.value === '' ? '' : +t.value); $('lt' + t.dataset.i).textContent = money((+it.qty || 0) * (+it.price || 0), ''); }
    if (t.id === 'vOn' || t.id === 'vRate') { cur.vatOn = $('vOn').checked; cur.vatRate = +$('vRate').value || 0; }
    if (t.dataset.k || t.id === 'vOn' || t.id === 'vRate') $('tots').innerHTML = totHtml(totals(cur));
    if (t.id === 'cName') {
      const r = ctx.clients.find(c => c.name === t.value);
      const p = r ? { address: r.address, email: r.email, phone: r.phone, tin: r.tin || r.vatNo } : ctx.docs.find(x => x.client?.name === t.value)?.client;
      if (p) { $('cAddr').value = p.address || ''; $('cEmail').value = p.email || ''; $('cPhone').value = p.phone || ''; $('cTin').value = p.tin || ''; }
    }
  });
  root.addEventListener('change', e => { if (e.target.id === 'vOn' && cur && !locked(cur)) { cur.vatOn = e.target.checked; $('tots').innerHTML = totHtml(totals(cur)); } });
}
function fromClient(t, cid) {
  const c = ctx.clients.find(x => x.id === cid), n = blank(t);
  if (c) { n.client = { name: c.name, address: c.address || '', email: c.email || '', phone: c.phone || '', tin: c.tin || c.vatNo || '' }; n.clientId = c.id; if (t === 'invoice' && +c.fee) n.items = [{ desc: 'Monthly fee', qty: 1, price: +c.fee }]; }
  return n;
}
export function start() {
  bind(); started = true;
  if (!window.__docsEv) { window.__docsEv = 1; window.addEventListener('twig:docs', () => { if (!started) return; if (!cur) renderList(); }); }
}
// show one module: 'invoice' | 'quote' | 'receipt'
export function show(t) {
  if (ctx.pending?.newDoc) { const p = ctx.pending; ctx.pending = null; type = p.newDoc; return open(fromClient(p.newDoc, p.client)); }
  if (cur && cur.type === t) return;          // keep the open document
  if (t !== type) { sf = 'all'; q = ''; $('dsearch').value = ''; }
  type = t; if (cur) { cur = null; $('docEdit').classList.add('hide'); $('docList').classList.remove('hide'); }
  renderList();
}
export function onSettings() { if (started && !cur) renderList(); }
export function stop() { started = false; cur = null; if ($('docEdit')) { $('docEdit').classList.add('hide'); $('docList').classList.remove('hide'); } }
