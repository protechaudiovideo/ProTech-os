import { canSeeProjectPrices, visibleProject } from "../item-prices";
import { originalProposalDocumentId } from "../proposal-documents";
import fs from "node:fs";
import vm from "node:vm";
import ts from "typescript";
import { z } from "zod";
import { companyCamUrlField } from "@shared/projects/company-cam";
import { wifiTextField, wifiChangeRequestedField } from "@shared/projects/project-wifi";
import { formatDToolsScope } from "@shared/projects/dtools-scope-format";
import * as dtoolsScopeRules from "@shared/projects/dtools-scope-rules";
import { preservesScopeWording } from "../scope-formatting";

// D-51: the D-Tools scope refresh route answers 410 (server/lib/dtools-removed.ts), so only format-scope is here.
const SCOPE_ROUTES = ["/api/projects/:id/format-scope"];

export type ProjectRouteFixtureOptions = {
  /** Mocked D-Tools detail lookup; no real D-Tools call is ever made. */
  fetchDToolsProjectDetail?: (dtoolsProjectId: string) => Promise<any>;
};

/**
 * Execute the exact project route callbacks without registerRoutes' startup
 * schema guards/seeding. The user forbids any database/schema writes.
 * Storage is in-memory fixture data only. This does not replace app auth.
 */
export function projectRouteFixtures(options: ProjectRouteFixtureOptions = {}) {
  const text = fs.readFileSync(new URL("../routes.ts", import.meta.url), "utf8");
  const source = ts.createSourceFile("routes.ts", text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
  const records = new Map<string, Record<string, any>>();
  /** Every storage write, in order, so tests can assert exactly what changed. */
  const writes: Array<{ op: string; id?: string; data: Record<string, any> }> = [];
  const auditLogs: Array<Record<string, any>> = [];
  const dtoolsCalls: string[] = [];
  const storage = {
    async createProject(data: Record<string, any>) {
      const row = { id: `fixture-${records.size + 1}`, ...data };
      records.set(row.id, row);
      return row;
    },
    async updateProject(id: string, data: Record<string, any>) {
      writes.push({ op: "updateProject", id, data: { ...data } });
      const row = records.get(id);
      if (!row) return undefined;
      const updated = { ...row, ...data };
      records.set(id, updated);
      return updated;
    },
    async setProjectScopeOfWork(id: string, scopeOfWork: string) {
      writes.push({ op: "setProjectScopeOfWork", id, data: { scopeOfWork } });
      const row = records.get(id);
      if (!row) return false;
      records.set(id, { ...row, scopeOfWork });
      return true;
    },
    async getProject(id: string) { return records.get(id); },
    async getProjectDocuments() { return []; },
    async createItem() { throw new Error("Unexpected template item creation"); },
  };
  const context = {
    z, storage, console, visibleProject, canSeeProjectPrices, originalProposalDocumentId, companyCamUrlField, wifiTextField, wifiChangeRequestedField, formatDToolsScope, preservesScopeWording, ...dtoolsScopeRules,
    isDToolsConfigured: () => true,
    async fetchDToolsProjectDetail(dtoolsProjectId: string) {
      dtoolsCalls.push(dtoolsProjectId);
      if (!options.fetchDToolsProjectDetail) throw new Error("D-Tools is mocked out in tests");
      return options.fetchDToolsProjectDetail(dtoolsProjectId);
    },
    authStorage: { async createAuditLog(log: Record<string, any>) { auditLogs.push(log); return log; } },
  };
  const handlers = new Map<string, (...args: any[]) => Promise<void>>();
  function visit(node: ts.Node) {
    if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression) &&
        node.expression.expression.getText(source) === "app") {
      const method = node.expression.name.text;
      const first = node.arguments[0];
      if (first && ts.isStringLiteral(first) && (
        (method === "post" && first.text === "/api/projects") ||
        (["get", "patch"].includes(method) && first.text === "/api/projects/:id") ||
        (method === "post" && SCOPE_ROUTES.includes(first.text))
      )) {
        const callback = node.arguments[node.arguments.length - 1];
        if (!ts.isArrowFunction(callback)) throw new Error("Project route callback changed");
        const compiled = ts.transpileModule(`(${callback.getText(source)})`, {
          compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
        }).outputText;
        handlers.set(`${method} ${first.text}`, vm.runInNewContext(compiled, context));
      }
    }
    ts.forEachChild(node, visit);
  }
  visit(source);
  if (handlers.size !== 4) throw new Error("Could not find the four project route callbacks");
  return { handlers, records, writes, auditLogs, dtoolsCalls };
}
