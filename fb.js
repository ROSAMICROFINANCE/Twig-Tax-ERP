// Firebase setup shared by every module
import { firebaseConfig } from '../firebase-config.js';
export const V = '10.12.2';
import { initializeApp } from 'https://www.gstatic.com/firebasejs/10.12.2/firebase-app.js';
import { getAuth } from 'https://www.gstatic.com/firebasejs/10.12.2/firebase-auth.js';
import { initializeFirestore, persistentLocalCache, persistentMultipleTabManager } from 'https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js';
export * from 'https://www.gstatic.com/firebasejs/10.12.2/firebase-auth.js';
export * from 'https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js';
export { initializeApp, firebaseConfig };
export const app = initializeApp(firebaseConfig);
export const auth = getAuth(app);
export const db = initializeFirestore(app, { localCache: persistentLocalCache({ tabManager: persistentMultipleTabManager() }) });

// helpers
export const $ = id => document.getElementById(id);
export const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
export const money = (n, cur = 'US$') => cur + ' ' + Number(n || 0).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
let tt;
export function toast(msg) { const t = $('toast'); t.textContent = msg; t.classList.remove('hide'); clearTimeout(tt); tt = setTimeout(() => t.classList.add('hide'), 3500); }
export function setSync(state, text) { $('dot').className = 'dot ' + state; $('sync').textContent = text; }

// permissions
export const PERMS = [
  ['taxView', 'View calendar & clients'],
  ['taxEdit', 'Edit calendar & clients'],
  ['docsView', 'View invoices & quotes'],
  ['docsEdit', 'Create & edit invoices & quotes'],
  ['books', 'Expenses & financial statements'],
  ['settings', 'Change settings & formats']
];
export const ctx = { user: null, profile: null, settings: null, clients: [], docs: [], pending: null };
export const can = p => !!ctx.profile && ctx.profile.active === true && (ctx.profile.role === 'admin' || !!(ctx.profile.perms && ctx.profile.perms[p]));
export const isAdmin = () => !!ctx.profile && ctx.profile.active === true && ctx.profile.role === 'admin';

// default document formats
export const DEF_SETTINGS = {
  company: { name: 'Twig Tax Consultancy', tagline: '', address: 'Harare, Zimbabwe', phone: '', email: '', website: '', tin: '', vat: '' },
  bank: 'Bank:\nAccount name: Twig Tax Consultancy\nAccount number:\nBranch:',
  currency: 'US$', vatRate: 15.5, logo: '',
  types: {
    invoice: { title: 'TAX INVOICE', prefix: 'INV-', start: 1001, days: 30, notes: 'Payment due within 30 days of invoice date.' },
    quote: { title: 'QUOTATION', prefix: 'QT-', start: 1001, days: 14, notes: 'This quotation is valid for 14 days.' },
    receipt: { title: 'RECEIPT', prefix: 'RCT-', start: 1001, days: 0, notes: 'Thank you for your payment.' }
  }
};
export function mergeSettings(s) {
  const d = structuredClone(DEF_SETTINGS); s = s || {};
  return {
    ...d, ...s,
    company: { ...d.company, ...(s.company || {}) },
    types: { invoice: { ...d.types.invoice, ...(s.types?.invoice || {}) }, quote: { ...d.types.quote, ...(s.types?.quote || {}) }, receipt: { ...d.types.receipt, ...(s.types?.receipt || {}) } }
  };
}

// ---------- shared: client accounts ----------
export const iso = d => new Date(d.getTime() - d.getTimezoneOffset() * 6e4).toISOString().slice(0, 10);
export const nice = s => s ? new Date(s + 'T00:00:00').toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' }) : '';
export function docTotal(d) {
  const sub = (d.items || []).reduce((a, it) => a + (+it.qty || 0) * (+it.price || 0), 0);
  return sub + (d.vatOn ? sub * (+d.vatRate || 0) / 100 : 0);
}
export const belongs = (d, c) => d.clientId ? d.clientId === c.id : (d.client?.name || '').trim().toLowerCase() === (c.name || '').trim().toLowerCase();
// account lines for a client: invoices (debit) and receipts (credit). Drafts left out.
// A cancelled invoice/receipt stays on the statement, followed by a reversal line on the day it was cancelled.
export function accountLines(c) {
  const out = [];
  for (const d of ctx.docs) {
    if (!belongs(d, c)) continue;
    const isInv = d.type === 'invoice' && d.status !== 'draft', isRct = d.type === 'receipt';
    if (!isInv && !isRct) continue;
    const amt = docTotal(d);
    const desc = isInv ? (d.items?.[0]?.desc || 'Invoice') + (d.items?.length > 1 ? ' + ' + (d.items.length - 1) + ' more' : '') : 'Payment received' + (d.method ? ' · ' + d.method : '') + (d.ref ? ' · for ' + d.ref : '');
    out.push({ date: d.date, no: d.number, type: d.type, desc, dr: isInv ? amt : 0, cr: isRct ? amt : 0 });
    if (d.status === 'cancelled') out.push({ date: d.cancelledOn || d.date, no: d.number, type: d.type, desc: 'Cancelled' + (d.cancelReason ? ': ' + d.cancelReason : ''), dr: isRct ? amt : 0, cr: isInv ? amt : 0, rev: true });
  }
  return out.sort((a, b) => a.date < b.date ? -1 : a.date > b.date ? 1 : (a.no || '').localeCompare(b.no || '') || (a.rev ? 1 : 0) - (b.rev ? 1 : 0));
}
export function balanceOf(c) { return (+c.opening || 0) + accountLines(c).reduce((a, l) => a + l.dr - l.cr, 0); }
export const emit = name => window.dispatchEvent(new Event('twig:' + name));
