// Client calendar — reminders per client from December 2025.
// Due-day settings + QPD estimates in org/tax; ticks in collection "done".
import { db, $, esc, money, can, ctx, toast, setSync, doc, setDoc, updateDoc, deleteDoc, onSnapshot, collection, serverTimestamp } from './fb.js';

export const DEF = { vatRet: 10, vatPay: 15, payeRet: 5, payePay: 10, nssa: 5, books: 7, itfM: 4, itfD: 30, custom: [], q: [[3, 20, 10], [6, 20, 25], [9, 20, 30], [12, 15, 35]] };
export const START = new Date(2025, 11, 1); // 1 December 2025
export const SERV = [['vat', 'VAT'], ['paye', 'PAYE'], ['nssa', 'NSSA'], ['qpd', 'QPDs'], ['itf', 'Annual return'], ['books', 'Bookkeeping']];
export const FREQ = { monthly: 'Every month', quarterly: 'Every quarter (Mar, Jun, Sep, Dec)', half: 'Every 6 months (Jun, Dec)', yearly: 'Once a year' };
export const allServices = () => [...SERV, ...(S.custom || []).filter(x => x.name).map(x => [x.id, x.name])];
const MN = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const MNL = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const DW = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
export let S = structuredClone(DEF);
let Q = {}, DONE = {}, unsubs = [], timer = null, bound = false;
const today = new Date(); today.setHours(0, 0, 0, 0);
let mon = { y: today.getFullYear(), m: today.getMonth() }, filt = 'all', fClient = '';
const RO = () => !can('taxEdit');
const dis = () => RO() ? 'disabled' : '';
const fmt = d => d.getDate() + ' ' + MN[d.getMonth()];
const days = d => Math.round((d - today) / 864e5);
const wk = d => d.getDay() === 0 || d.getDay() === 6;
const active = () => ctx.clients.filter(c => c.active !== false);

// ---------- obligations ----------
export function obligations(c, y) {
  const out = [], sv = c.services || {}, cat = c.vatCat;
  for (let m = 0; m < 12; m++) {
    const pm = (m + 11) % 12, py = m === 0 ? y - 1 : y, per = MN[pm] + ' ' + py;
    if (sv.paye) {
      out.push({ key: `${y}-${m}-payeR`, date: new Date(y, m, S.payeRet), k: 'paye', t: 'PAYE return (P2)', p: per });
      out.push({ key: `${y}-${m}-payeP`, date: new Date(y, m, S.payePay), k: 'paye', t: 'PAYE payment', p: per });
    }
    if (sv.nssa) out.push({ key: `${y}-${m}-nssa`, date: new Date(y, m, S.nssa), k: 'nssa', t: 'NSSA returns & payment', p: per });
    if (sv.books) out.push({ key: `${y}-${m}-books`, date: new Date(y, m, S.books), k: 'books', t: 'Monthly bookkeeping', p: per });
    // Cat C monthly; Cat A (Dec/Jan, Feb/Mar…) due Feb, Apr…Dec; Cat B (Jan/Feb, Mar/Apr…) due Mar, May…Jan
    if (sv.vat && ['A', 'B', 'C'].includes(cat) && (cat === 'C' || (cat === 'A' && m % 2 === 1) || (cat === 'B' && m % 2 === 0))) {
      const p2 = cat === 'C' ? per : MN[(m + 10) % 12] + '/' + MN[pm] + ' ' + py;
      out.push({ key: `${y}-${m}-vatR`, date: new Date(y, m, S.vatRet), k: 'vat', t: `VAT return · Cat ${cat}`, p: p2 });
      out.push({ key: `${y}-${m}-vatP`, date: new Date(y, m, S.vatPay), k: 'vat', t: `VAT payment · Cat ${cat}`, p: p2 });
    }
  }
  if (sv.qpd) { const tax = (+c.qpd?.inc || 0) * (+(c.qpd?.r ?? 25.75)) / 100;
    S.q.forEach(([m, d, pc], i) => out.push({ key: `${y}-q${i + 1}`, date: new Date(y, m - 1, d), k: 'qpd', t: `QPD ${i + 1} (${pc}%)` + (tax ? ` · pay ${money(tax * pc / 100)}` : ''), p: 'Tax year ' + y })); }
  if (sv.itf) out.push({ key: `${y}-itf`, date: new Date(y, S.itfM - 1, S.itfD), k: 'itf', t: 'Income tax return (ITF12C)', p: 'Year ' + (y - 1) });
  for (const x of (S.custom || [])) {
    if (!sv[x.id] || !x.name) continue;
    const d = +x.day || 1, push = (m, p) => out.push({ key: `${y}-${m}-${x.id}`, date: new Date(y, m, d), k: 'custom', t: x.name, p });
    if (x.freq === 'monthly') for (let m = 0; m < 12; m++) push(m, MN[(m + 11) % 12] + ' ' + (m === 0 ? y - 1 : y));
    else if (x.freq === 'quarterly') [2, 5, 8, 11].forEach((m, i) => push(m, `Q${i + 1} ${y}`));
    else if (x.freq === 'half') [5, 11].forEach((m, i) => push(m, `${i ? 'Jul–Dec' : 'Jan–Jun'} ${y}`));
    else push((+x.month || 1) - 1, 'Year ' + y);
  }
  // Reminders only go forward: from the day the client was registered (or "Client since", whichever is later). Never the past.
  const reg = c.createdAt?.toDate ? c.createdAt.toDate() : typeof c.createdAt === 'number' ? new Date(c.createdAt) : c.createdAt?.seconds ? new Date(c.createdAt.seconds * 1000) : null;
  let from = START;
  if (c.start) { const s = new Date(c.start + 'T00:00:00'); if (s > from) from = s; }
  const r0 = reg || new Date(); r0.setHours(0, 0, 0, 0); if (r0 > from) from = r0; // no date yet (just saved) = today
  return out.filter(o => o.date >= from).map(o => ({ ...o, id: c.id + '__' + o.key, cid: c.id, cname: c.name }));
}
export function allItems(list = active()) {
  const out = [];
  for (let y = START.getFullYear(); y <= today.getFullYear() + 1; y++) for (const c of list) out.push(...obligations(c, y));
  return out.sort((a, b) => a.date - b.date || a.cname.localeCompare(b.cname));
}
export const isDone = it => !!DONE[it.id];
export function nextFor(c) { return allItems([c]).find(it => !isDone(it)); }
function tag(it) {
  if (isDone(it)) return '<span class="tag done">Done</span>';
  const n = days(it.date);
  if (n < 0) return `<span class="tag late">${-n}d overdue</span>`;
  if (wk(it.date)) return `<span class="tag wk">${DW[it.date.getDay()]} · do Fri</span>`;
  return `<span class="tag">${n === 0 ? 'Today' : 'in ' + n + 'd'}</span>`;
}
export const tagFor = tag;

// ---------- saving ----------
function saveSet() {
  if (RO()) return;
  setSync('wait', 'Saving…'); clearTimeout(timer);
  timer = setTimeout(() => setDoc(doc(db, 'org', 'tax'), { set: S, q: Q, updated: new Date().toISOString() })
    .then(() => setSync('on', 'Saved')).catch(e => { setSync('off', 'Save failed'); toast('Save failed: ' + e.code); }), 500);
}
async function toggle(id, on) {
  if (RO()) return;
  const [cid] = id.split('__');
  if (on) DONE[id] = { done: true }; else delete DONE[id];
  renderAll();
  try { on ? await setDoc(doc(db, 'done', id), { done: true, client: cid, by: ctx.user.email, at: serverTimestamp() }) : await deleteDoc(doc(db, 'done', id)); }
  catch (e) { toast('Not saved: ' + e.code); }
}

// ---------- render ----------
function renderTop() {
  $('roTax').textContent = RO() ? 'view only' : 'tick tasks when done';
  const items = allItems(), open = items.filter(it => !isDone(it));
  const over = open.filter(it => days(it.date) < 0), week = open.filter(it => { const n = days(it.date); return n >= 0 && n <= 7; });
  $('stats').innerHTML = `<div class="stat ${over.length ? 'r' : ''}"><b>${over.length}</b><span>overdue</span></div><div class="stat"><b>${week.length}</b><span>due in 7 days</span></div><div class="stat"><b>${active().length}</b><span>active clients</span></div>`;
  if (!active().length) { $('next').innerHTML = `<div class="what">No clients yet</div><div>Add your clients under <a href="#clients" style="color:#fff">Clients</a> and tick the services you do for them. Their tasks will appear here.</div>`; $('up').innerHTML = ''; return; }
  const nx = open[0];
  if (!nx) $('next').innerHTML = '<div class="what">All caught up</div>';
  else {
    const n = days(nx.date);
    $('next').innerHTML = `<div><div class="k">${n < 0 ? 'Oldest overdue task' : 'Next task'}</div>
      <div class="big ${n < 0 ? 'late' : ''}">${Math.abs(n)}<span style="font-size:.35em;color:#fff;opacity:.85"> day${Math.abs(n) === 1 ? '' : 's'}${n < 0 ? ' late' : ''}</span></div></div>
      <div><div class="what">${esc(nx.cname)}</div><div style="font-size:18px">${esc(nx.t)}</div><div>${DW[nx.date.getDay()]} ${fmt(nx.date)} ${nx.date.getFullYear()} · period ${esc(nx.p)}</div>
      ${RO() ? '' : `<div class="acts"><button data-done="${esc(nx.id)}">Mark done</button></div>`}</div>`;
  }
  const up = open.filter(it => days(it.date) <= 30);
  $('up').innerHTML = up.length ? up.slice(0, 40).map(it => `<li><div class="d">${fmt(it.date)}<small>${DW[it.date.getDay()]}</small></div>
    <div class="lbl"><b>${esc(it.cname)}</b><span>${esc(it.t)} · ${esc(it.p)}</span></div>
    <div style="display:flex;gap:8px;align-items:center">${tag(it)}${RO() ? '' : `<input type="checkbox" class="tick" data-ck="${esc(it.id)}" aria-label="Done">`}</div></li>`).join('')
    + (up.length > 40 ? `<li><div></div><div class="lbl note">…and ${up.length - 40} more. Use the month view below.</div></li>` : '')
    : '<li><div></div><div class="lbl">Nothing overdue or due in the next 30 days.</div></li>';
}
function renderMonth() {
  $('monTitle').textContent = MNL[mon.m] + ' ' + mon.y;
  const cl = active().sort((a, b) => a.name.localeCompare(b.name));
  $('fClient').innerHTML = `<option value="">All clients</option>` + cl.map(c => `<option value="${esc(c.id)}" ${c.id === fClient ? 'selected' : ''}>${esc(c.name)}</option>`).join('');
  const F = [['all', 'All'], ['vat', 'VAT'], ['paye', 'PAYE'], ['nssa', 'NSSA'], ['qpd', 'QPDs'], ['itf', 'Annual return'], ['books', 'Bookkeeping'], ['custom', 'Other services'], ['open', 'Not done']];
  $('filt').innerHTML = F.map(([k, l]) => `<button class="chip" data-f="${k}" aria-pressed="${filt === k}">${l}</button>`).join('');
  const list = fClient ? cl.filter(c => c.id === fClient) : cl;
  const rows = (mon.y >= START.getFullYear() ? list.flatMap(c => obligations(c, mon.y)) : [])
    .filter(it => it.date.getMonth() === mon.m && (filt === 'all' || (filt === 'open' ? !isDone(it) : it.k === filt)))
    .sort((a, b) => a.date - b.date || a.cname.localeCompare(b.cname));
  document.querySelector('#tbl tbody').innerHTML = rows.length ? rows.map(it => `<tr class="${isDone(it) ? 'isdone' : ''}">
    <td>${DW[it.date.getDay()]} ${fmt(it.date)}</td><td class="cl">${esc(it.cname)}</td><td>${esc(it.t)}</td><td>${esc(it.p)}</td>
    <td><label class="ck"><input type="checkbox" data-ck="${esc(it.id)}" ${isDone(it) ? 'checked' : ''} ${dis()}> Done</label> ${isDone(it) ? '' : tag(it)}</td></tr>`).join('')
    : `<tr><td colspan="5">${active().length ? 'No tasks this month.' : 'Add clients first.'}</td></tr>`;
  $('mPrev').disabled = mon.y === START.getFullYear() && mon.m === START.getMonth();
}
function renderQ() {
  const cl = active().filter(c => c.services?.qpd).sort((a, b) => a.name.localeCompare(b.name));
  const sel = $('qClient').value;
  $('qClient').innerHTML = `<option value="">— Quick estimate (no client) —</option>` + cl.map(c => `<option value="${esc(c.id)}" ${c.id === sel ? 'selected' : ''}>${esc(c.name)}</option>`).join('');
  const cid = $('qClient').value, cc = ctx.clients.find(x => x.id === cid), e = cc ? { inc: cc.qpd?.inc || 0, r: cc.qpd?.r ?? 25.75 } : (Q._ || { inc: 0, r: 25.75 });
  if (document.activeElement !== $('inc')) $('inc').value = e.inc || '';
  if (document.activeElement !== $('rate')) $('rate').value = e.r;
  $('inc').disabled = $('rate').disabled = RO();
  const tax = (+e.inc || 0) * (+e.r || 0) / 100;
  $('qtot').textContent = money(tax);
  let prev = 0, sum = 0;
  $('qlist').innerHTML = S.q.map(([m, d, pc], i) => {
    sum += pc; const cum = tax * sum / 100, pay = cum - prev; prev = cum;
    return `<li><div class="d">${d} ${MN[m - 1]}</div><div class="lbl"><b>QPD ${i + 1} · pay ${money(pay)}</b><span>${sum}% cumulative = ${money(cum)}</span></div><span class="tag">${pc}%</span></li>`;
  }).join('');
}
function renderSet() {
  const f = (id, l, v, max = 31) => `<div class="f"><label for="s_${id}">${l}</label><input id="s_${id}" data-s="${id}" type="number" min="1" max="${max}" value="${v}" ${dis()}></div>`;
  $('set').innerHTML = f('vatRet', 'VAT return — day of month', S.vatRet) + f('vatPay', 'VAT payment — day', S.vatPay) +
    f('payeRet', 'PAYE return — day', S.payeRet) + f('payePay', 'PAYE payment — day', S.payePay) + f('nssa', 'NSSA — day', S.nssa) +
    f('books', 'Monthly bookkeeping — day', S.books) + f('itfD', 'Annual return (ITF12C) — day', S.itfD) + f('itfM', 'Annual return — month (1–12)', S.itfM, 12) +
    S.q.map(([m, d], i) => `<div class="f"><label for="q${i}">QPD ${i + 1} — day in ${MN[m - 1]}</label><input id="q${i}" data-q="${i}" type="number" min="1" max="31" value="${d}" ${dis()}></div>`).join('');
  $('reset').disabled = RO();
}
function renderCustom() {
  const L = S.custom || [];
  $('addSvc').disabled = RO();
  $('custom').innerHTML = L.length ? `<table class="stack"><thead><tr><th>Service</th><th>How often</th><th>Due day</th><th>Month (yearly)</th><th></th></tr></thead><tbody>${L.map((x, i) => `<tr>
    <td><input data-cs="${i}" data-f="name" value="${esc(x.name)}" placeholder="e.g. Tax clearance (ITF263)" aria-label="Service name" ${dis()}></td>
    <td><select data-cs="${i}" data-f="freq" aria-label="How often" ${dis()}>${Object.entries(FREQ).map(([k, l]) => `<option value="${k}" ${x.freq === k ? 'selected' : ''}>${l}</option>`).join('')}</select></td>
    <td><input data-cs="${i}" data-f="day" type="number" min="1" max="31" value="${esc(x.day)}" style="width:80px" aria-label="Due day" ${dis()}></td>
    <td>${x.freq === 'yearly' ? `<select data-cs="${i}" data-f="month" aria-label="Month" ${dis()}>${MNL.map((n, j) => `<option value="${j + 1}" ${+x.month === j + 1 ? 'selected' : ''}>${n}</option>`).join('')}</select>` : '<span class="note">—</span>'}</td>
    <td>${RO() ? '' : `<button class="x" data-csdel="${i}" aria-label="Remove service">×</button>`}</td></tr>`).join('')}</tbody></table>`
    : '<p class="note">No extra services yet.</p>';
}
function renderAll() { renderTop(); renderMonth(); renderQ(); renderCustom(); }

// ---------- events ----------
function bind() {
  if (bound) return; bound = true;
  const root = $('v-tax');
  root.addEventListener('click', e => {
    const b = e.target.closest('button'); if (!b) return;
    if (b.id === 'mPrev') { if (--mon.m < 0) { mon.m = 11; mon.y--; } renderMonth(); }
    if (b.id === 'mNext') { if (++mon.m > 11) { mon.m = 0; mon.y++; } renderMonth(); }
    if (b.id === 'mToday') { mon = { y: today.getFullYear(), m: today.getMonth() }; renderMonth(); }
    if (b.dataset.f) { filt = b.dataset.f; renderMonth(); }
    if (b.dataset.done) toggle(b.dataset.done, true);
    if (b.id === 'addSvc' && !RO()) { S.custom = [...(S.custom || []), { id: 'x' + Date.now().toString(36), name: '', freq: 'yearly', day: 30, month: 6 }]; renderCustom(); document.querySelector('#custom tr:last-child input')?.focus(); }
    if (b.dataset.csdel != null && !RO()) { S.custom.splice(+b.dataset.csdel, 1); saveSet(); renderAll(); window.dispatchEvent(new Event('twig:services')); }
  });
  root.addEventListener('change', e => {
    const t = e.target;
    if (t.id === 'fClient') { fClient = t.value; renderMonth(); return; }
    if (t.id === 'qClient') { renderQ(); return; }
    if (t.dataset.ck) { toggle(t.dataset.ck, t.checked); return; }
    if (RO()) return;
    if (t.dataset.cs != null) { const x = S.custom[+t.dataset.cs], f = t.dataset.f; x[f] = f === 'name' || f === 'freq' ? t.value.trim() : Math.min(f === 'month' ? 12 : 31, Math.max(1, +t.value || 1)); saveSet(); renderAll(); window.dispatchEvent(new Event('twig:services')); return; }
    if (t.closest('#set')) { const mx = t.dataset.s === 'itfM' ? 12 : 31, v = Math.min(mx, Math.max(1, +t.value || 1)); if (t.dataset.q != null) S.q[+t.dataset.q][1] = v; else S[t.dataset.s] = v; saveSet(); renderAll(); }
  });
  let qt = null;
  const qIn = () => {
    if (RO()) return;
    const v = { inc: +$('inc').value || 0, r: +$('rate').value || 0 }, cid = $('qClient').value, cc = ctx.clients.find(x => x.id === cid);
    if (cc) { cc.qpd = v; renderQ(); clearTimeout(qt); qt = setTimeout(() => updateDoc(doc(db, 'clients', cid), { qpd: v }).then(() => setSync('on', 'Saved')).catch(e => toast('Not saved: ' + e.code)), 600); }
    else { Q._ = v; renderQ(); saveSet(); }
  };
  $('inc').addEventListener('input', qIn); $('rate').addEventListener('input', qIn);
  $('reset').addEventListener('click', () => { if (RO()) return; S = structuredClone(DEF); saveSet(); renderSet(); renderAll(); });
  window.addEventListener('twig:clients', () => { if (unsubs.length) renderAll(); });
}

export function start() {
  bind(); renderSet(); renderAll();
  unsubs.push(onSnapshot(doc(db, 'org', 'tax'), snap => {
    if (snap.metadata.hasPendingWrites) return;
    if (snap.exists()) { const d = snap.data(); S = Object.assign(structuredClone(DEF), d.set || {}); Q = (d.q && typeof d.q === 'object' && !('inc' in d.q)) ? d.q : {}; }
    renderSet(); renderAll();
  }, err => toast('Calendar: ' + err.code)));
  unsubs.push(onSnapshot(collection(db, 'done'), snap => {
    DONE = {}; snap.docs.forEach(d => { DONE[d.id] = d.data(); });
    renderAll(); window.dispatchEvent(new Event('twig:done'));
  }, err => toast('Ticks: ' + err.code)));
}
export function refresh() { if (unsubs.length) renderAll(); }
export function stop() { unsubs.forEach(f => f()); unsubs = []; DONE = {}; }
