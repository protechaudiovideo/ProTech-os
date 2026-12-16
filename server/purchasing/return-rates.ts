// Quoting only. No shipment, label or tracker is created by /beta/rates.
import { getDb } from '../db';
import { env } from '../env';
import { badRequest, HttpError } from '../lib/http';
import { getBusinessRules } from '../rules/store';

interface QuoteInput {
  to: { name:string; street1:string; street2?:string; city:string; state:string; zip:string };
  weightOz:number; lengthIn:number; widthIn:number; heightIn:number;
}
export function ratesConfigured() {
  return process.env.EASYPOST_RETURN_QUOTES_ENABLED === 'true' && !!env().EASYPOST_API_KEY?.trim();
}

export async function quoteReturn(input: QuoteInput) {
  if (!ratesConfigured()) throw new HttpError(503, 'EasyPost quotes are off. Enter the carrier quote manually.');
  const {weightOz:weight, lengthIn:length, widthIn:width, heightIn:height, to} = input;
  if (![weight,length,width,height].every(n=>Number.isFinite(n) && n>0) ||
      ![to.street1,to.city,to.state].every(v=>v?.trim()) || !/^\d{5}(-\d{4})?$/.test(to.zip))
    throw badRequest('Check the packed weight, dimensions and destination.');
  const from = (await getBusinessRules(getDb())).shipTo.primary;
  let rates;
  try {
    const response = await fetch('https://api.easypost.com/beta/rates', {
      method:'POST', redirect:'error', signal:AbortSignal.timeout(12000),
      headers:{'Content-Type':'application/json',Authorization:'Basic '+Buffer.from(env().EASYPOST_API_KEY+':').toString('base64')},
      body: JSON.stringify({ shipment: {
        from_address: {street1:from.line1,street2:from.line2,city:from.city,state:from.state,zip:from.postalCode,country:'US'},
        to_address: {street1:to.street1,street2:to.street2,city:to.city,state:to.state,zip:to.zip,country:'US'},
        parcel: {weight,length,width,height},
      }}),
    });
    if (!response.ok) throw new Error();
    const result = await response.json();
    if (!Array.isArray(result.rates)) throw new Error();
    rates = result.rates as Array<Record<string,unknown>>;
  } catch {
    throw new HttpError(502,'Unable to retrieve shipping rates. Check provider access and package details.');
  }
  return rates.flatMap(r=>{
    if (!r || r.currency!=='USD' || typeof r.service!=='string' || !r.service.trim() ||
        typeof r.carrier!=='string' || !r.carrier.trim() || !/^\d+(\.\d{1,2})?$/.test(String(r.rate))) return [];
    const amountCents = Math.round(Number(r.rate)*100);
    if (amountCents<=0 || !Number.isSafeInteger(amountCents)) return [];
    return [{carrier:r.carrier,service:r.service,amountCents}];
  }).sort((a,b)=>a.amountCents-b.amountCents);
}
