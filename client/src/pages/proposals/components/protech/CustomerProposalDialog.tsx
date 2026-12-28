import { formatPhone } from '@shared/phone';
import { ClientResult, ClientResults } from '@/components/ds/client-result';
// "New for a customer" (plan 5.9): pick a CRM customer (no second customer record is made), name the project,
// choose the crew and payment terms; ProTech OS makes the client link, the opportunity and the proposal with the
// pricing rules applied.
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Search } from 'lucide-react';
import { useState } from 'react';
import { useNavigate } from 'react-router';
import { Banner, Button, Dialog, Field, Input, Select } from '../ui';
import { errorMessage } from '../../lib/api';
import { WORKSPACE_KEY } from '../../lib/workspace';
import { osFetch, type CustomerHit } from '../../lib/osApi';

// The two creation flows use different API keys for the same schedules.
export function ConstructionOptions({ existing, newBuild }: { existing: string; newBuild: string }) {
  return (
    <>
      <option value={existing} aria-label="Existing home or other (50/40/10)">Existing / other (50/40/10)</option>
      <option value={newBuild} aria-label="New construction (30/30/30/10)">New build (30/30/30/10)</option>
    </>
  );
}

export function CustomerProposalDialog({ onClose }: { onClose: () => void }) {
  const [q, setQ] = useState('');
  const [picked, setPicked] = useState<CustomerHit | null>(null);
  const [name, setName] = useState('');
  const [crew, setCrew] = useState<'with_alman' | 'standard'>('with_alman');
  const [terms, setTerms] = useState<'standard' | 'newConstruction'>('standard');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const navigate = useNavigate();
  const qc = useQueryClient();
  const hits = useQuery({ queryKey: ['os-customers', q], queryFn: () => osFetch<{ customers: CustomerHit[] }>(`/customers?q=${encodeURIComponent(q)}`) });

  const create = async () => {
    if (!picked) return;
    setBusy(true);
    setError(null);
    try {
      const res = await osFetch<{ quoteId: string }>('/proposals', { body: { customerId: picked.id, name: name.trim() || `${picked.name} project`, crew, paymentTermsKey: terms } });
      await qc.invalidateQueries({ queryKey: WORKSPACE_KEY });
      onClose();
      navigate(`/quotes/${res.quoteId}?tab=quoting`);
    } catch (e) {
      setError(e);
      setBusy(false);
    }
  };

  return (
    <Dialog
      open
      onOpenChange={(o) => !o && onClose()}
      title="New proposal for a client"
      description="Uses the existing record in Clients and applies ProTech’s pricing rules."
      footer={
        <>
          <Button onClick={onClose}>Cancel</Button>
          <Button variant="primary" pending={busy} disabled={!picked} onClick={() => void create()} data-testid="button-create-customer-proposal">
            Create proposal
          </Button>
        </>
      }
    >
      <div className="stack">
        {!!error && <Banner kind="danger">{errorMessage(error)}</Banner>}
        <Field label="Client">
          {(p) => (
            <div className="input-affix">
              <Search size={15} className="affix" aria-hidden />
              <Input {...p} placeholder="Search by name, email or phone" value={q} onChange={(e) => { setQ(e.target.value); setPicked(null); }} data-testid="input-customer-search" />
            </div>
          )}
        </Field>
        <ClientResults role="listbox" aria-label="Clients">
          {(hits.data?.customers ?? []).map((c) => (
            <li key={c.id} role="presentation">
              <ClientResult
                role="option"
                aria-selected={picked?.id === c.id}
                displayName={c.name}
                detail={[c.email, formatPhone(c.phone), c.address].filter(Boolean).join(' · ') || 'No contact details'}
                onClick={() => { setPicked(c); if (!name) setName(`${c.name} project`); }}
                data-testid={`option-customer-${c.id}`}
              />
            </li>
          ))}
          {hits.data && hits.data.customers.length === 0 && <li className="small muted">No matching clients. Add the client in Clients first.</li>}
        </ClientResults>
        <Field label="Project name">{(p) => <Input {...p} value={name} onChange={(e) => setName(e.target.value)} maxLength={120} data-testid="input-proposal-name" />}</Field>
        <div className="os-proposal-fields">
          <Field label="Crew (sets labor rate)">
            {(p) => (
              <Select {...p} value={crew} onChange={(e) => setCrew(e.target.value as typeof crew)} data-testid="select-new-crew">
                <option value="with_alman">With Alman</option>
                <option value="standard">Mike and Jules</option>
              </Select>
            )}
          </Field>
          <Field label="Construction type">
            {(p) => (
              <Select {...p} value={terms} onChange={(e) => setTerms(e.target.value as typeof terms)} data-testid="select-new-terms">
                <ConstructionOptions existing="standard" newBuild="newConstruction" />
              </Select>
            )}
          </Field>
        </div>
      </div>
    </Dialog>
  );
}
