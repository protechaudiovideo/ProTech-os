// Products/Services and accounts in QuickBooks (ACC-040..ACC-044). Ben maps each invoice category to a QuickBooks
// item and picks the deposit, fee and refund accounts on the Accounting page. Without a pick, sensible defaults:
// an item with the category's name ("Equipment", "Labor", "Deposit"...) is used, or created as a Service item on the
// company's sales income account; payments go to Undeposited Funds; Stripe fees go to "Merchant fees" (found, or
// created as an expense account). What is found or created is saved, so the mapping screen shows it.
import { ITEM_KEYS, ITEM_LABELS, type ItemKey } from '@shared/accounting';
import { QboError, stableRequestId } from './client';
import type { SyncCtx } from './customers';
import { getAccountingSettings, saveAccountingSettings } from './settings';

type Json = Record<string, unknown>;
export interface QboAccount { Id: string; Name: string; AccountType?: string; AccountSubType?: string; Active?: boolean; FullyQualifiedName?: string }
export interface QboItem { Id: string; Name: string; Type?: string; Active?: boolean; IncomeAccountRef?: { value: string; name?: string } }

export async function qboAccounts(ctx: SyncCtx): Promise<QboAccount[]> {
  ctx.cache.accounts ??= await ctx.client.query('Account', 'Active = true');
  return ctx.cache.accounts as unknown as QboAccount[];
}
export async function qboItems(ctx: SyncCtx): Promise<QboItem[]> {
  ctx.cache.items ??= await ctx.client.query('Item', 'Active = true');
  return ctx.cache.items as unknown as QboItem[];
}

const same = (a: string | undefined, b: string) => (a ?? '').trim().toLowerCase() === b.trim().toLowerCase();

/** The sales income account new items go to. */
export function pickIncomeAccount(accounts: QboAccount[]): QboAccount | null {
  const income = accounts.filter((a) => a.AccountType === 'Income');
  for (const name of ['Sales', 'Services', 'Sales of Product Income', 'Installation Income']) {
    const hit = income.find((a) => same(a.Name, name));
    if (hit) return hit;
  }
  return income.find((a) => a.AccountSubType === 'SalesOfProductIncome' || a.AccountSubType === 'ServiceFeeIncome') ?? income[0] ?? null;
}

export const isUndeposited = (a: QboAccount) => a.AccountSubType === 'UndepositedFunds' || same(a.Name, 'Undeposited Funds');

/** The item for a category: the pick, else one with the category's name, else a new Service item. */
export async function ensureItem(ctx: SyncCtx, key: ItemKey, attemptKey: string): Promise<{ value: string; name: string }> {
  const s = await getAccountingSettings(ctx.db);
  const picked = s.config.items[key];
  if (picked?.id) return { value: picked.id, name: picked.name };
  const name = ITEM_LABELS[key].defaultName;
  const found = (await qboItems(ctx)).find((i) => same(i.Name, name));
  let item: QboItem;
  if (found) item = found;
  else {
    const income = pickIncomeAccount(await qboAccounts(ctx));
    if (!income) throw new QboError('fault', 'QuickBooks has no income account to put new items on. Pick the items on the Accounting page.');
    item = await ctx.client.write<QboItem>('Item', { Name: name, Type: 'Service', IncomeAccountRef: { value: income.Id } }, stableRequestId(`item:${ctx.client.realmId}:${key}:${attemptKey}`));
    ctx.cache.items?.push(item as never);
  }
  await saveAccountingSettings(ctx.db, { config: { items: { ...s.config.items, [key]: { id: item.Id, name: item.Name } } } });
  return { value: item.Id, name: item.Name };
}

/** The account payments are deposited to (default Undeposited Funds). */
export async function depositAccount(ctx: SyncCtx): Promise<QboAccount> {
  const s = await getAccountingSettings(ctx.db);
  const accounts = await qboAccounts(ctx);
  if (s.config.depositAccount?.id) {
    return accounts.find((a) => a.Id === s.config.depositAccount!.id) ?? { Id: s.config.depositAccount.id, Name: s.config.depositAccount.name };
  }
  const uf = accounts.find(isUndeposited);
  if (!uf) throw new QboError('fault', 'QuickBooks has no Undeposited Funds account. Pick the deposit account on the Accounting page.');
  return uf;
}

/** The account refunds are paid from (default: the deposit account). */
export async function refundAccount(ctx: SyncCtx): Promise<QboAccount> {
  const s = await getAccountingSettings(ctx.db);
  if (s.config.refundAccount?.id) return (await qboAccounts(ctx)).find((a) => a.Id === s.config.refundAccount!.id) ?? { Id: s.config.refundAccount.id, Name: s.config.refundAccount.name };
  return depositAccount(ctx);
}

/** The expense account for Stripe fees: the pick, else "Merchant fees" (found, or created). */
export async function feesAccount(ctx: SyncCtx, attemptKey: string): Promise<QboAccount> {
  const s = await getAccountingSettings(ctx.db);
  const accounts = await qboAccounts(ctx);
  if (s.config.feesAccount?.id) return accounts.find((a) => a.Id === s.config.feesAccount!.id) ?? { Id: s.config.feesAccount.id, Name: s.config.feesAccount.name };
  let acct = accounts.find((a) => same(a.Name, 'Merchant fees'));
  if (!acct) {
    acct = await ctx.client.write<QboAccount>('Account', { Name: 'Merchant fees', AccountType: 'Expense', AccountSubType: 'BankCharges' }, stableRequestId(`account:${ctx.client.realmId}:fees:${attemptKey}`));
    accounts.push(acct);
  }
  await saveAccountingSettings(ctx.db, { config: { feesAccount: { id: acct.Id, name: acct.Name } } });
  return acct;
}

/** For the mapping screen: QuickBooks items and accounts, and what each category would use now. */
export async function mappingView(ctx: SyncCtx) {
  const s = await getAccountingSettings(ctx.db);
  const items = await qboItems(ctx);
  const accounts = await qboAccounts(ctx);
  const uf = accounts.find(isUndeposited) ?? null;
  const fees = accounts.find((a) => same(a.Name, 'Merchant fees')) ?? null;
  return {
    items: items.filter((i) => i.Type !== 'Category').map((i) => ({ id: i.Id, name: i.Name, type: i.Type ?? null })).sort((a, b) => a.name.localeCompare(b.name)),
    accounts: accounts.map((a) => ({ id: a.Id, name: a.FullyQualifiedName ?? a.Name, type: a.AccountType ?? null, subType: a.AccountSubType ?? null })).sort((a, b) => a.name.localeCompare(b.name)),
    defaults: {
      items: Object.fromEntries(ITEM_KEYS.map((k) => {
        const picked = s.config.items[k];
        if (picked?.id) return [k, { id: picked.id, name: picked.name, how: 'picked' }];
        const hit = items.find((i) => same(i.Name, ITEM_LABELS[k].defaultName));
        return [k, hit ? { id: hit.Id, name: hit.Name, how: 'found' } : { id: null, name: ITEM_LABELS[k].defaultName, how: 'created when first needed' }];
      })) as Record<ItemKey, { id: string | null; name: string; how: string }>,
      depositAccount: s.config.depositAccount?.id ? { ...s.config.depositAccount, how: 'picked' } : uf ? { id: uf.Id, name: uf.Name, how: 'Undeposited Funds' } : { id: null, name: 'Undeposited Funds', how: 'not found: pick one' },
      feesAccount: s.config.feesAccount?.id ? { ...s.config.feesAccount, how: 'picked' } : fees ? { id: fees.Id, name: fees.Name, how: 'found' } : { id: null, name: 'Merchant fees', how: 'created when first needed' },
      refundAccount: s.config.refundAccount?.id ? { ...s.config.refundAccount, how: 'picked' } : { id: null, name: 'Same as the deposit account', how: 'default' },
    },
  } satisfies Json;
}
