import { auth, db, $, ctx, can, isAdmin, toast, setSync, mergeSettings, PERMS,
  onAuthStateChanged, signInWithEmailAndPassword, signOut, sendPasswordResetEmail, setPersistence, browserSessionPersistence,
  doc, collection, onSnapshot, writeBatch, serverTimestamp, emit } from './fb.js';
import * as Tax from './tax.js';
import * as Clients from './clients.js';
import * as Docs from './docs.js';
import * as Stmt from './statements.js';
import * as Admin from './admin.js';
import * as Books from './books.js';
import { dailyBackup } from './safety.js';

// Login is never remembered: closing the app/browser signs you out, and 30 minutes without use signs you out too.
setPersistence(auth, browserSessionPersistence).catch(() => {});
const IDLE_MIN = 30;
let idleT = null;
const resetIdle = () => { clearTimeout(idleT); if (auth.currentUser) idleT = setTimeout(() => { signOut(auth); $('lerr').textContent = 'Signed out after ' + IDLE_MIN + ' minutes without use. Please sign in again.'; }, IDLE_MIN * 60000); };
['click', 'keydown', 'touchstart', 'scroll'].forEach(ev => window.addEventListener(ev, resetIdle, { passive: true }));
const show = id => { for (const s of ['loading', 'login', 'noaccess', 'app']) $(s).classList.toggle('hide', s !== id); };
const calOK = () => can('taxView') || can('taxEdit'), docOK = () => can('docsView') || can('docsEdit'), bookOK = () => can('books');
// [route, label, view section, group, who can see, icon path]
const I = {
  cal: '<rect x="3" y="4" width="18" height="17" rx="2"/><path d="M3 9h18M8 2v4M16 2v4"/>',
  cli: '<circle cx="9" cy="8" r="3.5"/><path d="M2.5 20c.8-3.5 3.4-5.5 6.5-5.5s5.7 2 6.5 5.5M16 4.5a3.5 3.5 0 0 1 0 7M18 14.8c2 .8 3.2 2.6 3.5 5.2"/>',
  inv: '<path d="M6 2h9l4 4v16H6z"/><path d="M15 2v4h4M9 11h7M9 15h7M9 19h4"/>',
  qt: '<path d="M4 4h16v12H8l-4 4z"/><path d="M8 9h8M8 12h5"/>',
  rct: '<path d="M5 2h14v20l-3-2-2 2-2-2-2 2-2-2-3 2z"/><path d="M9 8h6M9 12h6"/>',
  st: '<path d="M4 20h16M6 16V9M11 16V5M16 16v-4"/>',
  exp: '<rect x="2" y="6" width="20" height="13" rx="2"/><path d="M2 10h20M16 15h2"/>',
  fin: '<path d="M3 3v18h18"/><path d="M7 14l4-4 3 3 5-6"/>',
  usr: '<circle cx="12" cy="8" r="4"/><path d="M4 21c1-4 4.2-6 8-6s7 2 8 6"/>',
  set: '<circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z"/>',
  more: '<path d="M4 6h16M4 12h16M4 18h16"/>'
};
const svg = p => `<svg viewBox="0 0 24 24" aria-hidden="true">${p}</svg>`;
const VIEWS = [
  ['tax', 'Calendar', 'tax', 'Work', calOK, I.cal],
  ['clients', 'Clients', 'clients', 'Work', calOK, I.cli],
  ['invoices', 'Invoices', 'docs', 'Sales', docOK, I.inv],
  ['quotes', 'Quotations', 'docs', 'Sales', docOK, I.qt],
  ['receipts', 'Receipts', 'docs', 'Sales', docOK, I.rct],
  ['statements', 'Statements', 'statements', 'Sales', docOK, I.st],
  ['expenses', 'Expenses', 'expenses', 'Books', bookOK, I.exp],
  ['financials', 'Financials', 'financials', 'Books', bookOK, I.fin],
  ['users', 'Users', 'users', 'Admin', () => isAdmin(), I.usr],
  ['settings', 'Settings', 'settings', 'Admin', () => can('settings'), I.set]
];
const SECTIONS = ['tax', 'clients', 'docs', 'statements', 'expenses', 'financials', 'users', 'settings'];
const menu = open => { document.body.classList.toggle('menu-open', open); $('burger').setAttribute('aria-expanded', open); };
$('burger').addEventListener('click', () => menu(!document.body.classList.contains('menu-open')));
$('scrim').addEventListener('click', () => menu(false));
$('nav').addEventListener('click', e => { if (e.target.closest('a')) menu(false); });
$('bnav').addEventListener('click', e => { if (e.target.closest('[data-more]')) menu(true); });
let unsubs = [], started = {};

// ---------- login ----------
$('lf').addEventListener('submit', async e => {
  e.preventDefault(); $('lerr').textContent = '';
  try { await signInWithEmailAndPassword(auth, $('em').value.trim(), $('pw').value); }
  catch (err) { $('lerr').textContent = ['auth/invalid-credential', 'auth/wrong-password', 'auth/user-not-found'].includes(err.code) ? 'Wrong email or password.' : 'Sign-in failed: ' + err.code; }
});
$('forgot').addEventListener('click', async e => {
  e.preventDefault();
  const em = $('em').value.trim(); if (!em) { $('lerr').textContent = 'Type your email first, then tap Forgot password.'; return; }
  try { await sendPasswordResetEmail(auth, em); $('lerr').textContent = 'Reset link sent to ' + em; } catch (err) { $('lerr').textContent = err.code; }
});
$('out').addEventListener('click', () => signOut(auth));
$('eye').addEventListener('click', () => { const p = $('pw'); p.type = p.type === 'password' ? 'text' : 'password'; });
$('naOut').addEventListener('click', () => signOut(auth));

// first ever user becomes administrator
$('setupBtn').addEventListener('click', async () => {
  const u = auth.currentUser; if (!u) return;
  const perms = Object.fromEntries(PERMS.map(([k]) => [k, true]));
  const b = writeBatch(db);
  b.set(doc(db, 'users', u.uid), { email: u.email, name: u.email.split('@')[0], role: 'admin', active: true, perms, createdAt: serverTimestamp() });
  b.set(doc(db, 'org', 'setup'), { admin: u.uid, at: serverTimestamp() });
  try { await b.commit(); toast('You are now the administrator.'); }
  catch (e) { $('naTitle').textContent = 'Setup already done'; $('naText').textContent = 'An administrator already exists. Ask them to give you access.'; $('naSetup').classList.add('hide'); }
});

// ---------- routing ----------
function buildNav() {
  const vis = VIEWS.filter(v => v[4]());
  let g = '', html = '';
  for (const [k, l, , grp, , ic] of vis) { if (grp !== g) { html += `<div class="ngroup">${grp}</div>`; g = grp; } html += `<a href="#${k}" data-v="${k}">${svg(ic)}<span>${l}</span></a>`; }
  $('nav').innerHTML = html;
  const quick = vis.filter(v => ['tax', 'clients', 'invoices', 'receipts'].includes(v[0])).slice(0, 4);
  $('bnav').innerHTML = quick.map(([k, l, , , , ic]) => `<a href="#${k}" data-v="${k}">${svg(ic)}<span>${l}</span></a>`).join('') + `<button type="button" data-more="1">${svg(I.more)}<span>Menu</span></button>`;
  $('bnav').style.gridTemplateColumns = `repeat(${quick.length + 1},minmax(0,1fr))`;
  return vis;
}
function route() {
  const vis = buildNav();
  if (!vis.length) { show('noaccess'); $('naTitle').textContent = 'No modules yet'; $('naText').textContent = 'Your account has no access switched on. Ask your administrator.'; $('naSetup').classList.add('hide'); return; }
  show('app');
  let r = location.hash.slice(1);
  if (r === 'docs') r = 'invoices';
  let V = vis.find(x => x[0] === r) || vis[0];
  const [k, label, sec] = V;
  for (const s of SECTIONS) $('v-' + s).classList.toggle('hide', s !== sec);
  document.querySelectorAll('#nav a, #bnav a').forEach(a => a.dataset.v === k ? a.setAttribute('aria-current', 'page') : a.removeAttribute('aria-current'));
  $('mtitle').textContent = label; document.title = label + ' · Twig Tax ERP';
  if (!started[sec]) {
    started[sec] = true;
    if (sec === 'clients') Clients.start();
    if (sec === 'docs') Docs.start();
    if (sec === 'statements') Stmt.start();
    if (sec === 'expenses') Books.startExpenses();
    if (sec === 'financials') Books.startFin();
    if (sec === 'users') Admin.startUsers();
    if (sec === 'settings') Admin.startSettings();
  }
  if (sec === 'settings') Admin.renderSettings();
  if (sec === 'docs') Docs.show({ invoices: 'invoice', quotes: 'quote', receipts: 'receipt' }[k]);
  if (sec === 'tax') Tax.refresh();
  if (sec === 'clients') Clients.refresh();
  if (sec === 'statements') Stmt.refresh();
  if (sec === 'expenses') Books.refreshExpenses();
  if (sec === 'financials') Books.refreshFin();
}
window.addEventListener('hashchange', () => { if (ctx.profile) route(); });
window.addEventListener('online', () => setSync('on', 'Online'));
window.addEventListener('offline', () => setSync('off', 'Offline · changes will sync later'));

// ---------- auth state ----------
onAuthStateChanged(auth, user => {
  unsubs.forEach(f => f()); unsubs = []; started = {};
  Tax.stop(); Docs.stop(); Admin.stop(); Clients.stop(); Books.stop();
  ctx.user = user; ctx.profile = null; ctx.settings = mergeSettings(null); ctx.clients = []; ctx.docs = []; ctx.expenses = []; ctx.bsitems = [];
  if (!user) { clearTimeout(idleT); $('pw').value = ''; show('login'); return; }
  $('who').textContent = user.email;
  show('loading');
  unsubs.push(onSnapshot(doc(db, 'users', user.uid), snap => {
    if (!snap.exists()) {
      ctx.profile = null; show('noaccess');
      $('naTitle').textContent = 'No access yet';
      $('naText').textContent = `Signed in as ${user.email}. Your administrator needs to add you under Users. If this is a brand-new system, set yourself up as administrator.`;
      $('naSetup').classList.remove('hide');
      return;
    }
    ctx.profile = snap.data();
    if (ctx.profile.active !== true) { show('noaccess'); $('naTitle').textContent = 'Access switched off'; $('naText').textContent = 'Your account has been disabled. Contact your administrator.'; $('naSetup').classList.add('hide'); return; }
    if (!unsubs.settingsOn) {
      unsubs.settingsOn = true;
      unsubs.push(onSnapshot(doc(db, 'org', 'settings'), s => {
        ctx.settings = mergeSettings(s.exists() ? s.data() : null);
        Docs.onSettings(); Admin.onSettings(); emit('settings');
      }, () => {}));
    }
    // shared data: clients and documents
    if (!unsubs.dataOn) {
      unsubs.dataOn = true;
      if (calOK() || docOK() || bookOK()) unsubs.push(onSnapshot(collection(db, 'clients'), s => { ctx.clients = s.docs.map(d => ({ id: d.id, ...d.data() })); emit('clients'); }, e => console.warn('clients', e.code)));
      if (bookOK()) {
        unsubs.push(onSnapshot(collection(db, 'expenses'), s => { ctx.expenses = s.docs.map(d => ({ id: d.id, ...d.data() })); emit('expenses'); }, e => console.warn('expenses', e.code)));
        unsubs.push(onSnapshot(collection(db, 'bsitems'), s => { ctx.bsitems = s.docs.map(d => ({ id: d.id, ...d.data() })); emit('bsitems'); }, e => console.warn('bsitems', e.code)));
      }
      if (docOK() || bookOK()) unsubs.push(onSnapshot(collection(db, 'docs'), s => { ctx.docs = s.docs.map(d => ({ id: d.id, ...d.data() })).sort((x, y) => (y.date || '').localeCompare(x.date || '') || (y.number || '').localeCompare(x.number || '')); emit('docs'); }, e => console.warn('docs', e.code)));
    }
    setSync(navigator.onLine ? 'on' : 'off', navigator.onLine ? 'Online' : 'Offline');
    started = {}; Tax.stop(); Docs.stop(); Admin.stop(); Clients.stop();
    if (calOK()) Tax.start(); // reminders run in the background for every page
    route(); resetIdle();
    if (isAdmin()) setTimeout(() => dailyBackup(), 4000); // one automatic backup per day
  }, err => { show('noaccess'); $('naTitle').textContent = 'Could not load your account'; $('naText').textContent = err.code; }));
});

if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});
