export const ESTIMATING_READ_SCOPE = 'estimating:read';
export const MESSAGE_SCOPES = ['messages:read', 'messages:write'];

// Only these exact combinations may use the purpose-specific MCP connections.
// A bridge alone can never write. The owner may separately opt it into scheduling.
export function isGrokBridge(scopes: string[] = []) {
  return scopes.includes("bridge:read") &&
    (scopes.length === 1 || (scopes.length === 2 && scopes.includes("dispatch:write")));
}
export function isRestrictedToken(scopes: string[]) {
  return scopes.some(scope => ["operations:read", "bridge:read", "dispatch:write", ESTIMATING_READ_SCOPE, ...MESSAGE_SCOPES].includes(scope));
}
