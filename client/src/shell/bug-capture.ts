// Capture only the current app viewport. Never request access to the desktop or
// send a draft to the server. The raw canvas stays in the reporter's browser.
const privateFields = '[data-testid="quick-messages"],input,textarea,select,[contenteditable],[data-private],[data-sensitive],[data-bug-mask],iframe,video,[data-testid="text-user-name"]';
const secrets = '[data-testid="quick-messages"],[data-testid^="link-job-"],[data-testid^="media-row-"],[data-testid^="group-job-"],[data-testid^="group-unlinked-"],[data-testid^="card-project-"],a[href^="/jobs/"],a[href^="/customers/"],input[type="password"],[autocomplete="one-time-code"],[autocomplete^="cc-"],[data-private],[data-sensitive],iframe,video';

export function reportPath() {
  // Drop queries, fragments, IDs and arbitrary slugs. Keep known static paths.
  const safe = /^(?:admin|feedback|list|icons|apps|layout|plans|rack-builder|racks|media-boxes|projects|jobs|proposals|photos|balances|accounting|payments|invoices|finance|inbox|messages|settings|design|inventory|protrack|timeclock|purchasing|onboarding|notifications|activity|today|account|files|customers|crm|support|calculator|origin|kgear|service|users|health|roles|integrations|tokens|reports|create|edit|new|catalog|products|quote|orders|items|overview|security|estimates|engineering|scheduling|conduit|drive|connect)$/;
  return location.pathname.split('/').map(part => !part || safe.test(part) ? part : 'record').join('/').slice(0, 300);
}

function visible(node: Element) {
  const r = node.getBoundingClientRect();
  return r.width > 0 && r.height > 0 && r.left < innerWidth && r.top < innerHeight && r.bottom > 0 && r.right > 0;
}

// PDF pages are blob-backed images nested inside an SVG. Serialized SVGs
// cannot reference another blob. Inline only the local page being viewed.
async function inlinePlan() {
  const href = document.querySelector<SVGImageElement>('[data-testid="plan-canvas"] image[href^="blob:"]')?.getAttribute('href');
  if (!href || !href.startsWith('blob:' + location.origin + '/')) return;
  const page = new Image();
  page.src = href;
  await page.decode();
  const scale = Math.min(1, 2400 / Math.max(page.naturalWidth, page.naturalHeight));
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(page.naturalWidth * scale));
  canvas.height = Math.max(1, Math.round(page.naturalHeight * scale));
  try {
    canvas.getContext('2d')!.drawImage(page, 0, 0, canvas.width, canvas.height);
    return canvas.toDataURL();
  } finally {
    canvas.width = canvas.height = 0;
  }
}

export type Area = { x: number; y: number; width: number; height: number };

export async function captureViewport(width: number, height: number) {
  const [module, plan] = await Promise.all([import('html2canvas-pro'), inlinePlan()]);
  const masked = Array.from(document.querySelectorAll(privateFields)).filter(visible).map(el => el.getBoundingClientRect());
  const privatePage = Array.from(document.querySelectorAll(secrets)).some(visible);
  const canvas = await module.default(document.documentElement, {
    width, height, scale: Math.min(devicePixelRatio, 2, 2048 / Math.max(width, height)),
    x: scrollX, y: scrollY, scrollX, scrollY, windowWidth: width, windowHeight: height,
    imageTimeout: 3000, signal: AbortSignal.timeout(8000), logging: false, allowTaint: false, useCORS: false,
    ignoreElements: el => el.matches('iframe,video,[data-bug-skip]'),
    onclone: doc => {
      for (const el of doc.querySelectorAll<HTMLElement>(privateFields)) {
        el.style.setProperty('visibility', 'hidden', 'important');
        if (el.matches('input,textarea')) (el as HTMLInputElement).value = '';
      }
      if (plan) doc.querySelector('[data-testid="plan-canvas"] image[href^="blob:"]')?.setAttribute('href', plan);
    },
  });
  const ctx = canvas.getContext('2d');
  if (!ctx || !canvas.width || !canvas.height) throw new Error('Capture unavailable');
  ctx.save();
  ctx.scale(canvas.width / width, canvas.height / height);
  ctx.fillStyle = '#30343a';
  for (const rect of masked) ctx.fillRect(rect.left, rect.top, rect.width, rect.height);
  ctx.restore();
  return { canvas, privatePage };
}

export function paintPreview(dest: HTMLCanvasElement, src: HTMLCanvasElement, marks: Area[]) {
  dest.width = src.width;
  dest.height = src.height;
  const ctx = dest.getContext('2d')!;
  ctx.drawImage(src, 0, 0);
  ctx.fillStyle = '#16191d';
  for (const mark of marks) ctx.fillRect(mark.x, mark.y, mark.width, mark.height);
}

// Flatten redactions into the sole attachment. No original, markup or history
// leaves the page. Bound the JSON payload as well as the decoded image size.
export function attachment(canvas: HTMLCanvasElement) {
  for (const quality of [0.9, 0.75, 0.55, 0.35]) {
    const url = canvas.toDataURL('image/jpeg', quality);
    if (url.startsWith('data:image/jpeg;base64,') && url.length < 2_600_000) return url;
  }
  throw new Error('Remove the screenshot and try again.');
}
