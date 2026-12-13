// Penny's receipts in Files (PKT-061): each paid ticket's receipt is filed in the company folder "Parking tickets"
// (made the first time, admins only because receipts carry amounts). The ticket keeps its own copy too
// (core.files, shown on the ticket), so emptying the Files trash never loses it. A text receipt or a link becomes a
// small .txt file with the confirmation number, amount and date.
import { sql } from 'drizzle-orm';
import type { ParkingTicket } from '@shared/schema';
import { dollars } from '@shared/parking-tickets';
import type { Db } from '../db';
import { getStorage } from '../platform/files';
import { randomToken, sha256 } from '../lib/crypto';
import { setReceiptFiler, type PaidReport } from './service';

export const RECEIPT_FOLDER = 'Parking tickets';

/** The top-level company folder "Parking tickets" (admins only), made once. */
export async function receiptFolderId(db: Db): Promise<string> {
  const find = async () => (await db.execute<{ id: string }>(sql`select id from core.drive_folders where kind = 'folder' and parent_id is null
    and lower(name) = lower(${RECEIPT_FOLDER}) and deleted_at is null order by created_at limit 1`)).rows[0]?.id;
  const found = await find();
  if (found) return found;
  const [row] = (await db.execute<{ id: string }>(sql`insert into core.drive_folders (kind, parent_id, name, admins_only, created_by_id)
    values ('folder', null, ${RECEIPT_FOLDER}, true, null) returning id`)).rows;
  return row!.id;
}

const safe = (s: string) => s.replace(/[\\/:*?"<>|\r\n\t]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 80) || 'ticket';

export async function fileReceipt(db: Db, t: ParkingTicket, r: PaidReport): Promise<string> {
  const folderId = await receiptFolderId(db);
  const day = r.paidAt.toISOString().slice(0, 10);
  const base = `${day} ticket ${safe(t.citationNumber ?? t.id.slice(0, 8))}${t.plate ? ` ${safe(t.plate)}` : ''}`;
  let data: Buffer;
  let name: string;
  let type: string;
  if (r.attachment) {
    data = r.attachment.data;
    type = r.attachment.contentType;
    const ext = type === 'application/pdf' ? 'pdf' : type === 'image/png' ? 'png' : type === 'image/jpeg' ? 'jpg' : type === 'text/html' ? 'html' : 'txt';
    name = `${base} receipt.${ext}`;
  } else {
    const lines = [
      `Parking ticket ${t.citationNumber ?? ''} paid on the Philadelphia Parking Authority site`,
      `Plate: ${t.plate ?? ''} ${t.plateState ?? ''}`,
      `Amount paid: ${dollars(r.amountPaidCents)}`,
      `Paid at: ${r.paidAt.toISOString()}`,
      `PPA confirmation number: ${r.confirmationNumber}`,
      `Paid by: ${t.paidByName ?? 'Penny'}`,
      r.receiptUrl ? `Receipt link: ${r.receiptUrl}` : null,
      r.receiptText ? `\n${r.receiptText}` : null,
    ].filter((x) => x != null);
    data = Buffer.from(`${lines.join('\n')}\n`, 'utf8');
    type = 'text/plain';
    name = `${base} receipt.txt`;
  }
  const key = `drive/${new Date().toISOString().slice(0, 7)}/${randomToken(16)}/${name.replace(/[^A-Za-z0-9._-]+/g, '_')}`;
  await getStorage().put(key, data, type);
  const [row] = (await db.execute<{ id: string }>(sql`insert into core.drive_items (folder_id, name, content_type, size, sha256, storage_key, status, uploaded_by_id, uploaded_by_name)
    values (${folderId}, ${name}, ${type}, ${data.length}, ${sha256(data)}, ${key}, 'ready', null, ${t.paidByName ?? 'Penny'}) returning id`)).rows;
  return row!.id;
}

setReceiptFiler((db, t, r) => fileReceipt(db, t, r));
