// Temporary, encrypted source-only reconciliation. No connection to the demo database.
import { createCipheriv, publicEncrypt, randomBytes } from 'node:crypto';
import { gzipSync } from 'node:zlib';
import { withSource } from './freshness';
import { ident } from './source';
import { getCopier } from './registry';

const key = `-----BEGIN PUBLIC KEY-----
MIIBojANBgkqhkiG9w0BAQEFAAOCAY8AMIIBigKCAYEAsLJgYd61Fwy4vnjHHw18
+/C9fIOATSxIlZV00LPkuFrGpZqt1911JqUT/benr5JlKciwoIj6CDxvX4sVn/ti
FiqGIT3kwGwNOyZmuYX66pS6eKF/KnBOTyiK5OSEyEfJpp98TgieSbkb/5yDEUtY
MCq0HeZmO7UMVw0N0bfrDnQWocEQOo0owHyIVAAR8yesnAA2ZjC6fXhonUwS9/pb
42kAzwp6iedi9QkWukwqT4xQQPmF0ggpj3COaa/9AyqQdR2JVEPIkRP/OhBcsWog
K/JAX4b5S8orrlSe+bSgVu+rD/EU5DOnmXQxc9hXE5Q+VeyqSwF4Zatk6K0Yq9Pk
PmTSPEN4vq2IgHUcEFwTIvUwlxZxeA4fxjsmsY0TMg/7UrjLRk9O5G54bpHu5NS1
MkV9Dz9jhrA+zD6n9KGRjlwJ3iZkJzxfVSIKndQ/M8UTdUBkuFmTRYuYrfsvkZmF
kxSihvqu9iSKgkjZS2xOnvWHJcfeaSjTWiSb9D+gU4oBAgMBAAE=
-----END PUBLIC KEY-----
`;
export const scopes = {
  timeclock: ['users','projects','time_entries','clock_in_requests','clock_out_requests','paychecks','pto_requests','pto_allowances','app_settings'],
  protrack: ['packages','tracking_events','package_labels','labels'],
};
export function sourceSql(app:keyof typeof scopes, table:string) {
  if(!scopes[app].includes(table)) throw Error('Out of scope');
  const cols = table==='users' ? ['id','email','drive_time_allowance','is_active'] :
    getCopier(app)!.steps.find(x=>x.key===table)!.source.columns;
  const packages = "select id from public.packages where status not in ('canceled','cancelled') and created_at >= timestamp '2026-12-14 18:34:51' and created_at < timestamp '2026-12-28 18:34:51' and upper(regexp_replace(tracking_number,'[[:space:]]','','g')) !~ '(^$|^[0-9]{3}-[0-9]{7}-[0-9]{7}($|·)|^(TEST|FAKE|SIMULATED)[-_0-9])'";
  const filter = app==='protrack' ? (table==='packages' ? 'id' : table==='labels' ? 'id' : 'package_id')+
    ' in ('+(table==='labels'?'select label_id from public.package_labels where package_id in ('+packages+')':packages)+')' :
    table==='app_settings' ? "key in (select 'paycheck-calculation:'||id from public.paychecks)" : 'true';
  return 'select '+cols.map(ident).join(',')+' from public.'+ident(table)+' where '+filter+' order by 1';
}
export async function sealedSource(app:keyof typeof scopes) {
  const rows=await withSource(process.env[getCopier(app)!.envVar]!,db=>db.read(async q=>{
    const data:Record<string,unknown>={};
    for(const table of scopes[app]) data[table]=await q(sourceSql(app,table));
    return data;
  }));
  const secret=randomBytes(32),iv=randomBytes(12),cipher=createCipheriv('aes-256-gcm',secret,iv);
  const body=Buffer.concat([cipher.update(gzipSync(JSON.stringify(rows))),cipher.final()]);
  return Buffer.concat([publicEncrypt({key,oaepHash:'sha256'},secret),iv,cipher.getAuthTag(),body]);
}
