import { useQuery } from '@tanstack/react-query';
import { ArrowUpRight, ChevronDown } from 'lucide-react';
import { Button } from '@/components/ui/button';

type Section = { title: string; items: string[] };
type Profile = { url: string; updated: string; preferred: string; communication: string; sections: Section[] };

// Notes are user-editable. Only a direct Notion page URL can become an external action.
function notionPage(text: string) {
  if (!/^https:\/\/(?:app\.notion\.com|(?:www\.)?notion\.so)\//i.test(text) || /[\s\\]/.test(text)) return;
  try {
    const url = new URL(text);
    if (/(?:\/|-)[a-f\d]{8}-?[a-f\d]{4}-?[a-f\d]{4}-?[a-f\d]{4}-?[a-f\d]{12}\/?$/i.test(url.pathname)) return url.href;
  } catch {
    // Preserve malformed links as plain text.
  }
}

const dateFormat = new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' });

// Legacy imports appended a dated summary and page link to ordinary CRM notes.
// Only replace that block. Do not infer names or relationships from free-form prose.
function splitNotes(notes: string): { profile?: Profile; other: string } {
  const lines = notes.split(/\r?\n/);
  const start = lines.findIndex(line => /^Notion client profile(?:\s*·\s*\d{4}-\d{2}-\d{2})?$/i.test(line.trim()));
  if (start < 0) return { other: notes };
  const end = lines.findIndex((line, i) => i > start && notionPage(line.trim()));
  const block = lines.slice(start + 1, end < 0 ? undefined : end);
  const preferred = block[0]?.trim().match(/^Preferred contact\s*[:—–-]\s*(.+)$/i)?.[1];
  const sections: Section[] = [];
  const description: string[] = [];
  for (const line of block.slice(preferred ? 1 : 0)) {
    const field = /^(Preferences|Partner|Spouse|Children|Kids|Household|Family|Access|Scheduling)\s*[:—–-]\s*(.+)$/i.exec(line.trim());
    if (field) sections.push({ title: field[1], items: [field[2]] });
    else description.push(line);
  }
  const extra = description.join('\n').trim();
  if (extra) sections.push({ title: 'Good to know', items: [extra] });
  return {
    profile: {
      url: end >= 0 ? lines[end].trim() : '',
      updated: lines[start].match(/\d{4}-\d{2}-\d{2}/)?.[0] ?? '',
      preferred: preferred ?? '', communication: '', sections,
    },
    other: [...lines.slice(0, start), ...(end >= 0 ? lines.slice(end + 1) : [])].join('\n').trim(),
  };
}

function ProfileSection({ title, items }: Section) {
  const content = (
    <ul className="space-y-1.5 whitespace-pre-wrap pb-3 text-[14px] leading-5">
      {items.map((item, index) => {
        const label = item.match(/^([^:\n]{1,30}):\s+/)?.[0];
        return (
          <li key={index}>
            {label && <span className="font-medium">{label}</span>}
            {item.slice(label?.length ?? 0)}
          </li>
        );
      })}
    </ul>
  );
  if (items.length <= 3 && items.join('').length <= 240) {
    return (
      <div className="pt-2.5">
        <h4 className="mb-1 font-medium text-ink-muted">{title}</h4>
        {content}
      </div>
    );
  }
  return (
    <details className="group">
      <summary className="flex min-h-11! cursor-pointer list-none items-center justify-between gap-2 font-medium [&::-webkit-details-marker]:hidden">
        {title}
        <ChevronDown aria-hidden className="size-4 shrink-0 text-ink-muted transition-transform group-open:rotate-180 motion-reduce:transition-none" />
      </summary>
      {content}
    </details>
  );
}

type Props = { customerId: string; notes: string | null; showEmpty?: boolean };

export function ClientProfile({ customerId, notes, showEmpty }: Props) {
  const { data, isError, isPending, refetch } = useQuery<{ profile: Profile | null }>({
    queryKey: [`/api/crm/customers/${customerId}/profile`],
  });
  const legacy = splitNotes(notes ?? '');
  const profile = data?.profile ?? legacy.profile;
  const href = notionPage(profile?.url ?? '');
  const updated = Date.parse(profile?.updated ?? '');
  const other = data?.profile && legacy.profile && !legacy.profile.url ? notes : legacy.other;
  if (!profile && !other?.trim() && !isError) {
    return showEmpty ? <p className="px-4 py-3 text-small text-ink-muted">{isPending ? 'Loading profile…' : '—'}</p> : null;
  }
  return (
    <div className="divide-y divide-line text-small text-ink [overflow-wrap:anywhere]" data-testid="text-customer-notes">
      {profile && (
        <section aria-label="Client profile" className="px-4" key={customerId}>
          <div className="flex min-h-11 flex-wrap items-center justify-between gap-x-3 py-2">
            <div>
              <h3 className="text-[15px] font-semibold">Client profile</h3>
              {Number.isFinite(updated) && (
                <p className="text-xs text-ink-muted">
                  {data?.profile ? 'Updated' : 'Imported'} <time dateTime={profile.updated}>{dateFormat.format(updated)}</time>
                </p>
              )}
            </div>
            {href && (
              <a href={href} target="_blank" rel="noopener noreferrer" className="inline-flex min-h-11! items-center gap-1 font-medium text-brand hover:underline">
                Open in Notion <ArrowUpRight aria-hidden className="size-4" />
              </a>
            )}
          </div>
          <div className="divide-y divide-line">
            {profile.preferred && (
              <dl className="flex flex-wrap items-baseline justify-between gap-x-3 pb-3">
                <dt className="text-ink-muted">Preferred contact</dt>
                <dd className="min-w-0 text-[14px] font-medium">{profile.preferred}</dd>
              </dl>
            )}
            {profile.communication && <ProfileSection title="Communication" items={[profile.communication]} />}
            {profile.sections.map(({ title, items }, i) => items.length > 0 && (
              <ProfileSection key={i} title={title} items={items} />
            ))}
          </div>
        </section>
      )}
      {other?.trim() && <p className="whitespace-pre-wrap px-4 py-3 text-ink-muted">{other}</p>}
      {isError && (
        <div className="flex items-center justify-between gap-2 px-4 py-1 text-ink-muted" role="status">
          Couldn’t load the full profile.
          <Button type="button" size="sm" variant="outline" className="shrink-0" onClick={() => refetch()}>Try again</Button>
        </div>
      )}
    </div>
  );
}
