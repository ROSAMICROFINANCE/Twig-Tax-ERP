// Users & access (admins) and Settings / document formats
import { db, auth, $, esc, ctx, can, isAdmin, toast, PERMS, DEF_SETTINGS, firebaseConfig, initializeApp,
  getAuth, createUserWithEmailAndPassword, signOut, sendPasswordResetEmail,
  collection, doc, setDoc, updateDoc, onSnapshot, serverTimestamp } from './fb.js';
import * as Safety from './safety.js';

let users = [], unsub = null, boundU = false, boundS = false, pendingLogo = null;
let secAuth = null; // second Firebase instance so creating a user doesn't sign the admin out
const sec = () => secAuth || (secAuth = getAuth(initializeApp(firebaseConfig, 'secondary')));
const permBoxes = (prefix, perms = {}, dis = '') => PERMS.map(([k, l]) => `<label class="ck"><input type="checkbox" data-p="${k}" id="${prefix}${k}" ${perms[k] ? 'checked' : ''} ${dis}> ${l}</label>`).join('');

// ---------- users ----------
function renderUsers() {
  $('nuPerms').innerHTML = permBoxes('nu', { taxView: true, docsView: true, docsEdit: true });
  const me = ctx.user?.uid;
  $('ulist').innerHTML = users.length ? users.sort((a, b) => (a.name || '').localeCompare(b.name || '')).map(u => {
    const self = u.id === me, dis = self ? 'disabled' : '';
    return `<div class="ucard ${u.active ? '' : 'off'}" data-uid="${esc(u.id)}">
      <div class="uh"><div><b>${esc(u.name || u.email)}</b>${self ? ' <span class="tag">you</span>' : ''}<br><span class="note">${esc(u.email)}</span></div>
        <div class="chips">
          <select data-f="role" aria-label="Role" style="width:auto" ${dis}><option value="staff" ${u.role !== 'admin' ? 'selected' : ''}>Staff</option><option value="admin" ${u.role === 'admin' ? 'selected' : ''}>Administrator</option></select>
          <label class="ck"><input type="checkbox" data-f="active" ${u.active ? 'checked' : ''} ${dis}> Active</label>
        </div></div>
      <div class="perms" style="margin-top:10px">${u.role === 'admin' ? '<span class="note">Administrators have full access.</span>' : permBoxes('p' + u.id, u.perms || {})}</div>
      <div class="bar"><input data-f="name" value="${esc(u.name)}" aria-label="Name" style="max-width:240px">
        <button class="btn" data-save="${esc(u.id)}">Save changes</button>
        <button class="btn o" data-reset="${esc(u.email)}">Send password reset</button></div>
    </div>`;
  }).join('') : '<p class="note">No users yet.</p>';
}
function bindUsers() {
  if (boundU) return; boundU = true;
  $('addUser').addEventListener('submit', async e => {
    e.preventDefault(); if (!isAdmin()) return;
    const name = $('nuName').value.trim(), email = $('nuEmail').value.trim().toLowerCase(), pw = $('nuPw').value, role = $('nuRole').value;
    const perms = Object.fromEntries(PERMS.map(([k]) => [k, $('nu' + k).checked]));
    $('nuMsg').textContent = 'Creating…';
    try {
      const cred = await createUserWithEmailAndPassword(sec(), email, pw);
      await signOut(sec());
      await setDoc(doc(db, 'users', cred.user.uid), { name, email, role, perms, active: true, createdAt: serverTimestamp(), createdBy: ctx.user.email });
      $('addUser').reset(); renderUsers();
      $('nuMsg').textContent = `Created. Give ${email} the temporary password; they can change it with "Forgot password".`;
    } catch (err) {
      $('nuMsg').textContent = err.code === 'auth/email-already-in-use' ? 'That email already has a login. Delete it in Firebase → Authentication, then add again.' : err.code === 'auth/weak-password' ? 'Password must be at least 6 characters.' : 'Failed: ' + (err.code || err.message);
    }
  });
  $('ulist').addEventListener('click', async e => {
    const b = e.target.closest('button'); if (!b || !isAdmin()) return;
    if (b.dataset.reset) { try { await sendPasswordResetEmail(auth, b.dataset.reset); toast('Reset email sent to ' + b.dataset.reset); } catch (err) { toast(err.code); } return; }
    if (b.dataset.save) {
      const card = b.closest('.ucard'), uid = b.dataset.save, u = users.find(x => x.id === uid);
      const upd = { name: card.querySelector('[data-f=name]').value.trim() };
      if (uid !== ctx.user.uid) {
        upd.role = card.querySelector('[data-f=role]').value;
        upd.active = card.querySelector('[data-f=active]').checked;
      }
      const boxes = card.querySelectorAll('[data-p]');
      if (boxes.length) upd.perms = Object.fromEntries([...boxes].map(x => [x.dataset.p, x.checked]));
      else upd.perms = u.perms || {};
      try { await updateDoc(doc(db, 'users', uid), upd); toast('Saved ' + (upd.name || u.email)); } catch (err) { toast('Failed: ' + err.code); }
    }
  });
  $('ulist').addEventListener('change', e => { if (e.target.dataset.f === 'role') { const c = e.target.closest('.ucard'), u = users.find(x => x.id === c.dataset.uid); u.role = e.target.value; renderUsers(); } });
}
export function startUsers() {
  bindUsers(); renderUsers();
  unsub = onSnapshot(collection(db, 'users'), snap => { users = snap.docs.map(d => ({ id: d.id, ...d.data() })); renderUsers(); }, err => toast('Users: ' + err.code));
}

// ---------- settings ----------
export function renderSettings() {
  Safety.render();
  const s = ctx.settings, c = s.company, ro = can('settings') ? '' : 'disabled';
  const inp = (id, l, v, t = 'text') => `<div><label for="${id}">${l}</label><input id="${id}" type="${t}" value="${esc(v)}" ${ro}></div>`;
  const ty = k => { const t = s.types[k]; return `<div class="panel" style="margin-top:16px"><h2>${{ invoice: 'Invoice', quote: 'Quotation', receipt: 'Receipt' }[k]} format</h2><div class="sgrid">
    ${inp('t_' + k + '_title', 'Heading on document', t.title)}${inp('t_' + k + '_prefix', 'Number prefix', t.prefix)}${inp('t_' + k + '_start', 'Lowest number to use', t.start, 'number')}
    ${k === 'receipt' ? '' : inp('t_' + k + '_days', k === 'quote' ? 'Valid for (days)' : 'Payment due in (days)', t.days, 'number')}
    <div class="s3"><label for="t_${k}_notes">Default notes / terms</label><textarea id="t_${k}_notes" ${ro}>${esc(t.notes)}</textarea></div>
    <div class="s3 note">Next number will look like <b>${esc(t.prefix)}${esc(t.start)}</b> or the next one after the last used.</div></div></div>`; };
  $('setForm').innerHTML = `
    <div class="panel" style="margin-top:20px"><h2>Company details</h2><div class="sgrid">
      ${inp('c_name', 'Company name', c.name)}${inp('c_tagline', 'Tagline', c.tagline)}${inp('c_phone', 'Phone', c.phone)}
      ${inp('c_email', 'Email', c.email, 'email')}${inp('c_website', 'Website', c.website)}${inp('c_tin', 'TIN', c.tin)}
      ${inp('c_vat', 'VAT number', c.vat)}${inp('s_currency', 'Currency label', s.currency)}${inp('s_vatRate', 'Default VAT rate (%)', s.vatRate, 'number')}
      <div class="s3"><label for="c_address">Address</label><textarea id="c_address" ${ro}>${esc(c.address)}</textarea></div>
      <div class="s3"><label for="s_bank">Banking details (printed on invoices &amp; quotations)</label><textarea id="s_bank" rows="4" ${ro}>${esc(s.bank)}</textarea></div>
      <div class="s3"><label for="s_logo">Logo on documents</label><img class="logoPrev" id="logoPrev" src="${esc(pendingLogo || s.logo || 'logo-doc.png')}" alt="Logo preview">
        ${ro ? '' : '<input id="s_logo" type="file" accept="image/*"> <button type="button" class="lnk" id="logoReset">Use Twig logo</button>'}</div>
    </div></div>
    ${ty('invoice')}${ty('quote')}${ty('receipt')}
    <div class="panel" style="margin-top:16px"><div class="bar" style="margin:0">${ro ? '<span class="note">View only — you cannot change settings.</span>' : '<button class="btn" type="submit">Save settings</button>'}<span class="note" id="sMsg"></span></div>
    <p class="note">Every printed document ends with “Done by Twig Tax ERP”.</p></div>`;
}
function bindSettings() {
  if (boundS) return; boundS = true;
  $('setForm').addEventListener('change', e => {
    if (e.target.id !== 's_logo' || !e.target.files[0]) return;
    const f = e.target.files[0], img = new Image(), url = URL.createObjectURL(f);
    img.onload = () => { // shrink so it fits in the database
      const k = Math.min(1, 600 / img.width), cv = document.createElement('canvas');
      cv.width = Math.round(img.width * k); cv.height = Math.round(img.height * k);
      cv.getContext('2d').drawImage(img, 0, 0, cv.width, cv.height);
      pendingLogo = cv.toDataURL('image/png'); $('logoPrev').src = pendingLogo; URL.revokeObjectURL(url);
      if (pendingLogo.length > 800000) { pendingLogo = cv.toDataURL('image/jpeg', .85); $('logoPrev').src = pendingLogo; }
    };
    img.src = url;
  });
  $('setForm').addEventListener('click', e => { if (e.target.id === 'logoReset') { pendingLogo = ''; $('logoPrev').src = 'logo-doc.png'; } });
  $('setForm').addEventListener('submit', async e => {
    e.preventDefault(); if (!can('settings')) return;
    const v = id => $(id) ? $(id).value : '';
    const types = {};
    for (const k of ['invoice', 'quote', 'receipt']) types[k] = { title: v(`t_${k}_title`), prefix: v(`t_${k}_prefix`), start: +v(`t_${k}_start`) || 1, days: +v(`t_${k}_days`) || 0, notes: v(`t_${k}_notes`) };
    const data = {
      company: { name: v('c_name'), tagline: v('c_tagline'), address: v('c_address'), phone: v('c_phone'), email: v('c_email'), website: v('c_website'), tin: v('c_tin'), vat: v('c_vat') },
      bank: v('s_bank'), currency: v('s_currency') || 'US$', vatRate: +v('s_vatRate') || 0, types,
      logo: pendingLogo !== null ? pendingLogo : (ctx.settings.logo || ''), updatedBy: ctx.user.email, updatedAt: serverTimestamp()
    };
    $('sMsg').textContent = 'Saving…';
    try { await setDoc(doc(db, 'org', 'settings'), data); pendingLogo = null; $('sMsg').textContent = 'Saved.'; toast('Settings saved'); }
    catch (err) { $('sMsg').textContent = 'Failed: ' + err.code; }
  });
}
export function startSettings() { bindSettings(); Safety.bind(); renderSettings(); }
export function onSettings() { if (!$('v-settings').classList.contains('hide') && document.activeElement?.closest?.('#setForm') == null) renderSettings(); }
export function stop() { if (unsub) { unsub(); unsub = null; } users = []; }
export { DEF_SETTINGS };
