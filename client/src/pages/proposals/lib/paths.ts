/** Proposals runs under /proposals in ProTech OS (ProposalsApp's PROPOSALS_BASE). The shared design-system links
 * (ListRow, the + button) navigate with the shell's router, so they need the full address; Fieldline's own router
 * follows the shell's location (ProposalsApp). */
export const osHref = (path: string) => `/proposals${path.startsWith('/') ? path : `/${path}`}`;
