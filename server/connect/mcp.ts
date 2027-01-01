import { outboundEnabled } from '../env';
import { sealingConfigured } from '../lib/seal';
import { registerTool } from '../platform/mcp';
import { allowedEmail, connectEnabled, hostEmail, privateRoutingEnabled, retentionDays } from './access';

// No job identifier, session lookup or provider calls on either agent transport.
registerTool({
  name: 'connect_status', module: 'crm', prefix: 'connect', access: 'read',
  tokenOnly: true, strictInput: true, input: {},
  permitted: p => p.isAdmin && !!p.email && allowedEmail(p.email) && hostEmail(p.email),
  description: 'Check ProTech Connect setup flags for an authorized admin host with CRM read scope. '
    + 'These settings cannot confirm provider access, consent or meeting status. No session data or actions.',
  async handler() {
    return {
      enabled: connectEnabled(),
      privateRoutingEnabled: privateRoutingEnabled(),
      retentionConfigured: retentionDays() !== null,
      encryptionConfigured: sealingConfigured(),
      outboundEnabled: outboundEnabled(),
    };
  },
});
