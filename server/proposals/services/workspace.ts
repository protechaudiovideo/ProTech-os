import { requireRelease } from './release';
import { LIMITS, STAGE_LABELS } from '@shared/proposals/constants';
import { workspaceMutationSchema, type WorkspaceCommand, type WorkspaceMutation } from '@shared/proposals/commands';
import { todayIn } from '@shared/proposals/dates';
import type { Workspace } from '@shared/proposals/schemas';
import type { AppContext, Principal } from '../context';
import { conflict, fromZod, invalid, notFound } from '../http/errors';
import { newId } from '../ids';
import { CLIENT_SUPPLIED } from '@shared/proposals/catalogPricing';
import { countProducts, proposalArtwork, saveProductForm, searchTextFor } from './catalog';
import { runMutation, type MutationOutcome, type WriteEnv } from './env';
import { applyChangeOrder, createChangeOrder, createTask, saveChangeOrder, setProjectStatus, toggleTask, transitionChangeOrder, winOpportunity } from './projects';
import {
  createQuoteRecord,
  defaultQuoteContent,
  requireOpenOpportunity,
  requireQuote,
  saveQuoteContent,
  validateContentOrThrow,
  withFreshLineIds,
  writeQuote,
} from './quotes';
import {
  contentOf,
  countRows,
  getClient,
  getOpportunity,
  getProduct,
  getTemplate,
  getTenant,
  listActivity,
  listChangeOrders,
  listClients,
  listOpportunities,
  listProjects,
  listQuotes,
  listTemplates,
  quotesForOpportunity,
  tenantCompany,
} from './repo';
import { quoteFromTranscript } from './transcripts';
import { listProposalLibrary, retireLibraryItem, saveLibraryItem, withLibraryDefaults } from './proposalLibrary';
import { getDb } from '../../db';
import { withOriginals } from '../os/originals';
import { revisedContentFromImport } from '../os/dtools-revise';

export async function loadWorkspace(ctx: AppContext, tenantId: string, canReadHistory = false): Promise<Workspace> {
  const t = await getTenant(ctx.db, tenantId);
  return {
    revision: t.revision,
    company: tenantCompany(t),
    sampleData: t.sample_data === 1,
    clients: await listClients(ctx.db, tenantId, canReadHistory),
    opportunities: await listOpportunities(ctx.db, tenantId),
    quotes: await withOriginals(ctx.db, tenantId, await listQuotes(ctx.db, tenantId), canReadHistory),
    templates: await listTemplates(ctx.db, tenantId),
    projects: await listProjects(ctx.db, tenantId),
    changeOrders: await listChangeOrders(ctx.db, tenantId),
    activity: await listActivity(ctx.db, tenantId, LIMITS.activity),
    catalogCount: await countProducts(ctx.db, tenantId),
    library: await listProposalLibrary(ctx.db, tenantId),
    today: todayIn(ctx.config.timeZone, ctx.clock.now()),
    timeZone: ctx.config.timeZone,
  };
}

/** Parses and executes a workspace mutation ({command, revision, requestId?}). */
export async function executeMutation(ctx: AppContext, principal: Principal, body: unknown): Promise<MutationOutcome & { rackArtwork?: ReturnType<typeof proposalArtwork> }> {
  const parsed = workspaceMutationSchema.safeParse(body);
  if (!parsed.success) throw fromZod(parsed.error, 'The command is invalid.');
  const outcome = await executeCommand(ctx, principal, parsed.data);
  if (outcome.selectedId && ['product.save', 'product.source', 'product.active'].includes(parsed.data.command.type)) {
    // Use the saved identity even on an idempotent retry. Ignore any caller-supplied art metadata.
    const product = await getProduct(ctx.db, principal.tenantId, outcome.selectedId);
    if (product) return { ...outcome, rackArtwork: proposalArtwork(product) };
  }
  return outcome;
}

export async function executeCommand(ctx: AppContext, principal: Principal, m: WorkspaceMutation): Promise<MutationOutcome> {
  return runMutation(ctx, principal, { revision: m.revision, requestId: m.requestId, operation: `workspace:${m.command.type}`, args: m.command }, (env) =>
    dispatch(env, m.command),
  );
}

async function dispatch(env: WriteEnv, cmd: WorkspaceCommand): Promise<string | null> {
  const db = env.ctx.db;
  switch (cmd.type) {
    case 'client.save': {
      const c = cmd.client;
      if (c.id) {
        const existing = await getClient(db, env.tenantId, c.id);
        if (!existing) throw notFound('Client');
        env.assertFresh(existing.rev, 'This client');
        await db.prepare('UPDATE clients SET name=?, contact=?, email=?, phone=?, address=?, rev=?, updated_at=? WHERE tenant_id=? AND id=?').run(
          c.name,
          c.contact,
          c.email,
          c.phone,
          c.address,
          env.newRevision,
          env.now,
          env.tenantId,
          c.id,
        );
        await env.activity('client.updated', `Updated client ${c.name}`, 'client', c.id);
        return c.id;
      }
      if (await countRows(db, 'clients', env.tenantId) >= LIMITS.aggregateRecords) throw invalid(`You have reached the limit of ${LIMITS.aggregateRecords} clients.`);
      const id = newId('cl');
      await db.prepare('INSERT INTO clients (id, tenant_id, name, contact, email, phone, address, rev, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?)').run(
        id,
        env.tenantId,
        c.name,
        c.contact,
        c.email,
        c.phone,
        c.address,
        env.newRevision,
        env.now,
        env.now,
      );
      await env.activity('client.created', `Added client ${c.name}`, 'client', id);
      return id;
    }

    case 'product.save': {
      const { product, added } = await saveProductForm(db, env.tenantId, cmd.product, env.now);
      await env.activity(added ? 'product.created' : 'product.updated', `${added ? 'Added' : 'Updated'} catalog product ${product.name}`, 'product', product.id);
      return product.id;
    }

    case 'product.source': {
      const product = await getProduct(db, env.tenantId, cmd.id);
      if (!product) throw notFound('Product');
      if ((product.supplier === CLIENT_SUPPLIED) !== (cmd.supplier.trim() === CLIENT_SUPPLIED))
        throw invalid('Use the product form to change client-supplied equipment.');
      const supplier = cmd.supplier.trim();
      const result = await db.prepare(
        'UPDATE products SET supplier = ?, source_url = ?, search_text = ?, updated_at = ? WHERE tenant_id = ? AND id = ? AND updated_at = ?',
      ).run(supplier, cmd.sourceUrl ?? product.sourceUrl, searchTextFor({ ...product, supplier }), env.now, env.tenantId, product.id, cmd.updatedAt);
      if (!result.changes) throw conflict('This product changed. Refresh the catalog and try again.', 'product_changed');
      await env.activity('product.updated', `Updated sourcing for ${product.name} (${product.sku})`, 'product', product.id);
      return product.id;
    }

    case 'product.active': {
      const product = await getProduct(db, env.tenantId, cmd.id);
      if (!product) throw notFound('Product');
      const result = await db.prepare(
        'UPDATE products SET is_active = (? = 1), updated_at = ? WHERE tenant_id = ? AND id = ? AND updated_at = ?',
      ).run(cmd.isActive ? 1 : 0, env.now, env.tenantId, product.id, cmd.updatedAt);
      if (!result.changes) throw conflict('This product changed. Refresh the catalog and try again.', 'product_changed');
      await env.activity('product.updated', `${cmd.isActive ? 'Restored' : 'Deactivated'} ${product.name} (${product.sku})`, 'product', product.id);
      return product.id;
    }

    case 'product.remove': {
      const product = await getProduct(db, env.tenantId, cmd.id);
      if (!product) throw notFound('Product');
      // Existing quotes keep their line snapshots. Leave assets and core products untouched.
      const result = await db.prepare('DELETE FROM products WHERE tenant_id = ? AND id = ? AND updated_at = ?')
        .run(env.tenantId, cmd.id, cmd.updatedAt);
      if (!result.changes) throw conflict('This product changed. Reopen it before deleting.', 'product_changed');
      await env.activity('product.removed', `Removed catalog product ${product.name} (${product.sku})`, 'product', '');
      return null;
    }

    case 'opportunity.create': {
      const client = await getClient(db, env.tenantId, cmd.clientId);
      if (!client) throw notFound('Client');
      if (await countRows(db, 'opportunities', env.tenantId) >= LIMITS.aggregateRecords) throw invalid(`You have reached the limit of ${LIMITS.aggregateRecords} opportunities.`);
      const id = newId('op');
      await db.prepare(
        'INSERT INTO opportunities (id, tenant_id, client_id, name, stage, budget_cents, target_date, notes, rev, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?)',
      ).run(id, env.tenantId, client.id, cmd.name, cmd.stage, cmd.budgetCents, cmd.targetDate, cmd.notes, env.newRevision, env.now, env.now);
      await env.activity('opportunity.created', `New opportunity ${cmd.name} for ${client.name}`, 'opportunity', id);
      return id;
    }

    case 'opportunity.update': {
      const opp = await getOpportunity(db, env.tenantId, cmd.opportunityId);
      if (!opp) throw notFound('Opportunity');
      env.assertFresh(opp.rev, 'This opportunity');
      let clientId = opp.clientId;
      if (cmd.clientId !== undefined && cmd.clientId !== opp.clientId) {
        if (opp.siteAddress !== undefined) throw conflict('This opportunity belongs to a booked CRM inquiry. Keep its client and site together.', 'client_locked');
        if (opp.stage === 'won') throw conflict('The client cannot change after an opportunity is Won.', 'client_locked');
        const locked = (await quotesForOpportunity(db, env.tenantId, opp.id)).some((q) => q.status === 'presented' || q.status === 'accepted');
        if (locked) throw conflict('The client cannot change after a proposal has been Presented or Accepted.', 'client_locked');
        const client = await getClient(db, env.tenantId, cmd.clientId);
        if (!client) throw notFound('Client');
        clientId = client.id;
      }
      await db.prepare('UPDATE opportunities SET name=?, client_id=?, budget_cents=?, target_date=?, notes=?, rev=?, updated_at=? WHERE tenant_id=? AND id=?').run(
        cmd.name ?? opp.name,
        clientId,
        cmd.budgetCents ?? opp.budgetCents,
        cmd.targetDate ?? opp.targetDate,
        cmd.notes ?? opp.notes,
        env.newRevision,
        env.now,
        env.tenantId,
        opp.id,
      );
      await env.activity('opportunity.updated', `Updated opportunity ${cmd.name ?? opp.name}`, 'opportunity', opp.id);
      return opp.id;
    }

    case 'opportunity.stage': {
      const opp = await getOpportunity(db, env.tenantId, cmd.opportunityId);
      if (!opp) throw notFound('Opportunity');
      env.assertFresh(opp.rev, 'This opportunity');
      if (cmd.stage === opp.stage) return opp.id;
      if (cmd.stage === 'won') throw conflict('Won is recorded by converting an Accepted proposal into a project.', 'won_requires_project');
      if (opp.stage === 'won') throw conflict('A Won opportunity cannot move back to another stage.', 'opportunity_won');
      await db.prepare('UPDATE opportunities SET stage=?, rev=?, updated_at=? WHERE tenant_id=? AND id=?').run(cmd.stage, env.newRevision, env.now, env.tenantId, opp.id);
      const verb = opp.stage === 'lost' ? 'Reopened' : 'Moved';
      await env.activity('opportunity.stage', `${verb} ${opp.name} to ${STAGE_LABELS[cmd.stage]}`, 'opportunity', opp.id);
      return opp.id;
    }

    case 'quote.create': {
      const opp = await requireOpenOpportunity(env, cmd.opportunityId, 'creating a proposal');
      const content = await withLibraryDefaults(db, env.tenantId, defaultQuoteContent(cmd.title ?? opp.name), () => newId('sp'), cmd.constructionType);
      const q = await createQuoteRecord(env, opp, content);
      await env.activity('quote.created', `Drafted ${q.number} v${q.version} for ${opp.name}`, 'quote', q.id);
      return q.id;
    }

    case 'quote.save': {
      const q = await requireQuote(env, cmd.quoteId);
      env.assertFresh(q.rev, `${q.number}`);
      const next = await saveQuoteContent(env, q, cmd.patch);
      await env.activity('quote.saved', `Saved ${next.number} v${next.version}`, 'quote', next.id);
      return next.id;
    }

    case 'quote.createFromTemplate': {
      const tpl = await getTemplate(db, env.tenantId, cmd.templateId);
      if (!tpl) throw notFound('Template');
      const opp = await requireOpenOpportunity(env, cmd.opportunityId, 'creating a proposal');
      const content = withFreshLineIds(tpl.content);
      content.title = opp.name;
      const q = await createQuoteRecord(env, opp, content);
      await env.activity('quote.created', `Drafted ${q.number} v${q.version} from template ${tpl.name} — review copied prices`, 'quote', q.id);
      return q.id;
    }

    case 'template.save': {
      const q = await requireQuote(env, cmd.quoteId);
      if (q.pendingProducts?.length) throw conflict('Resolve pending equipment before saving a reusable template.', 'pending_equipment');
      if (q.lines.some(l => l.clientSupplied)) throw conflict('Remove client-supplied equipment before saving a reusable template.', 'client_supplied');
      const { content } = validateContentOrThrow(contentOf(q));
      const json = JSON.stringify(structuredClone(content));
      if (cmd.templateId) {
        const tpl = await getTemplate(db, env.tenantId, cmd.templateId);
        if (!tpl) throw notFound('Template');
        env.assertFresh(tpl.rev, 'This template');
        await db.prepare('UPDATE templates SET name=?, description=?, content=?, rev=?, updated_at=? WHERE tenant_id=? AND id=?').run(
          cmd.name,
          cmd.description,
          json,
          env.newRevision,
          env.now,
          env.tenantId,
          tpl.id,
        );
        await env.activity('template.updated', `Updated template ${cmd.name} from ${q.number}`, 'template', tpl.id);
        return tpl.id;
      }
      if (await countRows(db, 'templates', env.tenantId) >= LIMITS.aggregateRecords) throw invalid(`You have reached the limit of ${LIMITS.aggregateRecords} templates.`);
      const id = newId('tp');
      await db.prepare('INSERT INTO templates (id, tenant_id, name, description, content, rev, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?)').run(
        id,
        env.tenantId,
        cmd.name,
        cmd.description,
        json,
        env.newRevision,
        env.now,
        env.now,
      );
      await env.activity('template.created', `Saved template ${cmd.name} from ${q.number}`, 'template', id);
      return id;
    }

    case 'quote.from-transcript':
      return quoteFromTranscript(env, cmd);

    case 'quote.transition': {
      // Reopening through the portal is limited to a client's selection of
      // options on a shared copy. HTTP commands cannot grant this scope.
      if (!(cmd.to === 'open' && env.principal.userId === 'system' && env.principal.scopes.includes('client-choices'))) {
        await requireRelease(env.principal);
      }
      const q = await requireQuote(env, cmd.quoteId);
      env.assertFresh(q.rev, q.number);
      if (q.status === cmd.to) return q.id;
      if (q.status === 'accepted') throw conflict('Accepted proposals cannot change. Create a new version or a project change order.', 'quote_accepted');
      if (cmd.to === 'declined' && q.status !== 'presented') throw conflict('Only a Presented proposal can be marked Declined.', 'invalid_transition');
      if (cmd.to === 'open') {
        if (q.status !== 'presented' && q.status !== 'declined') throw conflict('Only Presented or Declined proposals can be reopened.', 'invalid_transition');
        await requireOpenOpportunity(env, q.opportunityId, 'reopening this proposal');
      }
      const next = { ...q, status: cmd.to };
      await writeQuote(env, next, validateContentOrThrow(contentOf(q)).totals);
      await env.activity('quote.status', `${q.number} v${q.version} ${cmd.to === 'open' ? 'reopened for editing' : 'marked Declined'}`, 'quote', q.id);
      return q.id;
    }

    case 'quote.duplicate': {
      const src = await requireQuote(env, cmd.quoteId);
      const opp = await requireOpenOpportunity(env, src.opportunityId, 'creating a new version');
      // A proposal imported from D-Tools becomes an editable version with its lines on catalog products (D-43).
      const content = src.importedFrom === 'dtools'
        ? (await revisedContentFromImport(getDb(), env.ctx, env.tenantId, src)).content
        : structuredClone(contentOf(src));
      if (src.importedFrom !== 'dtools' || cmd.revisionNote) content.revisionNote = cmd.revisionNote ?? '';
      const q = await createQuoteRecord(env, opp, content, { parentQuoteId: src.id });
      await env.activity('quote.version', `Created ${q.number} v${q.version} from ${src.number} v${src.version}`, 'quote', q.id);
      return q.id;
    }

    case 'opportunity.win':
      return winOpportunity(env, cmd.quoteId);

    case 'project.status':
      return setProjectStatus(env, cmd.projectId, cmd.status);

    case 'task.create':
      return createTask(env, cmd.projectId, cmd.title, cmd.dueDate);

    case 'task.toggle':
      return toggleTask(env, cmd.projectId, cmd.taskId, cmd.done);

    case 'company.save': {
      const t = await getTenant(db, env.tenantId);
      env.assertFresh(t.company_rev, 'Company settings');
      await db.prepare('UPDATE tenants SET company = ?, company_rev = ?, name = ? WHERE id = ?').run(JSON.stringify(cmd.company), env.newRevision, cmd.company.name, env.tenantId);
      await env.activity('company.saved', 'Updated company settings (affects future previews and new snapshots only)', 'company', '');
      return null;
    }

    case 'changeOrder.create':
      return createChangeOrder(env, cmd.projectId, cmd.title, cmd.reason);
    case 'changeOrder.save':
      return saveChangeOrder(env, cmd.changeOrderId, { title: cmd.title, reason: cmd.reason, patch: cmd.patch });
    case 'changeOrder.transition':
      return transitionChangeOrder(env, cmd.changeOrderId, cmd.to);
    case 'changeOrder.apply':
      return applyChangeOrder(env, cmd.changeOrderId);

    case 'library.save':
      return saveLibraryItem(env, cmd.item);
    case 'library.retire':
      return retireLibraryItem(env, cmd.itemId, cmd.kind, cmd.retired);
  }
}
