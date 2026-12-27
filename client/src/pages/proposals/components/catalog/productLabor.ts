import { catalogLabor } from '@shared/proposals/crew-plan';

// Use the same assignment as adding this device to a manual quote. A rounded
// hour total must not replace the stored value or the exact device minutes.
export function productLabor(product: Parameters<typeof catalogLabor>[0], hours: number) {
  const assigned = catalogLabor(product, hours);
  const byRoute = assigned.laborBasis === 'total';
  const install = assigned.deviceLabor?.installMinutes ?? Math.round(assigned.laborHours * 6000) / 100;
  const program = assigned.deviceLabor?.programmingMinutes ?? 0;
  return {
    hours: !byRoute && hours * 60 === install + program ? hours : assigned.laborHours,
    byRoute,
    label: byRoute ? 'By cable run' : `${install}m install · ${program}m program`,
  };
}
