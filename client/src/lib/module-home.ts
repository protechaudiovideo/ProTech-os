/** Where each module lives once it is built; the rest show their placeholder at /m/<key>. */
export const MODULE_HOME: Record<string, { href: string; paths: string[] }> = {
  crm: { href: '/customers', paths: ['/customers', '/pipeline', '/follow-ups', '/projects', '/products', '/crm'] },
};
