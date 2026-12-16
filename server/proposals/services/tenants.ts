import type { Company } from '@shared/proposals/schemas';
import type { AppContext } from '../context';
import { tx } from '../db';

/**
 * ProTech OS runs one company workspace. Fieldline's tables keep their tenant_id column (and its
 * isolation checks), with every request using this one tenant.
 */
export const PROTECH_TENANT = 'protech';

/** Creates a workspace row if it does not exist yet. Returns the tenant id. */
export async function ensureTenant(ctx: AppContext, input: { id?: string; companyName: string; sampleData?: boolean; company?: Partial<Company> }): Promise<string> {
  const tenantId = input.id ?? PROTECH_TENANT;
  return tx(ctx.db, async () => {
    const exists = await ctx.db.prepare('SELECT 1 AS ok FROM tenants WHERE id = ?').get(tenantId);
    if (exists) return tenantId;
    const now = ctx.clock.now().toISOString();
    const company: Company = {
      name: input.companyName,
      email: '',
      phone: '',
      address: '',
      logoUrl: '',
      accentColor: '',
      tagline: '',
      website: '',
      ...input.company,
    };
    await ctx.db
      .prepare('INSERT INTO tenants (id, name, revision, company, company_rev, sample_data, created_at, updated_at) VALUES (?,?,0,?,0,?,?,?)')
      .run(tenantId, company.name, JSON.stringify(company), input.sampleData ? 1 : 0, now, now);
    return tenantId;
  });
}
