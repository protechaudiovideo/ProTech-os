import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import fontkit from '@pdf-lib/fontkit';
import { PDFDocument, PDFString, StandardFonts, rgb } from 'pdf-lib';
import { z } from 'zod';
import type { MembershipPlan } from '@shared/service-membership';
import { support } from '@shared/support-contact';
import { TIME_ZONE } from '../lifecycle/store';

export type MembershipReceipt = {
  plan: MembershipPlan;
  number: number;
  invoice: string;
  amount: number;
  includedTax?: number;
  paidAt: string;
  start: string;
  end: string;
  sample?: boolean;
};

const money = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' });
const date = new Intl.DateTimeFormat('en-US', { dateStyle: 'long', timeZone: TIME_ZONE });
const periodDate = new Intl.DateTimeFormat('en-US', { dateStyle: 'medium', timeZone: 'UTC' });
const ink = rgb(0.07, 0.16, 0.25);
const slate = rgb(0.29, 0.36, 0.44);
const blue = rgb(0.03, 0.37, 0.66);
const line = rgb(0.83, 0.87, 0.91);
const tint = rgb(0.94, 0.97, 1);
const left = 44;
const right = 568;
const clean = (s: string) =>
  s
    .normalize('NFC')
    .replace(/[\p{Cf}\p{Cc}\s]+/gu, ' ')
    .trim();

// Customer records can contain a display name followed by an email address.
const customerText = (text: string) =>
  clean(text)
    .split(' ')
    .filter((part) => !/^[^@]+@[^@]+$/.test(part))
    .join(' ');

// The caller supplies a reconciled, fully paid invoice. Never infer a payment from the quoted plan price.
export async function membershipReceipt(data: MembershipReceipt): Promise<Uint8Array> {
  const { plan, number, amount, includedTax = 0, sample } = data;
  const invoice = z.string().trim().min(1).max(255).parse(data.invoice);
  const start = z.iso.date().parse(data.start);
  const end = z.iso.date().parse(data.end);
  const paidAt = new Date(z.iso.datetime({ offset: true }).parse(data.paidAt));
  if (
    !Number.isSafeInteger(amount) ||
    amount <= 0 ||
    !Number.isSafeInteger(includedTax) ||
    includedTax < 0 ||
    includedTax > amount ||
    !Number.isSafeInteger(number) ||
    number < (sample ? 0 : 1) ||
    end < start ||
    clean(invoice) !== invoice ||
    !['annual', 'monthly'].includes(plan.cadence)
  )
    throw new Error('Invalid membership receipt details.');

  const pdf = await PDFDocument.create({ updateMetadata: false });
  pdf.setTitle((sample ? 'Sample ' : '') + 'Priority Support receipt');
  pdf.setAuthor(support.company);
  pdf.registerFontkit(fontkit);
  const assets = join(process.cwd(), 'server/assets');
  const [regular, bold, logo] = await Promise.all([
    readFile(join(assets, 'sign/DejaVuSans.ttf')).then((bytes) => pdf.embedFont(bytes, { subset: true })),
    pdf.embedFont(StandardFonts.HelveticaBold),
    readFile(join(assets, 'rackbuilder/protech-logo.png')).then((bytes) => pdf.embedPng(bytes)),
  ]);
  const page = pdf.addPage([612, 792]);
  function text(value: string, x: number, y: number, size = 11, color = ink, font = regular, alignRight = false) {
    if (alignRight) x -= font.widthOfTextAtSize(value, size);
    page.drawText(value, { x, y, font, size, color });
  }
  function rule(y: number) {
    page.drawLine({ start: { x: left, y }, end: { x: right, y }, color: line, thickness: 0.8 });
  }
  function contact(value: string, link: string, x: number, size: number) {
    text(value, x, 75, size, blue, bold);
    page.node.addAnnot(
      pdf.context.register(
        pdf.context.obj({
          Type: 'Annot',
          Subtype: 'Link',
          Rect: [x, 70, x + bold.widthOfTextAtSize(value, size), 75 + size],
          Border: [0, 0, 0],
          A: { Type: 'Action', S: 'URI', URI: PDFString.of(link) },
        }),
      ),
    );
  }
  // Bound each field separately, including unbroken names, so it cannot displace the financial details.
  function field(value: string, x: number, y: number, width: number, size: number, rows: number, color = ink) {
    const chars = Array.from(clean(value).slice(0, 1024));
    while (chars.length && rows > 0) {
      let count = 0;
      let space = 0;
      let available = width;
      for (const c of chars) {
        available -= regular.widthOfTextAtSize(c, size);
        if (available < 0) break;
        if (c === ' ') space = count;
        count++;
      }
      if (count < chars.length && space && rows > 1) count = space;
      const part = chars.splice(0, count);
      if (chars[0] === ' ') chars.shift();
      if (rows === 1 && chars.length) {
        while (part.length && regular.widthOfTextAtSize(part.join('') + '…', size) > width) part.pop();
        part.push('…');
      }
      text(part.join(''), x, y, size, color);
      y -= size + 5;
      rows--;
    }
    return y;
  }

  page.drawImage(logo, { x: left, y: 706, ...logo.scaleToFit(130, 46) });
  text('Payment receipt', right, 728, 24, ink, bold, true);
  text(sample ? 'SAMPLE  /  NO CHARGE' : 'PAID', right, 705, 11, sample ? blue : rgb(0.02, 0.43, 0.31), bold, true);
  rule(682);

  text('MEMBER', left, 651, 10, slate, bold);
  field(customerText(plan.name), left, 627, 205, 12, 5);
  text('SERVICE PROPERTY', 278, 651, 10, slate, bold);
  const addressY = field(customerText(plan.property), 278, 627, 290, 12, 3);
  field(customerText(plan.address), 278, addressY - 3, 290, 10.5, 4, slate);

  text('MEMBERSHIP', left, 490, 10, slate, bold);
  text('SERVICE PERIOD', 284, 490, 10, slate, bold);
  text('AMOUNT', right, 490, 10, slate, bold, true);
  rule(477);
  text('Priority Support', left, 451, 15, ink, bold);
  text(plan.cadence === 'annual' ? 'Annual membership' : 'Monthly membership', left, 431, 11, slate);
  text(periodDate.format(new Date(start)) + ' to', 284, 451);
  text(periodDate.format(new Date(end)), 284, 431);
  const total = money.format(amount / 100);
  text(total, right, 451, Math.min(14, 135 / bold.widthOfTextAtSize(total, 1)), ink, bold, true);

  page.drawRectangle({ x: left, y: 340, width: right - left, height: 64, color: tint });
  text(sample ? 'Sample total' : 'Total paid', left + 16, 367, 16, ink, bold);
  text(total, right - 16, 364, Math.min(25, 312 / bold.widthOfTextAtSize(total, 1)), blue, bold, true);
  if (includedTax)
    text('Includes ' + money.format(includedTax / 100) + ' in tax', right, 320, 10, slate, regular, true);

  text(sample ? 'Sample date' : 'Payment date', left, 281, 11, slate);
  text(date.format(paidAt), 185, 281);
  text('Agreement', left, 251, 11, slate);
  text(number ? '#' + number : 'Sample', 185, 251);
  text('Invoice reference', left, 221, 11, slate);
  const invoiceSize = Math.min(10, (383 * 5.6) / regular.widthOfTextAtSize(invoice, 1));
  field(invoice, 185, 221, 383, invoiceSize, 6);

  rule(130);
  text('24/7 support', left, 104, 14, ink, bold);
  contact(support.phone, 'tel:' + support.number, left, 15);
  contact(support.email, 'mailto:' + support.email, 278, 12);
  text('Call or text', left, 56, 10, slate);
  text('Email', 278, 56, 10, slate);
  return pdf.save();
}
