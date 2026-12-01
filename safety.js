// Data safety: recycle bin, automatic daily backups, download / restore. Administrator only.
import { db, $, esc, ctx, toast, isAdmin, iso, nice,
  collection, doc, getDoc, getDocs, setDoc, writeBatch, serverTimestamp } from './fb.js';

const COLS = ['clients', 'docs', 'expenses', 'bsitems', 'done', 'users'];
const ORG = ['settings', 'tax', 'counters'];
const KEEP = 14;              // daily backups kept
const CHUNK = 700000;         // characters per backup part (Firestore limit is 1 MB per record)
let bound = false;

// ---------- recycle bin: every delete keeps a copy ----------
export async function safeDelete(col, id, label) {
  const ref = doc(db, col, id), snap = await getDoc(ref);
  const b = writeBatch(db);
  if (snap.exists()) b.set(doc(db, 'trash', `${col}__${id}__${Date.now()}`), { col, docId: id, label: label || id, json: JSON.stringify(snap.data()), by: ctx.user.email, at: serverTimestamp(), day: iso(new Date()) });
  b.delete(ref);
  await b.commit();
}

// ---------- gather everything ----------
async function gather() {
  const out = { app: 'Twig Tax ERP', version: 1, at: new Date().toISOString(), by: ctx.user.email, collections: {} };
  for (const c of COLS) out.collections[c] = (await getDocs(collection(db, c))).docs.map(d => ({ id: d.id, ...d.data() }));
  out.collections.org = [];
  for (const id of ORG) { const s = await getDoc(doc(db, 'org', id)); if (s.exists()) out.collections.org.push({ id, ...s.data() }); }
  return out;
}
const counts = b => Object.fromEntries(Object.entries(b.collections).map(([k, v]) => [k, v.length]));

// ---------- daily automatic backup (runs when an admin opens the app) ----------
export async function dailyBackup(force = false) {
  if (!isAdmin()) return;
  const day = iso(new Date()), idx = doc(db, 'backups', day);
  try {
    if (!force && (await getDoc(idx)).exists()) return;
    const data = await gather(), s = JSON.stringify(data), parts = Math.ceil(s.length / CHUNK) || 1;
    for (let i = 0; i < parts; i++) await setDoc(doc(db, 'backups', `${day}__${i}`), { day, part: i, json: s.slice(i * CHUNK, (i + 1) * CHUNK) });
    await setDoc(idx, { day, parts, at: serverTimestamp(), by: ctx.user.email, counts: counts(data), index: true });
    await prune();
    if (force) toast('Backup saved for ' + nice(day));
  } catch (e) { console.warn('backup', e.code || e.message); if (force) toast('Backup failed: ' + (e.code || e.message)); }
}
async function listBackups() { return (await getDocs(collection(db, 'backups'))).docs.map(d => d.data()).filter(d => d.index).sort((a, b) => b.day.localeCompare(a.day)); }
async function prune() {
  const all = (await getDocs(collection(db, 'backups'))).docs, days = [...new Set(all.map(d => d.data().day))].sort().reverse(), old = new Set(days.slice(KEEP));
  if (!old.size) return;
  const b = writeBatch(db); all.filter(d => old.has(d.data().day)).forEach(d => b.delete(d.ref)); await b.commit();
}
async function loadBackup(day) {
  const idx = (await getDoc(doc(db, 'backups', day))).data(); let s = '';
  for (let i = 0; i < idx.parts; i++) s += (await getDoc(doc(db, 'backups', `${day}__${i}`))).data().json;
  return JSON.parse(s);
}

// ---------- restore: puts records back; never deletes anything newer ----------
async function restore(data) {
  if (!data?.collections) throw new Error('Not a Twig Tax ERP backup file');
  let ok = 0, fail = 0;
  const put = async (col, rows) => {
    for (let i = 0; i < rows.length; i += 300) {
      const part = rows.slice(i, i + 300), b = writeBatch(db);
      part.forEach(({ id, ...rest }) => b.set(doc(db, col, id), rest));
      try { await b.commit(); ok += part.length; }
      catch { for (const { id, ...rest } of part) { try { await setDoc(doc(db, col, id), rest); ok++; } catch { fail++; } } }
    }
  };
  for (const c of COLS) if (c !== 'users' && data.collections[c]) await put(c, data.collections[c]);
  if (data.collections.org) await put('org', data.collections.org.filter(o => ORG.includes(o.id)));
  return { ok, fail };
}
function download(data) {
  const blob = new Blob([JSON.stringify(data, null, 1)], { type: 'application/json' }), a = document.createElement('a');
  a.href = URL.createObjectURL(blob); a.download = `twig-tax-erp-backup-${iso(new Date())}.json`;
  document.body.appendChild(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(a.href), 4000);
}

// ---------- screen (inside Settings) ----------
export async function render() {
  const box = $('safety'); if (!box) return;
  if (!isAdmin()) { box.innerHTML = ''; return; }
  box.innerHTML = `<div class="panel" style="margin-top:16px"><h2>Data safety</h2>
    <p class="note">The app saves a full backup automatically every day you open it (the last ${KEEP} days are kept). Only administrators can delete anything, and every delete goes to the Recycle bin first.</p>
    <div class="bar"><button class="btn" type="button" data-sf="dl">Download backup to this device</button><button class="btn o" type="button" data-sf="now">Back up now</button>
      <label class="btn o" style="display:inline-flex;align-items:center">Restore from a file<input type="file" id="sfFile" accept=".json,application/json" class="hide"></label><span class="note" id="sfMsg"></span></div>
    <h3>Daily backups</h3><div id="sfList" class="note">Loading…</div>
    <h3>Recycle bin</h3><div id="sfTrash" class="note">Loading…</div></div>`;
  try {
    const L = await listBackups();
    $('sfList').innerHTML = L.length ? `<table class="stack"><thead><tr><th>Day</th><th>By</th><th>Records</th><th></th></tr></thead><tbody>${L.map(b => `<tr><td>${nice(b.day)}</td><td>${esc(b.by)}</td>
      <td>${Object.entries(b.counts || {}).filter(([, n]) => n).map(([k, n]) => `${n} ${k}`).join(', ')}</td><td class="num"><button class="lnk" type="button" data-sfr="${esc(b.day)}">Restore</button></td></tr>`).join('')}</tbody></table>` : 'No backups yet — one is made automatically today.';
    const T = (await getDocs(collection(db, 'trash'))).docs.map(d => ({ id: d.id, ...d.data() })).sort((a, b) => (b.id.split('__')[2] || 0) - (a.id.split('__')[2] || 0));
    const NAMES = { clients: 'Client', docs: 'Quotation', expenses: 'Expense', bsitems: 'Opening item' };
    $('sfTrash').innerHTML = T.length ? `<table class="stack"><thead><tr><th>Deleted</th><th>What</th><th>By</th><th></th></tr></thead><tbody>${T.slice(0, 100).map(t => `<tr><td>${nice(t.day)}</td><td>${NAMES[t.col] || esc(t.col)}: <b>${esc(t.label)}</b></td><td>${esc(t.by)}</td>
      <td class="num"><button class="lnk" type="button" data-sft="${esc(t.id)}">Restore</button></td></tr>`).join('')}</tbody></table>` : 'Empty — nothing has been deleted.';
    box._trash = T;
  } catch (e) { $('sfList').textContent = 'Could not load: ' + (e.code || e.message); }
}
export function bind() {
  if (bound) return; bound = true;
  $('safety').addEventListener('click', async e => {
    const b = e.target.closest('button'); if (!b || !isAdmin()) return;
    const msg = t => { $('sfMsg').textContent = t; };
    if (b.dataset.sf === 'dl') { msg('Preparing…'); try { download(await gather()); msg('Downloaded. Keep the file somewhere safe (Google Drive, email it to yourself).'); } catch (err) { msg('Failed: ' + (err.code || err.message)); } }
    if (b.dataset.sf === 'now') { msg('Backing up…'); await dailyBackup(true); msg(''); render(); }
    if (b.dataset.sfr) {
      if (b.dataset.armed !== '1') { b.dataset.armed = '1'; b.textContent = 'Tap again to restore'; setTimeout(() => { if (b.isConnected) { b.dataset.armed = ''; b.textContent = 'Restore'; } }, 5000); return; }
      msg('Restoring…'); try { const r = await restore(await loadBackup(b.dataset.sfr)); msg(`Restored ${r.ok} records${r.fail ? `, ${r.fail} skipped (locked invoices kept as they are)` : ''}.`); } catch (err) { msg('Restore failed: ' + (err.code || err.message)); }
    }
    if (b.dataset.sft) {
      const t = $('safety')._trash.find(x => x.id === b.dataset.sft); if (!t) return;
      try { const bt = writeBatch(db); bt.set(doc(db, t.col, t.docId), JSON.parse(t.json)); bt.delete(doc(db, 'trash', t.id)); await bt.commit(); toast('Restored ' + t.label); render(); }
      catch (err) { toast('Restore failed: ' + (err.code || err.message)); }
    }
  });
  $('safety').addEventListener('change', async e => {
    if (e.target.id !== 'sfFile' || !e.target.files[0] || !isAdmin()) return;
    $('sfMsg').textContent = 'Restoring from file…';
    try { const r = await restore(JSON.parse(await e.target.files[0].text())); $('sfMsg').textContent = `Restored ${r.ok} records${r.fail ? `, ${r.fail} skipped` : ''}.`; }
    catch (err) { $('sfMsg').textContent = 'Restore failed: ' + (err.code || err.message); }
    e.target.value = '';
  });
}
