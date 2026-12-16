// A fake QuickBooks Online (Accounting API v3 + Intuit OAuth token endpoint) for the accounting tests. It keeps
// customers, items, accounts, invoices, payments, purchases, journal entries and refund receipts in memory, honours
// Intuit's requestid (a repeated request gets the first answer), enforces unique customer names (6240), applies
// payments to invoice balances, voids, sparse updates with SyncToken checks (5010), the query language subset the
// sync uses, and change data capture. Nothing leaves the process.
type Json = Record<string, unknown>;

export interface FakeCall { method: string; path: string; query: Record<string, string>; body: Json | null }

export class FakeQbo {
  realm = '123';
  data: Record<string, Json[]> = { Customer: [], Item: [], Account: [], Invoice: [], Payment: [], Purchase: [], JournalEntry: [], RefundReceipt: [] };
  deleted: Array<{ entity: string; Id: string; at: number }> = [];
  calls: FakeCall[] = [];
  private nextId = 100;
  private byRequest = new Map<string, { status: number; json: Json }>();
  /** One-shot failures: the next matching call answers this instead. */
  failures: Array<{ match: (c: FakeCall) => boolean; status: number; json?: Json; afterApply?: boolean }> = [];
  tokenError: string | null = null;
  tokenCalls = 0;

  constructor() {
    this.data.Account!.push(
      { Id: '1', Name: 'Undeposited Funds', AccountType: 'Other Current Asset', AccountSubType: 'UndepositedFunds', Active: true },
      { Id: '2', Name: 'Sales', AccountType: 'Income', AccountSubType: 'SalesOfProductIncome', Active: true },
      { Id: '3', Name: 'Business Checking', AccountType: 'Bank', AccountSubType: 'Checking', Active: true },
      { Id: '4', Name: 'Stripe Clearing', AccountType: 'Bank', AccountSubType: 'Checking', Active: true },
    );
  }

  id() {
    return String(this.nextId++);
  }

  all(entity: string) {
    return this.data[entity] ?? [];
  }

  writes() {
    return this.calls.filter((c) => c.method === 'POST');
  }

  /** A record the bookkeeper adds directly in QuickBooks. */
  add(entity: string, rec: Json) {
    const r = { Id: this.id(), SyncToken: '0', ...rec, MetaData: { LastUpdatedTime: new Date().toISOString() }, _t: Date.now() };
    this.data[entity]!.push(r);
    if (entity === 'Payment') this.applyPayment(r, 1);
    return r;
  }

  touch(r: Json) {
    r.MetaData = { LastUpdatedTime: new Date().toISOString() };
    r._t = Date.now();
    r.SyncToken = String(Number(r.SyncToken ?? 0) + 1);
  }

  private applyPayment(p: Json, sign: 1 | -1) {
    for (const line of (p.Line as Json[] | undefined) ?? []) {
      for (const t of (line.LinkedTxn as Array<{ TxnId: string; TxnType: string }> | undefined) ?? []) {
        const inv = this.all('Invoice').find((i) => i.Id === t.TxnId);
        if (inv) inv.Balance = Math.round((Number(inv.Balance) - sign * Number(line.Amount)) * 100) / 100;
      }
    }
  }

  private fault(code: string, message: string, status = 400) {
    return { status, json: { Fault: { Error: [{ Message: message, Detail: message, code }], type: 'ValidationFault' } } };
  }

  fetch = async (url: string, init?: RequestInit): Promise<Response> => {
    const u = new URL(url);
    const method = init?.method ?? 'GET';
    if (u.hostname === 'oauth.platform.intuit.com') {
      this.tokenCalls++;
      if (this.tokenError) return Response.json({ error: this.tokenError }, { status: 400 });
      return Response.json({ access_token: `at-${this.tokenCalls}`, refresh_token: `rt-${this.tokenCalls}`, expires_in: 3600 });
    }
    const body = init?.body ? (JSON.parse(String(init.body)) as Json) : null;
    const query = Object.fromEntries(u.searchParams);
    const path = u.pathname.replace(`/v3/company/${this.realm}`, '');
    const call: FakeCall = { method, path, query, body };
    this.calls.push(call);
    const fi = this.failures.findIndex((f) => f.match(call));
    const failure = fi >= 0 ? this.failures.splice(fi, 1)[0]! : null;
    if (failure && !failure.afterApply) return Response.json(failure.json ?? {}, { status: failure.status });
    let out: { status: number; json: Json };
    const rid = query.requestid;
    if (method === 'POST' && rid && this.byRequest.has(rid)) out = this.byRequest.get(rid)!;
    else {
      out = this.handle(method, path, query, body);
      if (method === 'POST' && rid) this.byRequest.set(rid, out);
    }
    // The write happened but the answer is lost.
    if (failure) return Response.json(failure.json ?? {}, { status: failure.status });
    return Response.json(out.json, { status: out.status });
  };

  private handle(method: string, path: string, q: Record<string, string>, body: Json | null): { status: number; json: Json } {
    if (method === 'GET' && path === '/query') return { status: 200, json: { QueryResponse: this.query(q.query!) } };
    if (method === 'GET' && path === '/cdc') {
      const since = new Date(q.changedSince!).getTime();
      const resp = q.entities!.split(',').map((e) => ({
        [e]: [...this.all(e).filter((r) => Number(r._t) >= since), ...this.deleted.filter((d) => d.entity === e && d.at >= since).map((d) => ({ Id: d.Id, status: 'Deleted' }))],
      }));
      return { status: 200, json: { CDCResponse: [{ QueryResponse: resp }] } };
    }
    const m = path.match(/^\/([a-z]+)(?:\/(\w+))?$/);
    if (!m) return { status: 404, json: {} };
    const entity = Object.keys(this.data).find((k) => k.toLowerCase() === m[1])!;
    if (method === 'GET') {
      const r = this.all(entity).find((x) => x.Id === m[2]);
      return r ? { status: 200, json: { [entity]: r } } : this.fault('610', 'Object Not Found');
    }
    return this.write(entity, body!, q.operation, q.include);
  }

  private query(text: string): Json {
    const m = text.match(/^SELECT \* FROM (\w+)(?: WHERE (.+?))? STARTPOSITION (\d+) MAXRESULTS (\d+)$/)!;
    const [, entity, where, start, max] = m;
    let rows = this.all(entity!);
    for (const cond of (where ?? '').split(' AND ').filter(Boolean)) {
      const c = cond.match(/^(\w+) = (?:'((?:\\.|[^'])*)'|(true|false))$/)!;
      const field = c[1]!;
      const value = c[2] !== undefined ? c[2].replace(/\\(.)/g, '$1') : c[3] === 'true';
      rows = rows.filter((r) => (field === 'Active' ? (r.Active ?? true) === value : r[field] === value));
    }
    const page = rows.slice(Number(start) - 1, Number(start) - 1 + Number(max));
    return { [entity!]: page, startPosition: Number(start), maxResults: page.length };
  }

  private write(entity: string, body: Json, operation?: string, include?: string): { status: number; json: Json } {
    const list = this.data[entity]!;
    if (body.Id) {
      const cur = list.find((r) => r.Id === body.Id);
      if (!cur) return this.fault('610', 'Object Not Found');
      if (String(body.SyncToken) !== String(cur.SyncToken)) return this.fault('5010', 'Stale Object Error');
      if (operation === 'void' || include === 'void') {
        if (entity === 'Payment') this.applyPayment(cur, -1);
        cur.TotalAmt = 0;
        cur.Balance = 0;
        cur.PrivateNote = `Voided${cur.PrivateNote ? ` - ${String(cur.PrivateNote)}` : ''}`;
        if (entity === 'Invoice') cur.Line = [];
        this.touch(cur);
        return { status: 200, json: { [entity]: cur } };
      }
      const { sparse: _s, SyncToken: _t, ...changes } = body;
      Object.assign(cur, changes);
      if (entity === 'Invoice') {
        const total = this.lineTotal(cur);
        const paid = Number(cur.TotalAmt ?? 0) - Number(cur.Balance ?? 0);
        cur.TotalAmt = total;
        cur.Balance = Math.round((total - paid) * 100) / 100;
      }
      this.touch(cur);
      return { status: 200, json: { [entity]: cur } };
    }
    if (entity === 'Customer') {
      const name = String(body.DisplayName ?? '');
      if (this.all('Customer').some((c) => String(c.DisplayName).toLowerCase() === name.toLowerCase())) return this.fault('6240', `Duplicate Name Exists Error: ${name}`);
      if (body.ParentRef && !this.all('Customer').some((c) => c.Id === (body.ParentRef as Json).value)) return this.fault('2500', 'Invalid parent');
    }
    if (['Invoice', 'Payment', 'RefundReceipt'].includes(entity)) {
      const ref = (body.CustomerRef as Json | undefined)?.value;
      if (!this.all('Customer').some((c) => c.Id === ref)) return this.fault('2500', 'Invalid Reference Id : Customer');
    }
    for (const line of (body.Line as Json[] | undefined) ?? []) {
      const item = ((line.SalesItemLineDetail as Json | undefined)?.ItemRef as Json | undefined)?.value;
      if (item && !this.all('Item').some((i) => i.Id === item)) return this.fault('2500', 'Invalid Reference Id : Item');
    }
    const rec: Json = { ...body, Id: this.id(), SyncToken: '0', Active: true };
    if (entity === 'Customer') rec.FullyQualifiedName = body.ParentRef ? `${String(this.all('Customer').find((c) => c.Id === (body.ParentRef as Json).value)!.DisplayName)}:${String(body.DisplayName)}` : body.DisplayName;
    if (entity === 'Invoice') {
      rec.TotalAmt = this.lineTotal(rec);
      rec.Balance = rec.TotalAmt;
    }
    rec.MetaData = { LastUpdatedTime: new Date().toISOString() };
    rec._t = Date.now();
    list.push(rec);
    if (entity === 'Payment') this.applyPayment(rec, 1);
    return { status: 200, json: { [entity]: rec } };
  }

  private lineTotal(r: Json) {
    return Math.round(((r.Line as Json[] | undefined) ?? []).reduce((t, l) => t + Number(l.Amount ?? 0), 0) * 100) / 100;
  }

  /** Deletes a record as the bookkeeper would (shows up in change data capture as Deleted). */
  remove(entity: string, id: string) {
    this.data[entity] = this.all(entity).filter((r) => r.Id !== id);
    this.deleted.push({ entity, Id: id, at: Date.now() });
  }

  /** Voids an invoice as the bookkeeper would. */
  voidInQbo(entity: string, id: string) {
    const r = this.all(entity).find((x) => x.Id === id)!;
    r.TotalAmt = 0;
    r.Balance = 0;
    r.PrivateNote = 'Voided';
    this.touch(r);
  }
}
