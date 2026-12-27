import { expect, test, type Page } from '@playwright/test';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import path from 'node:path';
import { mkdir, writeFile } from 'node:fs/promises';
import { PDFDocument } from 'pdf-lib';
import pg from 'pg';
import { E2E_DB } from '../../playwright.config';

// A $500 invoice paid by card ($15 fee), then $100 returned. The original portal mirror
// still has the full charge and a stale paid flag. No repair write should be needed.
async function partialRefund() {
  const client = new pg.Client({ connectionString: E2E_DB });
  const token = randomBytes(32).toString('base64url');
  const number = 'INV-' + randomBytes(5).toString('hex');
  await client.connect();
  try {
    const customer = (await client.query("insert into core.customers(display_name) values ('Alex Morgan') returning id")).rows[0]!.id;
    const job = (await client.query("insert into core.projects(name, number, customer_id, price_cents) values ('Living room audio', 'P-431', $1, 450000) returning id", [customer])).rows[0]!.id;
    const change = (await client.query("insert into core.change_orders(job_id,seq,status,reviewed_site) values ($1,1,'sent',$2) returning id", [job, { customerId: customer, propertyId: null }])).rows[0]!.id;
    await client.query("insert into core.change_order_items(change_order_id,job_id,kind,description,unit_price_cents,source) values ($1,$2,'equipment','In-wall speaker',50000,'office')", [change,job]);
    await client.query("insert into core.client_portals(job_id,customer_id,token_hash,token_sealed) values ($1,$2,$3,$4)", [job,customer,createHash('sha256').update(token).digest('hex'),'plain:' + token]);
    const inv = (await client.query(`insert into core.invoices(number,source_key,kind,status,job_id,customer_id,change_order_id,label,amount_cents,paid_cents,pay_token)
      values ($1,$2,'change_order','partially_paid',$3,$4,$5,'Change order 1',50000,40000,$6) returning id`,
      [number,'change-order:' + change,job,customer,change,randomBytes(32).toString('base64url')])).rows[0]!.id;
    // Sign exports every active document. Give this signed change a real
    // one-page file so the next backup can include the evidence.
    const pdf = await PDFDocument.create();
    pdf.addPage([612, 792]).drawText('Change order 1 - private test', { x: 60, y: 720, size: 14 });
    const bytes = await pdf.save();
    const hash = createHash('sha256').update(bytes).digest('hex');
    const key = 'sign/agreements/' + randomUUID() + '.pdf';
    const file = path.join('.tmp/e2e-files', key);
    await mkdir(path.dirname(file), { recursive: true });
    await writeFile(file, bytes, { flag: 'wx' });
    // A completed envelope needs its own signed original for the portal.
    // Use distinct bytes so a download of the prepared file fails the test.
    pdf.getPage(0).drawText('Signed by Alex Morgan - test fixture', { x: 60, y: 600, size: 12 });
    const signed = await pdf.save();
    const finalHash = createHash('sha256').update(signed).digest('hex');
    const finalKey = 'sign/agreements/' + randomUUID() + '.pdf';
    await writeFile(path.join('.tmp/e2e-files', finalKey), signed, { flag: 'wx' });
    const sign = (await client.query(`insert into sign.documents(title,status,original_key,original_hash,prepared_key,prepared_hash,page_count,customer_id,completed_at,final_key,final_hash)
      values ('Change order 1','Completed',$2,$3,$2,$3,1,$1,'2026-10-01',$4,$5) returning id`, [customer,key,hash,finalKey,finalHash])).rows[0]!.id;
    await client.query(`insert into core.client_documents(kind,ref_id,change_order_id,job_id,customer_id,title,signed_at,signer_name,accepted_at,accepted_total_cents,invoice_id,paid_at,sign_document_id)
      values ('change_order',$1,$2,$3,$4,'Change order 1','2026-10-01','Alex Morgan','2026-10-01',50000,$5,'2026-10-02',$6)`,[change,change,job,customer,inv,sign]);
    await client.query(`insert into core.client_portal_invoices(invoice_id,number,kind,job_id,customer_id,change_order_id,amount_cents,paid_cents,issued_at)
      values ($1,$2,'change_order',$3,$4,$5,50000,51500,'2026-10-01')`, [inv,number,job,customer,change]);
    const payment = randomUUID();
    await client.query(`insert into core.payments(id,invoice_id,job_id,customer_id,method,status,provider,amount_cents,applied_cents,surcharge_cents,refunded_cents,received_at,settled_at)
      values ($1,$2,$3,$4,'card','partially_refunded','stripe',51500,50000,1500,10000,'2026-10-02','2026-10-02')`, [payment,inv,job,customer]);
    await client.query(`insert into core.client_portal_payments(payment_id,invoice_id,job_id,customer_id,amount_cents,method,status,received_at)
      values ($1,$2,$3,$4,51500,'card','partially_refunded','2026-10-02')`, [payment,inv,job,customer]);
    return { portal: '/portal/' + token, change, number, sign, finalHash };
  } finally {
    await client.end();
  }
}

async function capture(page: Page, name: string) {
  await page.evaluate(() => document.fonts.ready);
  expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(1);
  const dir = process.env.PROTECH_PORTAL_PROOF_DIR;
  if (dir) await page.screenshot({ path: path.resolve(dir, name + '.png'), animations: 'disabled' });
}

test('customer portal reflects a partial refund even with stale payment mirrors', async ({ page, isMobile }, info) => {
  await page.setViewportSize(isMobile ? { width: 393, height: 852 } : { width: 1440, height: 970 });
  await page.emulateMedia({ colorScheme: 'light', reducedMotion: 'reduce' });
  const { portal, change, number, sign, finalHash } = await partialRefund();
  await page.goto(portal);
  await expect(page.getByTestId('card-portal-payments')).toBeVisible();
  await expect(page.getByTestId('card-portal-signed')).toContainText('Change order 1');
  const href = await page.getByTestId('link-signed-' + sign).getAttribute('href');
  expect(href).toBeTruthy();
  const download = await page.request.get(href!);
  expect(download.status()).toBe(200);
  expect(download.headers()['content-type']).toContain('application/pdf');
  expect(createHash('sha256').update(await download.body()).digest('hex')).toBe(finalHash);
  await expect(page.getByTestId('card-balance-due')).toContainText('$100.00');
  await expect(page.getByTestId('button-pay-invoice-' + number)).toContainText('$100.00');
  await expect(page.getByTestId('card-portal-payments')).toContainText('Includes $15.00 card fee · $100.00 refunded');
  await expect(page.getByTestId('card-portal-change-orders')).not.toContainText('paid');
  if (isMobile) await page.getByTestId('card-portal-change-orders').evaluate(e =>
    window.scrollBy({ top: e.getBoundingClientRect().top - 95, behavior: 'instant' }));
  await capture(page, 'overview-' + info.project.name);
  await page.getByTestId('row-change-orders-' + change).click();
  await expect(page.getByTestId('card-co-accepted')).toBeVisible();
  await expect(page.getByTestId('button-pay-co')).toContainText('$100.00');
  await expect(page.getByTestId('card-co-accepted')).toContainText('$400.00 applied');
  await page.evaluate(() => window.scrollTo(0,0));
  await capture(page, 'change-' + info.project.name);

  // The office receives the final installment while the customer reads the
  // signed order. Both pages must recheck the ledger on return.
  const client = new pg.Client({ connectionString: E2E_DB });
  await client.connect();
  try {
    await client.query(`with cleared as (
        update core.invoices set status='paid',paid_cents=amount_cents,paid_at=now() where number=$1
        returning id,job_id,customer_id)
      insert into core.payments(invoice_id,job_id,customer_id,method,status,provider,amount_cents,applied_cents,settled_at)
      select id,job_id,customer_id,'check','succeeded','manual',10000,10000,now() from cleared`, [number]);
  } finally {
    await client.end();
  }
  await page.getByTestId('button-portal-back').click();
  await expect(page.getByTestId('row-invoice-' + number)).toContainText('Paid');
  await expect(page.getByTestId('card-balance-due')).toHaveCount(0);
  await capture(page, 'revisit-' + info.project.name);
  await page.getByTestId('row-change-orders-' + change).click();
  await expect(page.getByTestId('text-co-paid')).toBeVisible();
  await expect(page.getByTestId('button-pay-co')).toHaveCount(0);
});
