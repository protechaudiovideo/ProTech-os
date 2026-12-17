// Local fake versions of the three distributor sites for Account Balances tests (D-33: tests never reach the real
// Snap AV, Snap One or Origin). Each fake reproduces the structure the readers rely on, taken from the Replit
// app's scrapers: the selectors, text patterns, redirects, the Snap One invoice list with "Show next 10", and the
// Origin payment wizard with its credit memos. Scenarios give the failure variants: wrong password, verification
// code page, changed layout, slow or down site, a session that expires mid-run, and payment outcomes.
// All data is made up. Mounted by the server tests (their own HTTP server) and, for browser tests, by the e2e
// server at /__fake-portals (server/index.ts, NODE_ENV=test only).
import express, { Router, type Request, type Response } from 'express';
import { randomBytes } from 'node:crypto';

export type SiteKey = 'snapav' | 'snapone' | 'origin';
export type Scenario =
  | 'ok' | 'wrong_password' | 'verification' | 'changed' | 'slow' | 'down' | 'expire_midrun'
  /** Snap AV's ADI header (Dec 2026): "Log In" is a span whose dropdown never shows in a headless browser. */
  | 'adi_header'
  /** Snap One (Dec 2026): a Cloudflare check on /profile/ that never clears for the automated browser. */
  | 'bot_wall'
  | 'review_total' | 'review_invoice' | 'review_card'
  | 'pay_blocked' | 'pay_unclear' | 'card_ignored' | 'big';

export const FAKE_LOGIN = { username: 'dealer@protech.test', password: 'fake-portal-pass-1' };

export interface FakeState {
  scenario: Record<SiteKey, Scenario>;
  /** Login form posts received. */
  logins: Record<SiteKey, number>;
  /** Real payment submissions received (the final submit). */
  submissions: Array<{ site: SiteKey; invoices: string[]; card: string; cvvGiven: boolean; memos?: string[] }>;
  /** Wizard "review" steps opened (Origin credit-memo reads and payments). */
  wizardOpened: number;
  /** Image requests that reached the site (images are skipped except on Origin, BAL-011). */
  images: Record<SiteKey, number>;
  slowMs: number;
}

const sessions = new Map<string, { site: SiteKey; hits: number }>();
export const state: FakeState = {
  scenario: { snapav: 'ok', snapone: 'ok', origin: 'ok' },
  logins: { snapav: 0, snapone: 0, origin: 0 },
  submissions: [],
  wizardOpened: 0,
  images: { snapav: 0, snapone: 0, origin: 0 },
  slowMs: 5_000,
};

export function resetFake() {
  state.scenario = { snapav: 'ok', snapone: 'ok', origin: 'ok' };
  state.logins = { snapav: 0, snapone: 0, origin: 0 };
  state.submissions = [];
  state.wizardOpened = 0;
  state.images = { snapav: 0, snapone: 0, origin: 0 };
  state.slowMs = 5_000;
  // Logged-in sessions survive a reset, as a real site's would between runs.
  midrunHits.snapav = midrunHits.snapone = midrunHits.origin = 0;
}

// ------------------------------------------------------------------ helpers

function day(offset: number): Date {
  const d = new Date();
  d.setHours(12, 0, 0, 0);
  d.setDate(d.getDate() + offset);
  return d;
}
/** The 15th of next month (the SOP pay-through date) and the 16th of the month after it (outside it). */
function payThrough(): Date {
  const d = new Date();
  return new Date(d.getFullYear(), d.getMonth() + 1, 15, 12);
}
function beyond(): Date {
  const d = new Date();
  return new Date(d.getFullYear(), d.getMonth() + 2, 16, 12);
}
const mdyy = (d: Date) => `${d.getMonth() + 1}/${d.getDate()}/${String(d.getFullYear()).slice(2)}`;
const mdyyyy = (d: Date) => `${d.getMonth() + 1}/${d.getDate()}/${d.getFullYear()}`;
const monthName = (d: Date) => `${['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'][d.getMonth()]} ${d.getDate()}, ${d.getFullYear()}`;
const money = (cents: number, commas = true) => {
  const s = (Math.abs(cents) / 100).toFixed(2);
  const [w, f] = s.split('.');
  return `${cents < 0 ? '-' : ''}$${commas ? w!.replace(/\B(?=(\d{3})+(?!\d))/g, ',') : w}.${f}`;
};

function cookies(req: Request): Record<string, string> {
  const out: Record<string, string> = {};
  for (const part of (req.headers.cookie ?? '').split(';')) {
    const [k, ...v] = part.trim().split('=');
    if (k) out[k] = decodeURIComponent(v.join('='));
  }
  return out;
}

function sessionOf(req: Request, site: SiteKey): { site: SiteKey; hits: number } | null {
  const token = cookies(req)[`fake_${site}`];
  const s = token ? sessions.get(token) : undefined;
  return s && s.site === site ? s : null;
}

function startSession(res: Response, site: SiteKey, base: string) {
  const token = randomBytes(12).toString('hex');
  sessions.set(token, { site, hits: 0 });
  res.cookie(`fake_${site}`, token, { path: base || '/', httpOnly: true });
}

/** "Session expired mid-run": the second protected page after login asks to log in again (once). */
const midrunHits: Record<SiteKey, number> = { snapav: 0, snapone: 0, origin: 0 };
function protectedHit(req: Request, site: SiteKey): boolean {
  const s = sessionOf(req, site);
  if (!s) return false;
  s.hits++;
  if (state.scenario[site] === 'expire_midrun' && ++midrunHits[site] === 2) {
    midrunHits[site] = 0;
    state.scenario[site] = 'ok';
    for (const [k, v] of sessions) if (v === s) sessions.delete(k);
    return false;
  }
  return true;
}

const page = (title: string, body: string, head = '') =>
  `<!doctype html><html><head><meta charset="utf-8"><title>${title}</title>${head}<style>.hidden{display:none}</style></head><body>${body}</body></html>`;

// ------------------------------------------------------------------ Snap AV

interface SavInvoice { doc: string; po: string; issue: Date; due: Date; cents: number }
function snapavInvoices(): SavInvoice[] {
  const big = state.scenario.snapav === 'big';
  return [
    { doc: '1001', po: 'Smith Theater', issue: day(-40), due: day(-10), cents: 120000 },
    { doc: '1002', po: 'Jones Kitchen', issue: day(-20), due: day(10), cents: 220000 },
    { doc: '1003', po: 'Lake House', issue: day(-2), due: beyond(), cents: 50000 },
    { doc: '1004', po: 'Office Fitout', issue: day(-15), due: payThrough(), cents: big ? 2600000 : 894567 },
  ];
}
const SAV_CARDS = [{ value: 'w-111', text: 'VISA4242' }, { value: 'w-222', text: 'MC5454' }];

function savHeader(base: string, opts: { loggedIn: boolean; error?: string; open?: boolean }) {
  return `<header id="header"><a href="${base}/">Snap AV</a>
    ${opts.loggedIn ? `<a href="${base}/shop/AjaxTermsBalance?catalogId=10010">My Account</a>` : state.scenario.snapav === 'adi_header' ? `<div class="login-holder"><span class="dropdown-text" id="login-drop" style="cursor:pointer">Log In</span></div>` : `<a href="#" id="loginToggle" onclick="document.getElementById('headerLoginDropdown').classList.toggle('hidden');return false;">Log In</a>`}
    <div id="headerLoginDropdown" class="${opts.open ? '' : 'hidden'}">
      ${opts.error ? `<div class="errorMsg">${opts.error}</div>` : ''}
      <form name="HeaderLogon" id="HeaderLogon" method="post" action="${base}/shop/Logon">
        <input type="hidden" name="fromHeader" value="1">
        <input name="logonId" type="text"><input name="logonPassword" type="password">
        <button type="submit">Log In</button>
      </form>
    </div></header>`;
}

function snapav(): Router {
  const r = Router();
  r.use(express.urlencoded({ extended: false }));
  const base = (req: Request) => req.baseUrl;

  r.get('/', (req, res) => {
    const loggedIn = Boolean(sessionOf(req, 'snapav'));
    const err = req.query.err ? 'The logon ID or password you entered is incorrect.' : undefined;
    const banner = cookies(req).OptanonAlertBoxClosed ? '' : `<div id="onetrust-banner-sdk"><button id="onetrust-accept-btn-handler" onclick="document.cookie='OptanonAlertBoxClosed=1;path=/';this.parentNode.remove()">Accept All Cookies</button></div>`;
    res.send(page('Snap AV', `${banner}${savHeader(base(req), { loggedIn, error: err, open: Boolean(err) })}<main><h1>Welcome to Snap AV</h1><img src="${base(req)}/img/logo.png" width="10" height="10" alt="">${loggedIn ? '<p>Hello, dealer</p>' : ''}</main>`));
  });

  // The page the SOP says never to use: its own form always fails here (as Ben's SOP describes the real one).
  r.get('/shop/LogonForm', (req, res) => {
    res.send(page('Logon', `${savHeader(base(req), { loggedIn: false })}<main><form method="post" action="${base(req)}/shop/Logon"><input name="logonId" type="text"><input name="logonPassword" type="password"><button type="submit">Sign In</button></form></main>`));
  });

  r.post('/shop/Logon', (req, res) => {
    state.logins.snapav++;
    const b = req.body as Record<string, string>;
    const ok = b.fromHeader === '1' && b.logonId === FAKE_LOGIN.username && b.logonPassword === FAKE_LOGIN.password && state.scenario.snapav !== 'wrong_password';
    if (!ok) return res.redirect(`${base(req)}/?err=1`);
    if (state.scenario.snapav === 'verification') return res.send(page('Verify', `<main><h1>Verify your identity</h1><p>Enter the verification code we sent to your email.</p><input name="verificationCode" autocomplete="one-time-code"></main>`));
    startSession(res, 'snapav', base(req));
    res.redirect(`${base(req)}/`);
  });

  r.get('/shop/AjaxTermsBalance', (req, res) => {
    if (!protectedHit(req, 'snapav')) return res.redirect(`${base(req)}/shop/LogonForm?krypto=${randomBytes(6).toString('hex')}`);
    const invoices = snapavInvoices();
    const cardOptions = SAV_CARDS.map((c) => `<option value="${c.value}">${c.text}</option>`).join('');
    if (req.query.view === 'review') {
      const docs = String(req.query.docs ?? '').split(',').filter(Boolean);
      const total = invoices.filter((i) => docs.includes(i.doc)).reduce((s, i) => s + i.cents, 0);
      const blocked = state.scenario.snapav === 'pay_blocked' && req.query.after === '1';
      return res.send(page('Review & Select Payment', `${savHeader(base(req), { loggedIn: true })}<main>
        ${blocked ? `<div class="alert">We've already processed a payment for the selected invoices. Please refresh the page.</div>` : ''}
        <h1>Review &amp; Select Payment</h1>
        <form method="post" action="${base(req)}/shop/PayInvoices">
          <input type="hidden" name="docs" value="${state.scenario.snapav === 'review_invoice' ? '1111' : docs.join(',')}">
          <label><input type="radio" name="payType" value="creditCard" checked> Credit Card</label>
          <label><input type="radio" name="payType" value="ach"> ACH</label>
          <select id="termsbalance-cc-dropdown" name="wallet">${state.scenario.snapav === 'review_card' ? cardOptions.replace('VISA4242', 'VISA7777') : cardOptions}</select>
          <input id="card-cvv" name="cvv" type="password">
          <p>Total Payment Due: ${state.scenario.snapav === 'review_total' ? 'unavailable' : money(total)}</p>
          <button id="submit-invoice-payment" type="submit">Submit Payment</button>
        </form></main>`));
    }
    if (state.scenario.snapav === 'changed') {
      return res.send(page('Account', `${savHeader(base(req), { loggedIn: true })}<main><h1>My Account</h1><p>We have a new account page. Coming soon.</p></main>`));
    }
    const rows = invoices
      .map((i) => `<tr><td><input type="checkbox" class="inv" value="${i.doc}" data-cents="${i.cents}"></td><td>Invoice</td><td>IN ${i.doc}</td><td>${i.po}</td><td>${mdyy(i.issue)}</td><td>${mdyy(i.due)}</td><td>${money(i.cents)}</td><td>${money(i.cents)}<div class="detail" style="display:none">Type Invoice Number IN ${i.doc} Purchase Order ${i.po} ${money(i.cents)}</div></td></tr>`)
      .join('');
    res.send(page('Account Balance', `${savHeader(base(req), { loggedIn: true })}<main>
      <p>Total Payment Due: $0.00</p>
      <h2>Account Balance</h2>
      <div class="grid"><div class="labels"><div>Credit Limit</div><div>Balance Due</div><div>Past Due</div><div>Available Limit</div></div>
      <div class="values"><div>$50,000.00</div><div>$12,345.67</div><div>$1,200.00</div><div>$37,654.33</div></div></div>
      <h3>Days Past Due</h3><table><tr><th>Current</th><th>1-30</th><th>Past Due</th></tr><tr><td>$11,145.67</td><td>$1,200.00</td><td>$0.00</td></tr></table>
      <h2>Account Activity</h2>
      <table id="activity"><thead><tr><th></th><th>Type</th><th>Number</th><th>Purchase Order</th><th>Issue Date</th><th>Due Date</th><th>Original Amount</th><th>Remaining Balance</th></tr></thead>
      <tbody>${rows}<tr><td></td><td>Credit Memo</td><td>CM 2001</td><td>Return</td><td>${mdyy(day(-30))}</td><td>${mdyy(day(-30))}</td><td>-$500.00</td><td>-$500.00</td></tr></tbody></table>
      <select id="termsbalance-cc-dropdown">${cardOptions}</select>
      <p id="dyn">Total Payment Due: <span id="dynTotal">$0.00</span></p>
      <button id="continue" disabled>Continue to Payment</button>
      <script>
        const boxes = Array.from(document.querySelectorAll('input.inv'));
        const fmt = (c) => '$' + (c/100).toFixed(2).replace(/\\B(?=(\\d{3})+(?!\\d))/g, ',');
        boxes.forEach((b) => b.addEventListener('change', () => {
          const picked = boxes.filter((x) => x.checked);
          document.getElementById('dynTotal').textContent = fmt(picked.reduce((s, x) => s + Number(x.dataset.cents), 0));
          document.getElementById('continue').disabled = picked.length === 0;
        }));
        document.getElementById('continue').addEventListener('click', () => {
          const docs = boxes.filter((x) => x.checked).map((x) => x.value).join(',');
          location.href = location.pathname + '?catalogId=10010&view=review&docs=' + docs;
        });
      </script></main>`));
  });

  r.post('/shop/PayInvoices', (req, res) => {
    if (!sessionOf(req, 'snapav')) return res.redirect(`${base(req)}/shop/LogonForm`);
    const b = req.body as Record<string, string>;
    state.submissions.push({ site: 'snapav', invoices: String(b.docs ?? '').split(','), card: String(b.wallet ?? ''), cvvGiven: Boolean(b.cvv) });
    if (state.scenario.snapav === 'pay_blocked') return res.redirect(`${base(req)}/shop/AjaxTermsBalance?view=review&after=1&docs=${encodeURIComponent(b.docs ?? '')}`);
    if (state.scenario.snapav === 'pay_unclear') return res.send(page('Account', `${savHeader(base(req), { loggedIn: true })}<main><h1>My Account</h1></main>`));
    res.send(page('Payment', `${savHeader(base(req), { loggedIn: true })}<main><h1>Thank you</h1><p>Your payment was received. Confirmation Number: SAV-778899</p></main>`));
  });
  return r;
}

// ------------------------------------------------------------------ Snap One

interface SoInvoice { inv: string; ref: string; issue: Date; totalCents: number; outCents: number }
export function snapOneInvoices(): SoInvoice[] {
  const rows: SoInvoice[] = [
    { inv: 'INV-3025', ref: 'SO-4025', issue: day(-3), totalCents: 123450, outCents: 123450 },
    { inv: 'INV-3024', ref: 'SO-4024', issue: day(-9), totalCents: 200000, outCents: 50000 }, // partly paid
    { inv: 'INV-3023', ref: 'SO-4023', issue: day(-14), totalCents: 98765, outCents: 98765 },
    { inv: 'INV-3022', ref: 'SO-4022', issue: day(-20), totalCents: 40000, outCents: 0 }, // paid: the app stopped here
  ];
  for (let n = 3021; n >= 3001; n--) {
    const age = 20 + (3022 - n) * 4;
    // An older invoice still unpaid after newer paid ones (A-BAL-07), on the second page of the list.
    const unpaid = n === 3012;
    rows.push({ inv: `INV-${n}`, ref: `SO-${n + 1000}`, issue: day(-age), totalCents: 31000 + n, outCents: unpaid ? 75000 : 0 });
  }
  return rows;
}

function snapone(): Router {
  const r = Router();
  r.use(express.urlencoded({ extended: false }));
  const base = (req: Request) => req.baseUrl;
  const loginPage = (req: Request, error?: string) =>
    page('Sign in | Snap One', `<main><h1>Sign in</h1>${error ? `<div role="alert" class="error">${error}</div>` : ''}<form method="post" action="${base(req)}/profile/login"><input name="email" type="email"><input name="password" type="password"><button type="submit">Sign in</button></form></main>`);

  r.get('/profile/login', (req, res) => res.send(loginPage(req)));
  r.post('/profile/login', (req, res) => {
    state.logins.snapone++;
    const b = req.body as Record<string, string>;
    if (b.email !== FAKE_LOGIN.username || b.password !== FAKE_LOGIN.password || state.scenario.snapone === 'wrong_password') return res.send(loginPage(req, 'Invalid email or password.'));
    if (state.scenario.snapone === 'verification') return res.send(page('Verify', '<main><h1>Check your email</h1><p>A one-time code was sent. Enter the code we sent to continue.</p><input name="otp"></main>'));
    startSession(res, 'snapone', base(req));
    res.redirect(`${base(req)}/profile/`);
  });
  r.get('/profile/', (req, res) => {
    if (state.scenario.snapone === 'bot_wall') return res.send(page('Just a moment...', '<p>Checking your browser before accessing the site.</p>'));
    if (!protectedHit(req, 'snapone')) return res.redirect(`${base(req)}/profile/login`);
    res.send(page('My profile | Snap One', `<main><h1>Dealer dashboard</h1><nav><a href="${base(req)}/profile/orders/">My orders</a> <a href="${base(req)}/profile/invoices/">My invoices</a></nav></main>`));
  });
  r.get('/profile/invoices/', (req, res) => {
    if (!protectedHit(req, 'snapone')) return res.redirect(`${base(req)}/profile/login`);
    // Opened directly (no click from the profile page): a bot check that never clears.
    if (!String(req.headers.referer ?? '').includes('/profile/')) return res.send(page('Just a moment...', '<p>Checking your browser before accessing the site.</p>'));
    if (state.scenario.snapone === 'changed') return res.send(page('Invoices', '<main><h1>Billing</h1><p>Your billing documents have moved.</p></main>'));
    const rows = snapOneInvoices()
      .map((i, n) => `<div class="row${n >= 10 ? ' hidden' : ''}" data-n="${n}">${i.inv} Lutron ${i.ref} ${mdyyyy(i.issue)} ProTech Audio &amp; Video <span>${money(i.totalCents)}</span> <span class="raw">${money(i.totalCents, false)}</span> <span>${money(i.outCents)}</span> <span class="raw">${money(i.outCents, false)}</span> <a href="#">View details</a></div>`)
      .join('\n');
    res.send(page('My invoices | Snap One', `<main><h1>My invoices</h1><div class="head">Invoice | Date | Total | Outst. total</div><div id="rows">${rows}</div>
      <button id="more" onclick="(function(){const hidden=[...document.querySelectorAll('.row.hidden')];hidden.slice(0,10).forEach(r=>r.classList.remove('hidden'));if(hidden.length<=10)document.getElementById('more').remove();})()">Show next 10</button></main>`));
  });
  return r;
}

// ------------------------------------------------------------------ Origin

interface OaInvoice { id: string; tranid: string; date: Date; due: Date; cents: number }
function originInvoices(): OaInvoice[] {
  return [
    { id: 'ns-1', tranid: '5001', date: day(-35), due: day(-5), cents: 100000 },
    { id: 'ns-2', tranid: '5002', date: day(-18), due: day(12), cents: 250000 },
    { id: 'ns-3', tranid: '5003', date: day(-1), due: beyond(), cents: 80000 },
    { id: 'ns-4', tranid: '5004', date: day(-1), due: beyond(), cents: 12000 },
  ];
}
const OA_MEMOS = [
  { tranid: '70001', original: 50000, remaining: 30000, appliesTo: '5001' },
  { tranid: '70002', original: 15000, remaining: 15000, appliesTo: '5002' },
  { tranid: '70003', original: 20000, remaining: 20000, appliesTo: '5004' },
];
const OA_CARDS = [{ id: 'c-1', brand: 'VISA', last4: '4242', isDefault: true }, { id: 'c-2', brand: 'MC', last4: '5454', isDefault: false }];

function originSpa(base: string) {
  const data = {
    invoices: originInvoices().map((i) => ({ ...i, date: mdyyyy(i.date), due: monthName(i.due) })),
    memos: OA_MEMOS,
    cards: OA_CARDS,
    changeReviewTotal: state.scenario.origin === 'review_total',
    cardIgnored: state.scenario.origin === 'card_ignored',
    changed: state.scenario.origin === 'changed',
    payUrl: `${base}/oa-checkout/pay`,
  };
  return page('My Account', `<img src="${base}/img/logo.png" width="10" height="10" alt=""><div id="app">Loading…</div><script>
  const D = ${JSON.stringify(data)};
  const fmt = (c) => '$' + (c/100).toFixed(2).replace(/\\B(?=(\\d{3})+(?!\\d))/g, ',');
  let selected = [];
  const app = document.getElementById('app');
  function render() {
    const h = location.hash;
    if (h === '#balance' || h === '') {
      if (D.changed) { app.innerHTML = '<h1>My Account</h1><p>Our dealer area is being upgraded.</p>'; return; }
      app.innerHTML = '<h1>Account Balance</h1><p>Available Items: 42</p><div class="balance"><div>Outstanding Balance</div><div>$3,850.00</div><div>Credit Limit</div><div>$25,000.00</div><div>Available Credit</div><div>$21,150.00</div></div>';
      return;
    }
    if (h === '#/invoices') {
      selected = [];
      app.innerHTML = '<h1>Open Invoices</h1><table><tbody>' + D.invoices.map((i) =>
        '<tr class="recordviews-selectable-row" data-id="' + i.id + '"><td><input type="checkbox" class="recordviews-selectable-checkbox" value="' + i.id + '"></td>' +
        '<td><span class="tranid">' + i.tranid + '</span></td>' +
        '<td><span class="recordviews-selectable-label">Date</span><span class="recordviews-selectable-value">' + i.date + '</span></td>' +
        '<td><span class="recordviews-selectable-label">Due Date</span><span class="recordviews-selectable-value">' + i.due + '</span></td>' +
        '<td class="recordviews-selectable-td-amount"><span class="recordviews-selectable-label">Amount</span><span class="recordviews-selectable-value">' + fmt(i.cents) + '</span></td></tr>').join('') +
        '</tbody></table><a class="invoice-open-list-button-payment" data-type="make-a-payment" href="#make-a-payment" style="display:none">Make a Payment</a>';
      app.querySelectorAll('input.recordviews-selectable-checkbox').forEach((b) => b.addEventListener('change', () => {
        selected = Array.from(app.querySelectorAll('input.recordviews-selectable-checkbox')).filter((x) => x.checked).map((x) => D.invoices.find((i) => i.id === x.value));
        app.querySelector('a.invoice-open-list-button-payment').style.display = selected.length ? 'inline' : 'none';
      }));
      return;
    }
    if (h === '#make-a-payment') {
      if (!selected.length) { location.hash = '#/invoices'; return; }
      app.innerHTML = '<h1>Make a Payment</h1><ul>' + selected.map((i) => '<li>Invoice ' + i.tranid + ' ' + fmt(i.cents) + '</li>').join('') + '</ul><button class="payment-wizard-step-button-continue" disabled>Continue</button>';
      setTimeout(() => { const b = app.querySelector('button'); b.disabled = false; b.onclick = () => { location.hash = '#review-payment'; }; }, 200);
      return;
    }
    if (h === '#review-payment') {
      fetch(D.payUrl.replace('/pay', '/wizard-opened'), { method: 'POST' });
      const total = selected.reduce((s, i) => s + i.cents, 0);
      const memos = D.memos.filter((m) => selected.some((i) => i.tranid === m.appliesTo));
      let left = total; const applied = memos.map((m) => { const a = Math.min(m.remaining, left); left -= a; return { ...m, amount: a }; });
      const credits = '<article class="PaymentWizard.Module.CreditTransaction" style="display:none"></article>' +
        '<article class="PaymentWizard.Module.CreditTransaction" id="credits"><table><tbody>' + applied.map((m) =>
          '<tr class="recordviews-selectable-row" data-action="transaction"><td><input type="checkbox" class="recordviews-selectable-checkbox" checked></td>' +
          '<td><p class="recordviews-selectable-title">Credit Memo#' + m.tranid + '</p></td>' +
          '<td data-name="original-amount"><span class="recordviews-selectable-value">' + fmt(m.original) + '</span></td>' +
          '<td data-name="remaining-amount"><span class="recordviews-selectable-value">' + fmt(m.remaining) + '</span></td>' +
          '<td data-name="amount"><span class="recordviews-selectable-value">' + fmt(m.amount) + '</span></td></tr>').join('') + '</tbody></table></article>';
      const cards = left > 0 ? '<article class="PaymentWizard.Module.PaymentMethod.Selector" id="pm"><a class="order-wizard-paymentmethod-selector-module-button" value="creditcard">Credit / Debit Card</a>' +
        D.cards.map((c) => '<a class="paymentinstrument-creditcard-selector" data-action="select" data-id="' + c.id + '"><input type="radio" name="cards-options" value="' + c.id + '"' + (c.isDefault ? ' checked' : '') + '> ' + c.brand + ' ending in ' + c.last4 + '</a>').join('') +
        '<input id="ccsecuritycode" type="password"></article>' : '';
      app.innerHTML = '<h1>Review Payment</h1>' + credits + cards + '<div class="summary"><p>Payment Total ' + fmt(D.changeReviewTotal ? left + 1 : left) + '</p></div><button class="payment-wizard-step-button-continue" data-action="submit-step">Submit</button>';
      setTimeout(() => { document.getElementById('credits').className += ' module-rendered'; const pm = document.getElementById('pm'); if (pm) pm.className += ' module-rendered'; }, 250);
      app.querySelectorAll('a.paymentinstrument-creditcard-selector').forEach((a) => a.addEventListener('click', (e) => {
        e.preventDefault();
        if (D.cardIgnored) return;
        a.querySelector('input').checked = true;
      }));
      app.querySelector('button[data-action="submit-step"]').addEventListener('click', async () => {
        const card = (app.querySelector('input[name="cards-options"]:checked') || {}).value || '';
        const cvv = (document.getElementById('ccsecuritycode') || {}).value || '';
        const res = await fetch(D.payUrl, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ invoices: selected.map((i) => i.tranid), card, cvvGiven: Boolean(cvv), memos: Array.from(document.querySelectorAll('#credits input:checked')).map((x) => x.closest('tr').querySelector('.recordviews-selectable-title').textContent.split('#')[1]) }) });
        const out = await res.json();
        location.hash = '#confirmation';
        app.innerHTML = out.message;
      });
      return;
    }
    if (h === '#creditcards') {
      const one = (c) => '<div class="paymentinstrument-creditcard" data-id="' + c.id + '"><img class="paymentinstrument-creditcard-header-icon" alt="' + c.brand + '"><p class="paymentinstrument-creditcard-number">Ending in ' + c.last4 + '</p><p>Expires in 09/2031</p>' + (c.isDefault ? '<p class="paymentinstrument-creditcard-default">Default</p>' : '') + '</div>';
      app.innerHTML = '<h1>Credit Cards</h1>' + D.cards.slice().reverse().map(one).join('') + one(D.cards[0]);
      return;
    }
  }
  window.addEventListener('hashchange', () => setTimeout(render, 150));
  setTimeout(render, 300);
  </script>`);
}

function origin(): Router {
  const r = Router();
  r.use(express.urlencoded({ extended: false }));
  r.use(express.json());
  const base = (req: Request) => req.baseUrl;
  const loginPage = (req: Request, error?: string) =>
    page('Dealer Login', `<main><h1>Dealer Login</h1>${error ? `<div class="error">${error}</div>` : ''}<form method="post" action="${base(req)}/dealer-login/"><input name="email" type="text"><input name="password" type="password"><button type="submit">Sign In</button></form></main>`);

  r.get('/dealer-login/', (req, res) => res.send(loginPage(req)));
  r.post('/dealer-login/', (req, res) => {
    state.logins.origin++;
    const b = req.body as Record<string, string>;
    if (b.email !== FAKE_LOGIN.username || b.password !== FAKE_LOGIN.password || state.scenario.origin === 'wrong_password') return res.send(loginPage(req, 'Invalid login or password.'));
    if (state.scenario.origin === 'verification') return res.send(page('Security check', '<main><h1>Security check</h1><div class="g-recaptcha" style="width:300px;height:80px">captcha</div></main>'));
    startSession(res, 'origin', base(req));
    res.redirect(`${base(req)}/oa-checkout/my_account.ssp?fragment=balance`);
  });
  r.get('/oa-checkout/checkout.ssp', (req, res) => res.send(page('Login', '<main><h2>Returning customer</h2><input id="login-email" name="login_email"><input type="password" name="login_password"></main>')));
  r.get('/oa-checkout/my_account.ssp', (req, res) => {
    if (!protectedHit(req, 'origin')) return res.redirect(`${base(req)}/oa-checkout/checkout.ssp?is=login`);
    res.send(originSpa(base(req)));
  });
  r.post('/oa-checkout/wizard-opened', (_req, res) => {
    state.wizardOpened++;
    res.json({ ok: true });
  });
  r.post('/oa-checkout/pay', (req, res) => {
    if (!sessionOf(req, 'origin')) return res.status(401).json({ message: 'Please log in.' });
    const b = req.body as { invoices: string[]; card: string; cvvGiven: boolean; memos: string[] };
    state.submissions.push({ site: 'origin', invoices: b.invoices, card: b.card, cvvGiven: b.cvvGiven, memos: b.memos });
    if (state.scenario.origin === 'pay_unclear') return res.json({ message: '<h1>Account</h1>' });
    res.json({ message: '<h1>Thank you!</h1><p>Your payment has been received. Confirmation # OA-424242</p>' });
  });
  return r;
}

// ------------------------------------------------------------------ router

export function fakePortalsRouter(): Router {
  const r = Router();
  r.use(express.json());
  // Test control (used by the browser tests through the e2e server).
  r.post('/__control', (req, res) => {
    const b = req.body as { reset?: boolean; site?: SiteKey; scenario?: Scenario };
    if (b.reset) resetFake();
    if (b.site && b.scenario) state.scenario[b.site] = b.scenario;
    res.json({ ok: true, state: { scenario: state.scenario, logins: state.logins, submissions: state.submissions } });
  });
  r.get('/__state', (_req, res) => res.json({ scenario: state.scenario, logins: state.logins, submissions: state.submissions, wizardOpened: state.wizardOpened }));
  // Failure variants that apply to a whole site.
  r.use('/:site', (req, res, next) => {
    const site = req.params.site as SiteKey;
    const sc = state.scenario[site];
    if (sc === 'down') return void res.status(503).send(page('Service Unavailable', '<h1>Service Unavailable</h1>'));
    if (sc === 'slow') return void setTimeout(next, state.slowMs);
    next();
  });
  r.get('/:site/img/logo.png', (req, res) => {
    state.images[req.params.site as SiteKey]++;
    res.type('image/png').send(Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=', 'base64'));
  });
  r.use('/snapav', snapav());
  r.use('/snapone', snapone());
  r.use('/origin', origin());
  return r;
}
