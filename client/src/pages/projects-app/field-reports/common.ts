import type { FieldReportDestination as Destination, FieldReportSection } from '@shared/projects/field-reports';
export const endpoint='/api/projects/field-reports';
export const labels:Record<FieldReportSection,string>={
  goals:'Goals',done:'Accomplished',left:'Still to do',wentWell:'What went well',
  didntGoWell:'Difficulties',parts:'Parts needed',changes:'Changes discussed',notes:'Additional notes',
};
export const keys=Object.keys(labels) as FieldReportSection[];
export const destinationName=(item:Destination)=>[...new Set([item.customerName,item.jobName,item.projectName].filter(Boolean))].join(' · ');
export function params(values:Record<string,string|number|undefined>) {
  const result=new URLSearchParams();
  for (const [key,value] of Object.entries(values)) if (value) result.set(key,String(value));
  return result.toString();
}
export const message=(e:unknown)=>e instanceof Error?e.message:'Please try again.';
