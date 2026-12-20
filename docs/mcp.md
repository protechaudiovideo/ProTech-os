# Maintaining MCP for Grok and Codex

Every release should keep agent workflows in step with the app. Consider lookup, data entry, corrections, diagnostics and safe testing when adding or changing a feature. Start with the current tools. A change to an existing field or rule often needs an updated tool even when it adds no route.

## During development

1. Use `registerTool` in the feature module, imported by the server. The shared registry powers MCP and the REST mirror. Use the same business function, validation and access checks as the app. Scope reads to the caller, require write access for side effects and audit writes. Use strict inputs for sensitive actions. Keep secrets and arbitrary request forwarding out of tools.
2. Above each new route declaration add a review comment such as `// @mcp protrack_send_test_delivery_notification`. Separate multiple tool names with spaces. For an intentional exclusion, write a specific reason such as `// @mcp skip Requires the signed-in browser's device subscription`.
3. Run `npm run mcp:check` for fast feedback. It also runs inside `npm run check` in CI and on the production candidate. It checks direct HTTP method calls with literal paths in server TypeScript files and confirms referenced tools registered on server import. The initial inventory in `scripts/mcp-existing-routes.json` exempts pre-existing declarations. Do not add entries to bypass review. When reviewing an older route remove its entry and annotate the route.
4. Exercise discovery, allowed calls, denied calls and side effects. Use test credentials and simulated delivery services. Review changes to handler logic, generated routes, background jobs and UI workflows manually. The route check cannot evaluate their behavior or the quality of an exclusion.

## Verify a release

Use the intended bot token for `tools/list` on `/mcp` or `GET /api/agent/tools`. With `core:read`, `core_whoami` reports current tool names for that caller. Compare with the client's available tools. Refresh or reconnect a client that cached an older list. Check permissions before changing scopes. Never broaden a token just to make a test pass.

For a requested Package Track test, confirm who owns the token first. Call `protrack_send_test_delivery_notification` with `{}` using a token with `protrack:write` and at least Package Track edit access. It sends a fixed sample to the token owner's account and enabled devices only. It honors notification settings. A push service acceptance count cannot confirm lock screen display. Do not send a live alert just to check discovery.
