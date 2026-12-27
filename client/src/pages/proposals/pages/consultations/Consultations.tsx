// Proposals → Consultations (docs/features/consultations.md CNS-060): recordings from the Plaud pin (or uploaded /
// pasted), their status, customer and any draft proposal made from them. Phone-friendly: the table becomes
// stacked rows on narrow screens.
import { Table } from '@/components/ui/table';
import { useQueryClient } from '@tanstack/react-query';
import { FileAudio, Link2, Mic, Plus, Upload } from 'lucide-react';
import { useRef, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router';
import { Badge, Banner, Button, Dialog, EmptyState, ErrorState, Field, Input, Loading, PageHeader, Segmented, Textarea } from '../../components/ui';
import { errorMessage } from '../../lib/api';
import { osFetch } from '../../lib/osApi';
import { NOTES_ONLY, type ConsultationDetail } from '@shared/consultations';
import { CONSULTATIONS_KEY, minutes, STATUS_TONE, uploadRecording, useConsultations, when } from './api';
import { EstimatorPerformance } from './EstimatorPerformance';
import { EstimatingPreferences } from './EstimatingPreferences';
import './consultations.css';

export default function Consultations() {
  const list = useConsultations();
  const flow = list.data?.automation;
  const intake = flow?.enabled && flow.receiver;
  const delivery = flow?.lastRecordingAt;

  const [params, setParams] = useSearchParams();
  const adding = params.get('new') === '1';
  const setAdding = (o: boolean) => {
    if (o) params.set('new', '1');
    else params.delete('new');
    setParams(params, { replace: true });
  };

  return (
    <div className="stack-l" data-testid="page-consultations">
      <PageHeader
        title="Consultations"
        sub="New PLAUD consultations and site visits can become internal drafts. [Client] recordings stay as notes."
        actions={<><Button variant="primary" icon={<Plus aria-hidden />} onClick={() => setAdding(true)} data-testid="button-new-consultation">Add a consultation</Button><EstimatorPerformance /></>}
      />
      {flow && <section className="card card-pad stack" data-testid="consultation-automation" aria-label="Recording automation">
        <div className="row cns-between">
          <h2 className="cns-h">Recording automation</h2>
          <span className="small muted">{delivery ? 'Last recording · ' + when(delivery) : 'No recording received yet'}</span>
        </div>
        <div className="cns-sub">
          <Badge tone={intake && delivery ? 'success' : 'signal'}>Plaud · {intake ? (delivery ? 'Delivery recorded' : 'Waiting for delivery') : 'Setup needed'}</Badge>
          <Badge tone={flow.openai ? 'success' : 'signal'}>OpenAI · {flow.openai ? 'Enabled' : 'Test required'}</Badge>
          <Badge tone={flow.calendar ? 'success' : 'neutral'}>Google Calendar · {flow.calendar ? 'Connected' : 'Not connected'}</Badge>
          <Badge tone={flow.deepgram ? 'success' : 'neutral'}>Deepgram · {flow.deepgram ? 'Available' : 'Transcript required'}</Badge>
        </div>
        {(!intake || !delivery || !flow.openai) && <p className="small muted">{!intake
          ? 'An admin can enable the Plaud receiver in Integrations. Connect transcript delivery to that address in Plaud or Zapier.'
          : !flow.openai ? 'Test the Sales key in Admin → Integrations to enable drafting.'
          : 'Waiting for a new Plaud transcript. Check the destination in your Plaud or Zapier automation.'}</p>}
      </section>}
      <EstimatingPreferences />
      {list.isLoading ? (
        <Loading rows={4} />
      ) : list.isError ? (
        <ErrorState error={list.error} onRetry={() => list.refetch()} />
      ) : !list.data?.items.length ? (
        <div className="card">
          <EmptyState icon={<Mic size={22} />} title="No consultations yet">
            Upload a recording or paste a transcript to start a draft manually.
          </EmptyState>
        </div>
      ) : (
        <div className="card table-wrap">
          <Table layout="directory" density="compact" phoneCards>
            <thead>
              <tr>
                <th>Consultation</th>
                <th>Customer</th>
                <th>Status</th>
                <th>Draft</th>
              </tr>
            </thead>
            <tbody>
              {list.data.items.map((c) => (
                <tr key={c.id} data-testid={`row-consultation-${c.id}`}>
                  <td>
                    <Link className="rowlink" to={`/consultations/${c.id}`}>{c.title}</Link>
                    <div className="xs muted">{[when(c.recordedAt ?? c.createdAt), minutes(c.durationSeconds), c.sourceLabel].filter(Boolean).join(' · ')}</div>
                  </td>
                  <td data-phone="meta" data-label="Customer">{c.customer?.name ?? <Link to={`/consultations/${c.id}`}>Choose client</Link>}</td>
                  <td data-phone="meta" data-label="Status">
                    <Badge tone={c.statusLabel === 'Incomplete estimate' ? 'signal' : STATUS_TONE[c.status]}>{c.statusLabel}</Badge>
                    {c.statusReason && c.statusReason !== NOTES_ONLY && c.status !== 'draft_ready' && <div className="xs muted cns-reason">{c.statusReason}</div>}
                  </td>
                  <td data-phone="meta" data-label="Draft">
                    {c.quote ? <Link to={`/quotes/${c.quote.id}`}>{c.quote.label}</Link> : <span className="muted">—</span>}
                    {c.openQuestions > 0 && <div className="xs muted">{c.openQuestions} open question{c.openQuestions === 1 ? '' : 's'}</div>}
                  </td>
                </tr>
              ))}
            </tbody>
          </Table>
        </div>
      )}
      {adding && <AddConsultationDialog onClose={() => setAdding(false)} />}
    </div>
  );
}

type Mode = 'paste' | 'upload' | 'link';

function AddConsultationDialog({ onClose }: { onClose: () => void }) {
  const [mode, setMode] = useState<Mode>('paste');
  const [title, setTitle] = useState('');
  const [transcript, setTranscript] = useState('');
  const [link, setLink] = useState('');
  const [file, setFile] = useState<File | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const navigate = useNavigate();
  const qc = useQueryClient();

  const submit = async () => {
    setBusy(true);
    setError(null);
    try {
      const name = title.trim() || (file ? file.name.replace(/\.[^.]+$/, '') : 'Consultation');
      let res: ConsultationDetail;
      if (mode === 'upload') {
        if (!file) throw new Error('Choose the recording file.');
        res = await uploadRecording(file, name);
      } else {
        res = await osFetch<ConsultationDetail>('/consultations', { body: mode === 'paste' ? { title: name, transcript } : { title: name, audioUrl: link.trim() } });
      }
      await qc.invalidateQueries({ queryKey: CONSULTATIONS_KEY });
      onClose();
      navigate(`/consultations/${res.id}`);
    } catch (e) {
      setError(e);
      setBusy(false);
    }
  };

  return (
    <Dialog
      open
      wide
      onOpenChange={(o) => !o && !busy && onClose()}
      title="Add a consultation"
      description="Save notes for your team. Audio needs Deepgram for transcription. You can request a draft separately when available."
      footer={
        <>
          <Button onClick={onClose} disabled={busy}>Cancel</Button>
          <Button variant="primary" pending={busy} onClick={() => void submit()} data-testid="button-add-consultation"
            disabled={mode === 'paste' ? transcript.trim().length < 40 : mode === 'upload' ? !file : !link.trim()}>
            {busy ? 'Saving…' : 'Save notes'}
          </Button>
        </>
      }
    >
      <div className="stack">
        {!!error && <Banner kind="danger">{errorMessage(error)}</Banner>}
        <Segmented<Mode> className="consultation-mode"
          label="How to add it"
          value={mode}
          onChange={setMode}
          options={[
            { id: 'paste', label: <span aria-label="Paste transcript">Paste</span> },
            { id: 'upload', label: <span aria-label="Upload recording">Upload</span> },
            { id: 'link', label: <span aria-label="Recording link">Link</span> },
          ]}
        />
        <Field label="Title" hint="For example “Consultation - Jane Smith”. A customer named here is suggested.">
          {(p) => <Input {...p} value={title} onChange={(e) => setTitle(e.target.value)} maxLength={200} data-testid="input-consultation-title" />}
        </Field>
        {mode === 'paste' && (
          <Field label="Transcript" hint="Speaker labels help (“Speaker 1: …”). Plaud’s text export works as is.">
            {(p) => <Textarea {...p} rows={10} value={transcript} onChange={(e) => setTranscript(e.target.value)} data-testid="input-consultation-transcript" />}
          </Field>
        )}
        {mode === 'upload' && (
          <Field label="Recording" hint="mp3, m4a, wav, webm, ogg or flac, up to 4 MB. For longer recordings use a link or paste the transcript.">
            {(p) => <Input {...p} ref={fileRef} type="file" accept="audio/*" onChange={(e) => setFile(e.target.files?.[0] ?? null)} />}
          </Field>
        )}
        {mode === 'link' && (
          <Field label="Link to the recording" hint="An https link Deepgram can download (for example a shared file link).">
            {(p) => <Input {...p} type="url" placeholder="https://" value={link} onChange={(e) => setLink(e.target.value)} />}
          </Field>
        )}
      </div>
    </Dialog>
  );
}
