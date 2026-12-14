/** Where each module lives once it is built; the rest show their placeholder at /m/<key>. */
export const MODULE_HOME: Record<string, { href: string; paths: string[] }> = {
  sign: { href: '/sign', paths: ['/sign'] },
  intake: { href: '/intake', paths: ['/intake'] },
  proposals: { href: '/proposals/overview', paths: ['/proposals'] },
  // /projects is the D-Tools project list under Customers, so the Projects module lives at /jobs.
  projects: { href: '/jobs', paths: ['/jobs'] },
  inventory: { href: '/inventory', paths: ['/inventory'] },
  timeclock: { href: '/timeclock', paths: ['/timeclock'] },
  protrack: { href: '/protrack', paths: ['/protrack'] },
  // One "Speaker & amp calculator" page with an Origin | KGEAR switch (plan 5.11); the old /origin and /kgear
  // addresses redirect into it.
  calculator: { href: '/calculator', paths: ['/calculator', '/origin', '/kgear'] },
  kgear: { href: '/calculator/kgear', paths: ['/calculator/kgear', '/kgear'] },
  origin: { href: '/calculator/origin', paths: ['/calculator/origin', '/origin'] },
  rackbuilder: { href: '/rack-builder', paths: ['/rack-builder'] },
  layout: { href: '/layout', paths: ['/layout'] },
  autosms: { href: '/auto-sms', paths: ['/auto-sms'] },
  missioncontrol: { href: '/mission-control', paths: ['/mission-control'] },
  balances: { href: '/balances', paths: ['/balances'] },
  purchasing: { href: '/purchasing', paths: ['/purchasing'] },
  service: { href: '/service', paths: ['/service'] },
  photos: { href: '/photos', paths: ['/photos'] },
  drive: { href: '/files', paths: ['/files'] },
  parkingtickets: { href: '/parking-tickets', paths: ['/parking-tickets'] },
  onboarding: { href: '/onboarding', paths: ['/onboarding'] },
  crm: { href: '/customers', paths: ['/customers', '/pipeline', '/follow-ups', '/projects', '/products', '/crm'] },
};
