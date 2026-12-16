// The headless browser the distributor readers drive (D-33: on Vercel, as ProTech OS jobs).
//
// Engine: puppeteer-core with Chromium from @sparticuz/chromium on Vercel, the same pair Sign's Word → PDF uses
// (server/sign/docx.ts), already shipped and proven in this Vercel function; elsewhere CHROMIUM_PATH /
// PW_CHROMIUM_PATH or Playwright's Chromium (a dev dependency). Both packages are loaded only when a run starts,
// so a browser problem can only break that run, never the server (see server/platform/pdf-parse.ts for why).
//
// The Replit app's anti-bot choices are kept (BAL-010): a desktop Chrome user agent that matches the real engine,
// 1366×900, en-US, New York time zone, navigator.webdriver hidden (the app used playwright-extra's stealth plugin;
// its main patches are applied here directly), images and video skipped except on Origin (BAL-011), and
// human-like pauses. Pages are waited for by element or network idle, not fixed sleeps.
import type { Browser, BrowserContext, CookieData, ElementHandle, HTTPRequest, Page } from 'puppeteer-core';
import type { SiteId } from '@shared/balances/types';
import { SITES, siteBaseUrl, timeScale } from './config';
import { ReaderError, SessionExpired, redact } from './errors';

export interface SavedSession {
  cookies: CookieData[];
  /** localStorage per origin */
  storage: Record<string, Record<string, string>>;
}

// Chromium is unpacked once per server instance. Two runs started together (Refresh all) used to unpack it at the
// same time, and the second launch failed with "spawn ETXTBSY" (the file was still being written). One shared
// promise means it is unpacked once, and every run waits for it.
let resolved: Promise<{ executablePath: string; args: string[] }> | null = null;
function browserPath(): Promise<{ executablePath: string; args: string[] }> {
  resolved ??= findBrowser().catch((err: unknown) => {
    resolved = null;
    throw err;
  });
  return resolved;
}

async function findBrowser(): Promise<{ executablePath: string; args: string[] }> {
  const local = process.env.CHROMIUM_PATH ?? process.env.PW_CHROMIUM_PATH;
  if (local) return { executablePath: local, args: ['--no-sandbox'] };
  if (process.env.VERCEL) {
    const chromium = (await import('@sparticuz/chromium')).default;
    return { executablePath: await chromium.executablePath(), args: chromium.args };
  }
  const devOnly = 'playwright'; // a variable, so the bundler never packs this test-only package
  const { chromium } = (await import(devOnly)) as typeof import('playwright');
  return { executablePath: chromium.executablePath(), args: ['--no-sandbox'] };
}

export async function launchBrowser(): Promise<Browser> {
  const puppeteer = (await import('puppeteer-core')).default;
  const { executablePath, args } = await browserPath();
  const launch = () =>
    puppeteer.launch({
      executablePath,
      headless: true,
      args: [...args, '--disable-blink-features=AutomationControlled', '--lang=en-US', '--window-size=1366,900'],
      defaultViewport: { width: 1366, height: 900 },
    });
  // A binary another process is still closing can refuse to start for a moment ("text file busy"): try again.
  for (let attempt = 1; ; attempt++) {
    try {
      return await launch();
    } catch (err) {
      if (attempt >= 3 || !/ETXTBSY/.test(err instanceof Error ? err.message : String(err))) throw err;
      await new Promise((r) => setTimeout(r, 1_000 * attempt));
    }
  }
}

/** Hides the usual headless tells (what puppeteer-extra-plugin-stealth did for the Replit app). */
function stealthScript() {
  const nav = Navigator.prototype as unknown as Record<string, unknown>;
  Object.defineProperty(nav, 'webdriver', { get: () => false, configurable: true });
  Object.defineProperty(nav, 'languages', { get: () => ['en-US', 'en'], configurable: true });
  Object.defineProperty(nav, 'plugins', { get: () => [1, 2, 3, 4, 5], configurable: true });
  const w = window as unknown as { chrome?: unknown };
  if (!w.chrome) w.chrome = { runtime: {}, app: { isInstalled: false } };
  const perms = navigator.permissions as unknown as { query?: (p: { name: string }) => Promise<unknown> } | undefined;
  if (perms?.query) {
    const original = perms.query.bind(perms);
    perms.query = (p) => (p.name === 'notifications' ? Promise.resolve({ state: Notification.permission }) : original(p));
  }
}

export interface PortalOptions {
  site: SiteId;
  session: SavedSession | null;
  log: (msg: string) => void;
}

/** One site's isolated browser context plus the helpers the readers and payment drivers use. */
export class Portal {
  readonly site: SiteId;
  readonly base: string;
  readonly scale = timeScale();
  page!: Page;
  context!: BrowserContext;
  currentStep = 'start';
  private log: (msg: string) => void;

  private constructor(site: SiteId, log: (msg: string) => void) {
    this.site = site;
    this.base = siteBaseUrl(site);
    this.log = log;
  }

  static async open(browser: Browser, opts: PortalOptions): Promise<Portal> {
    const p = new Portal(opts.site, opts.log);
    p.context = await browser.createBrowserContext();
    p.page = await p.context.newPage();
    const major = /\/(\d+)\./.exec(await browser.version())?.[1] ?? '140';
    await p.page.setUserAgent({
      userAgent: `Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${major}.0.0.0 Safari/537.36`,
      userAgentMetadata: {
        brands: [{ brand: 'Chromium', version: major }, { brand: 'Google Chrome', version: major }, { brand: 'Not?A_Brand', version: '99' }],
        fullVersion: `${major}.0.0.0`, platform: 'Windows', platformVersion: '10.0.0', architecture: 'x86', model: '', mobile: false,
      },
    });
    await p.page.setViewport({ width: 1366, height: 900 });
    await p.page.emulateTimezone('America/New_York');
    await p.page.setExtraHTTPHeaders({ 'Accept-Language': 'en-US,en;q=0.9' });
    // Functions handed to the page are serialised; a bundler that keeps function names (tsx, esbuild keepNames)
    // wraps them in a __name() helper that only exists on the server. Give the page a harmless one.
    await p.page.evaluateOnNewDocument('globalThis.__name = globalThis.__name || function (f) { return f; };');
    await p.page.evaluateOnNewDocument(stealthScript);
    p.page.setDefaultNavigationTimeout(45_000 * p.scale);
    p.page.setDefaultTimeout(45_000 * p.scale);
    if (SITES[opts.site].blockHeavyResources) {
      await p.page.setRequestInterception(true);
      p.page.on('request', (req: HTTPRequest) => {
        if (req.isInterceptResolutionHandled()) return;
        const type = req.resourceType();
        if (type === 'image' || type === 'media') void req.abort().catch(() => undefined);
        else void req.continue().catch(() => undefined);
      });
    }
    if (opts.session) await p.restore(opts.session);
    return p;
  }

  private async restore(session: SavedSession) {
    if (session.cookies.length) await this.context.setCookie(...session.cookies);
    if (Object.keys(session.storage).length) {
      await this.page.evaluateOnNewDocument((all: Record<string, Record<string, string>>) => {
        const items = all[location.origin];
        if (!items) return;
        try {
          for (const [k, v] of Object.entries(items)) if (localStorage.getItem(k) === null) localStorage.setItem(k, v);
        } catch {
          /* storage blocked */
        }
      }, session.storage);
    }
  }

  /** The browser session to save for next time (cookies and this origin's local storage). */
  async capture(previous: SavedSession | null): Promise<SavedSession> {
    const cookies = (await this.context.cookies()).map((c) => {
      const { name, value, domain, path, expires, httpOnly, secure, sameSite } = c;
      return { name, value, domain, path, expires, httpOnly, secure, sameSite } as CookieData;
    });
    const storage = { ...(previous?.storage ?? {}) };
    try {
      const here = await this.page.evaluate(() => {
        const out: Record<string, string> = {};
        for (let i = 0; i < localStorage.length; i++) {
          const k = localStorage.key(i)!;
          out[k] = localStorage.getItem(k) ?? '';
        }
        return { origin: location.origin, items: out };
      });
      if (here.origin && here.origin !== 'null') storage[here.origin] = here.items;
    } catch {
      /* page gone */
    }
    return { cookies, storage };
  }

  async close() {
    await this.context.close().catch(() => undefined);
  }

  step(name: string) {
    this.currentStep = name;
    this.log(`step: ${name}`);
  }

  url(path: string) {
    return `${this.base}${path}`;
  }

  /** Path and hash of the current page, without the query string (it can hold session tokens). */
  urlPath(): string {
    try {
      const u = new URL(this.page.url());
      const prefix = new URL(this.base).pathname.replace(/\/$/, '');
      const path = prefix && u.pathname.startsWith(prefix) ? u.pathname.slice(prefix.length) || '/' : u.pathname;
      return `${path}${u.hash}`;
    } catch {
      return '';
    }
  }

  /** Opens a page of the site. A 5xx answer or a network failure is "site unavailable". */
  async goto(path: string, waitUntil: 'domcontentloaded' | 'load' | 'networkidle2' = 'domcontentloaded') {
    const res = await this.page.goto(this.url(path), { waitUntil }).catch((err: unknown) => {
      const msg = err instanceof Error ? err.message : String(err);
      if (/timeout/i.test(msg)) throw new ReaderError('site_unavailable', `The site did not load ${path.split('?')[0]} in time.`);
      if (/net::ERR_ABORTED/.test(msg)) return null; // a navigation replaced by a redirect or a hash change
      throw err;
    });
    if (res && res.status() >= 500) throw new ReaderError('site_unavailable', `The site answered ${res.status()} for ${path.split('?')[0]}.`);
    await this.challengeCleared();
    return res;
  }

  /** Waits for the network to go quiet (no fixed sleeps). */
  async settle(timeoutMs = 10_000) {
    await this.page.waitForNetworkIdle({ idleTime: 400 * this.scale, timeout: timeoutMs * this.scale }).catch(() => undefined);
  }

  /** A human-like pause (scaled down in tests). */
  async pause(minMs: number, maxMs: number) {
    const ms = (minMs + Math.random() * (maxMs - minMs)) * this.scale;
    await new Promise((r) => setTimeout(r, ms));
  }

  /** The first VISIBLE element matching the selector (pages here keep hidden copies of their forms). */
  async firstVisible(selector: string, timeoutMs = 1_500): Promise<ElementHandle<Element> | null> {
    try {
      const handle = await this.page.waitForFunction(
        (sel: string) => {
          for (const el of Array.from(document.querySelectorAll(sel))) {
            const h = el as HTMLElement;
            const r = h.getBoundingClientRect();
            const cs = getComputedStyle(h);
            if (r.width > 0 && r.height > 0 && cs.visibility !== 'hidden' && cs.display !== 'none' && cs.opacity !== '0') return el;
          }
          return null;
        },
        { timeout: Math.max(50, timeoutMs * this.scale), polling: 150 },
        selector,
      );
      return handle.asElement() as ElementHandle<Element> | null;
    } catch {
      return null;
    }
  }

  async isVisible(selector: string, timeoutMs = 1_500) {
    const el = await this.firstVisible(selector, timeoutMs);
    if (el) await el.dispose();
    return Boolean(el);
  }

  /** Like firstVisible, but a missing element means the page changed. */
  async need(selector: string, timeoutMs = 30_000, what?: string): Promise<ElementHandle<Element>> {
    const el = await this.firstVisible(selector, timeoutMs);
    if (!el) {
      await this.checkLoginForm();
      throw new ReaderError('page_changed', `Expected ${what ?? 'element'} was not found.`, selector);
    }
    return el;
  }

  /** The first visible element (of the given tags) whose own text matches. */
  async byText(tags: string, text: RegExp, timeoutMs = 1_500): Promise<ElementHandle<Element> | null> {
    try {
      const handle = await this.page.waitForFunction(
        (sel: string, src: string, flags: string) => {
          const re = new RegExp(src, flags);
          for (const el of Array.from(document.querySelectorAll(sel))) {
            const h = el as HTMLElement;
            const r = h.getBoundingClientRect();
            const label = (h.innerText || (h as HTMLInputElement).value || h.getAttribute('aria-label') || '').replace(/\s+/g, ' ').trim();
            if (r.width > 0 && r.height > 0 && getComputedStyle(h).visibility !== 'hidden' && re.test(label)) return el;
          }
          return null;
        },
        { timeout: Math.max(50, timeoutMs * this.scale), polling: 150 },
        tags,
        text.source,
        text.flags,
      );
      return handle.asElement() as ElementHandle<Element> | null;
    } catch {
      return null;
    }
  }

  /** Types into a field like a person (click, then keystrokes with small gaps). */
  async typeInto(el: ElementHandle<Element>, value: string, slow = false) {
    await el.click({ count: 3 }).catch(() => el.focus());
    await el.evaluate((e) => {
      (e as HTMLInputElement).value = '';
    });
    await (el as ElementHandle<HTMLInputElement>).type(value, { delay: (slow ? 80 + Math.random() * 80 : 20 + Math.random() * 30) * this.scale });
  }

  /** Body text with runs of whitespace collapsed. */
  async text(): Promise<string> {
    const t = await this.page.evaluate(() => document.body?.innerText ?? '').catch(() => '');
    return t.replace(/\s+/g, ' ');
  }

  async waitForText(re: RegExp, timeoutMs = 30_000): Promise<boolean> {
    try {
      await this.page.waitForFunction((src: string, flags: string) => new RegExp(src, flags).test(document.body?.innerText ?? ''), { timeout: timeoutMs * this.scale, polling: 250 }, re.source, re.flags);
      return true;
    } catch {
      return false;
    }
  }

  /** OneTrust cookie banner (Snap AV, Snap One). */
  async dismissCookieBanner() {
    const accept = await this.firstVisible('#onetrust-accept-btn-handler', 1_500);
    if (accept) {
      await accept.click().catch(() => undefined);
      await this.pause(200, 400);
    }
  }

  /** A Cloudflare-style "Just a moment…" page usually clears by itself in a few seconds; wait for it. */
  async challengeCleared(timeoutMs = 15_000) {
    const isChallenge = async () => {
      const title = await this.page.title().catch(() => '');
      return /just a moment|attention required|checking your browser/i.test(title);
    };
    if (!(await isChallenge())) return;
    this.log('bot check page shown; waiting for it to clear');
    const deadline = Date.now() + timeoutMs * this.scale;
    while (Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 500 * this.scale));
      if (!(await isChallenge())) return;
    }
    await this.checkVerification();
    // A bot wall that does not clear is not "temporarily down": retrying only hits it again. It is reported like a
    // verification page, so automatic runs pause and Ben is told (Snap One, Dec 2026).
    throw new ReaderError('verification_needed', 'The site\'s bot check (Cloudflare) did not clear: it is blocking the automated browser.');
  }

  /** Verification code, two-factor or captcha page: stop, don't retry (D-33). */
  async checkVerification() {
    const found = await this.page
      .evaluate(() => {
        const sel = 'iframe[src*="recaptcha"], iframe[src*="hcaptcha"], iframe[src*="challenges.cloudflare.com"], .g-recaptcha, .h-captcha, .cf-turnstile, input[autocomplete="one-time-code"], input[name*="otp" i], input[name*="verificationcode" i], input[id*="verification" i]';
        const visible = Array.from(document.querySelectorAll(sel)).some((el) => {
          const r = (el as HTMLElement).getBoundingClientRect();
          return r.width > 0 && r.height > 0;
        });
        const text = (document.body?.innerText ?? '').replace(/\s+/g, ' ');
        const words = /verification code|verify your (identity|account|email|device)|one[- ]time (passcode|password|code)|two[- ](factor|step)|multi[- ]factor|enter the code (we|that)|code (was|has been) sent|are you (a )?human|verify you are human|i'?m not a robot|complete the (captcha|security check)/i.test(text);
        return visible || words;
      })
      .catch(() => false);
    if (found) throw new ReaderError('verification_needed', 'The site asked for a verification code or a human check.');
  }

  /** Called when an expected element is missing: if the login form is back, the session expired mid-run. */
  async checkLoginForm() {
    const loginShown = await this.isVisible('input[type="password"]', 300);
    if (loginShown) throw new SessionExpired(this.currentStep);
  }

  /** Short text of the visible error message near a login form (redacted). */
  async loginErrorText(): Promise<string> {
    const t = await this.page
      .evaluate(() => {
        const sel = '.error, .errorMsg, .errorMessage, .alert-danger, .alert-error, [role="alert"], [class*="error" i], [class*="invalid" i]';
        for (const el of Array.from(document.querySelectorAll(sel))) {
          const h = el as HTMLElement;
          const r = h.getBoundingClientRect();
          const text = (h.innerText || '').replace(/\s+/g, ' ').trim();
          if (r.width > 0 && r.height > 0 && text.length > 3) return text;
        }
        return '';
      })
      .catch(() => '');
    return redact(t).slice(0, 160);
  }

  async screenshot(): Promise<Buffer | null> {
    try {
      return Buffer.from(await this.page.screenshot({ type: 'png' }));
    } catch {
      return null;
    }
  }
}
