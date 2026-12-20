import { expect, it } from 'vitest';
import { reviewRoutes, routesIn } from '../../scripts/mcp-coverage';

const check = (source: string, baseline: string[] = []) =>
  reviewRoutes(routesIn('server/example.ts', source), baseline, name => name === 'example_submit');

it('flags new routes, changed methods and duplicate paths without grandfathering a new action', () => {
  const baseline = ['r GET /items'];
  const old = 'r.get("/items", list);';
  expect(check(old, baseline)).toEqual([]);
  expect(check(old + old, baseline)).toHaveLength(1);
  expect(check('r.post("/items", create);', baseline)[0]).toContain('needs MCP review');
  expect(check('r.get("/orders", list);', baseline)[0]).toContain('GET /orders');
});

it('verifies tool references and requires an explanation for a deliberate exclusion', () => {
  const route = '\n  app.post("/items", validate, create);';
  expect(check('// @mcp example_submit' + route)).toEqual([]);
  expect(check('// @mcp example_submit example_missing' + route)[0]).toContain('unknown MCP tool example_missing');
  expect(check('// @mcp skip' + route)).toHaveLength(1);
  expect(check('// @mcp skip Browser-only OAuth callback' + route)).toEqual([]);
  expect(check('// @mcp example_submit' + route + route)).toHaveLength(1);
});
