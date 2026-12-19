// Organization-wide policy. Neither deployment settings nor a previously saved key
// can enable this provider. Only isolated tests mock this function with fake clients.
export function anthropicEnabled(): boolean {
  return false;
}
