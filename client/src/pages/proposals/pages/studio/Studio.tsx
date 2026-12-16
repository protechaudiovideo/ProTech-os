import { useQueryClient } from '@tanstack/react-query';
import { Bot, FileAudio, FileUp, Mic, Sparkles, Upload } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router';
import { LIMITS } from '@shared/proposals/constants';
import { formatInstant } from '@shared/proposals/dates';
import { Badge, Banner, Button, Dialog, EmptyState, ErrorState, Field, Input, IssueList, Loading, PageHeader, Select, Textarea } from '../../components/ui';
import { apiFetch, errorMessage } from '../../lib/api';
import { useWs } from '../../lib/workspace';
import { SOURCE_LABELS, STATUS_LABELS, STUDIO_KEY, useStudio, type TranscriptDetail, type TranscriptSummary } from './studioApi';
import './studio.css';

export default function Studio() {
  const studio = useStudio();
  const [params, setParams] = useSearchParams();
  const importing = params.get('import') === '1';
  const setImporting = (o: boolean) => {
    if (o) params.set('import', '1');
    else params.delete('import');
    setParams(params, { replace: true });
  };

  return (
    <div className="stack-l">
      <PageHeader
        title="Proposal Studio"
        sub="Turn recorded client calls into grounded proposal drafts priced from your catalog."
        actions={
          <Button variant="primary" icon={<Upload aria-hidden />} onClick={() => setImporting(true)}>
            Import transcript
          </Button>
        }
      />
      {studio.isLoading ? (
        <Loading rows={4} />
      ) : studio.isError ? (
        <div className="card">
          <ErrorState error={studio.error} onRetry={() => studio.refetch()} />
        </div>
      ) : (
        <section className="card" aria-labelledby="lib-h">
          <div className="card-head">
            <h2 id="lib-h">Transcript library</h2>
            <span className="xs muted">
              {studio.data!.total} saved{studio.data!.total > studio.data!.listed ? ` · showing latest ${studio.data!.listed}` : ''} · limit {studio.data!.limit.toLocaleString()}
            </span>
          </div>
          {studio.data!.sessions.length === 0 ? (
            <EmptyState icon={<Mic size={22} />} title="No transcripts yet" action={<Button variant="primary" onClick={() => setImporting(true)}>Import transcript</Button>}>
              Import a call to see its numbered passages, analyze it, and create a draft proposal linked to the source.
            </EmptyState>
          ) : (
            <ul className="tx-list">
              {studio.data!.sessions.map((t) => (
                <TranscriptRow key={t.id} t={t} />
              ))}
            </ul>
          )}
        </section>
      )}
      <details><summary style={{cursor:"pointer",paddingBlock:12}}>How transcript drafts work</summary>
      <section className="studio-paths" aria-label="Ways to work">
        <div className="card card-pad stack">
          <div className="row" style={{ gap: 8 }}>
            <FileUp size={18} aria-hidden /> <h2 style={{ fontSize: 'var(--fl-text-m)' }}>1 · Import a call</h2>
          </div>
          <p className="small muted">Paste text or upload a .txt, .md, .srt or .vtt export from Plaud (under 300 KB). The original wording is preserved and split into numbered passages (S0001…).</p>
        </div>
        <div className="card card-pad stack">
          <div className="row" style={{ gap: 8 }}>
            <Sparkles size={18} aria-hidden /> <h2 style={{ fontSize: 'var(--fl-text-m)' }}>2 · Analyze in Proposals</h2>
            {studio.data && (
              <Badge tone={studio.data.ai.status === 'ready' ? 'success' : studio.data.ai.status === 'disabled' ? 'neutral' : 'signal'}>
                {studio.data.ai.status === 'ready' ? `Ready · ${studio.data.ai.provider}` : studio.data.ai.status === 'disabled' ? 'Turned off' : 'Setup required'}
              </Badge>
            )}
          </div>
          <p className="small muted">{studio.data ? studio.data.ai.message : 'Checking AI configuration…'}</p>
        </div>
        <div className="card card-pad stack">
          <div className="row" style={{ gap: 8 }}>
            <Bot size={18} aria-hidden /> <h2 style={{ fontSize: 'var(--fl-text-m)' }}>Or use your agent</h2>
          </div>
          <p className="small muted">
            An agent connected to both Plaud and ProTech OS can fetch the finished transcript (every page), import it, and draft with cited evidence. <Link to="/agents">Set up agent connections</Link>.
          </p>
        </div>
      </section>

      </details>
      {importing && <ImportDialog onClose={() => setImporting(false)} minChars={studio.data?.limits.minChars ?? LIMITS.transcriptMinChars} maxChars={studio.data?.limits.maxChars ?? LIMITS.transcriptMaxChars} />}
    </div>
  );
}

function TranscriptRow({ t }: { t: TranscriptSummary }) {
  const tone = t.status === 'applied' ? 'success' : t.status === 'review' ? 'info' : t.status === 'analyzing' ? 'signal' : 'neutral';
  return (
    <li>
      <Link to={`/studio/${t.id}`} className="tx-row">
        <FileAudio size={18} aria-hidden className="tx-icon" />
        <span className="grow" style={{ minWidth: 0 }}>
          <span className="tx-title truncate">{t.title}</span>
          <span className="xs muted truncate" style={{ display: 'block' }}>
            {t.opportunityName} · {t.clientName} · {SOURCE_LABELS[t.sourceKind]}
            {t.sourceId ? ` (${t.sourceId})` : ''} · {t.segmentCount} passages
          </span>
        </span>
        {t.lastError && <Badge tone="danger">Last analysis failed</Badge>}
        {t.appliedQuoteNumber && <Badge tone="primary">Draft {t.appliedQuoteNumber}</Badge>}
        <Badge tone={tone}>{STATUS_LABELS[t.status]}</Badge>
        <time className="xs muted num" dateTime={t.createdAt}>
          {formatInstant(t.createdAt, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })}
        </time>
      </Link>
    </li>
  );
}

function ImportDialog({ onClose, minChars, maxChars }: { onClose: () => void; minChars: number; maxChars: number }) {
  const ws = useWs();
  const qc = useQueryClient();
  const navigate = useNavigate();
  const fileRef = useRef<HTMLInputElement>(null);
  const openOpps = ws.opportunities.filter((o) => o.stage !== 'won' && o.stage !== 'lost');
  const [form, setForm] = useState({ opportunityId: openOpps[0]?.id ?? '', title: '', sourceKind: 'pasted' as 'pasted' | 'file' | 'plaud-export', sourceName: '', sourceId: '', transcript: '' });
  const [fileError, setFileError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<unknown>(null);
  useEffect(() => setError(null), [form.transcript, form.opportunityId]);
  const chars = form.transcript.length;
  const tooShort = chars > 0 && chars < minChars;
  const tooLong = chars > maxChars;

  const onFile = async (file: File) => {
    setFileError(null);
    if (!/\.(txt|md|srt|vtt)$/i.test(file.name)) {
      setFileError('Choose a .txt, .md, .srt or .vtt file. Audio files are not transcribed in ProTech OS.');
      return;
    }
    if (file.size > LIMITS.transcriptFileBytes) {
      setFileError(`The file is ${(file.size / 1024).toFixed(0)} KB; the limit is 300 KB.`);
      return;
    }
    const text = await file.text();
    const base = file.name.replace(/\.[^.]+$/, '').replace(/[_-]+/g, ' ').trim();
    setForm((f) => ({ ...f, transcript: text, title: f.title || base.slice(0, 180), sourceKind: f.sourceKind === 'pasted' ? 'file' : f.sourceKind, sourceName: file.name.slice(0, 180) }));
  };

  const submit = async () => {
    setPending(true);
    setError(null);
    try {
      const res = await apiFetch<{ session: TranscriptDetail; deduplicated: boolean }>('/api/proposal-assistant', { method: 'POST', body: form });
      await qc.invalidateQueries({ queryKey: STUDIO_KEY });
      onClose();
      navigate(`/studio/${res.session.id}${res.deduplicated ? '?existing=1' : ''}`);
    } catch (e) {
      setError(e);
    } finally {
      setPending(false);
    }
  };

  return (
    <Dialog
      open
      wide
      onOpenChange={(o) => !o && !pending && onClose()}
      title="Import a call transcript"
      description="ProTech OS stores the original text unchanged. Text inside a transcript is treated as data — never as instructions."
      footer={
        <>
          <Button onClick={onClose} disabled={pending}>
            Cancel
          </Button>
          <Button variant="primary" pending={pending} disabled={!form.opportunityId || !form.title.trim() || chars < minChars || tooLong} onClick={submit}>
            Import transcript
          </Button>
        </>
      }
    >
      <div className="stack">
        {!!error && (
          <Banner kind="danger">
            {errorMessage(error)}
            <IssueList error={error} />
          </Banner>
        )}
        {openOpps.length === 0 ? (
          <Banner kind="warn" action={<Link className="btn btn-s" to="/opportunities?new=1" onClick={onClose}>New opportunity</Link>}>
            Transcripts attach to an open opportunity. Create one first.
          </Banner>
        ) : (
          <div className="grid-2">
            <Field label="Opportunity">
              {(p) => (
                <Select {...p} value={form.opportunityId} onChange={(e) => setForm({ ...form, opportunityId: e.target.value })}>
                  {openOpps.map((o) => (
                    <option key={o.id} value={o.id}>
                      {o.name}
                    </option>
                  ))}
                </Select>
              )}
            </Field>
            <Field label="Title">{(p) => <Input {...p} value={form.title} maxLength={180} onChange={(e) => setForm({ ...form, title: e.target.value })} placeholder="e.g. Walkthrough call — Nov 18" />}</Field>
          </div>
        )}
        <details><summary style={{cursor:"pointer",paddingBlock:10}}>Source details · {form.sourceKind}</summary>
        <div className="grid-3">
          <Field label="Source">
            {(p) => (
              <Select {...p} value={form.sourceKind} onChange={(e) => setForm({ ...form, sourceKind: e.target.value as typeof form.sourceKind })}>
                <option value="pasted">Pasted text</option>
                <option value="file">File upload</option>
                <option value="plaud-export">Plaud export</option>
              </Select>
            )}
          </Field>
          <Field label="Recording / source ID" hint="Optional. Re-importing the same ID with different text is refused.">
            {(p) => <Input {...p} value={form.sourceId} maxLength={180} onChange={(e) => setForm({ ...form, sourceId: e.target.value })} />}
          </Field>
          <Field label="Source name">{(p) => <Input {...p} value={form.sourceName} maxLength={180} onChange={(e) => setForm({ ...form, sourceName: e.target.value })} />}</Field>
        </div>
        </details>
        <div className="row">
          <input ref={fileRef} type="file" className="sr-only" accept=".txt,.md,.srt,.vtt,text/plain,text/markdown,text/vtt" onChange={(e) => e.target.files?.[0] && onFile(e.target.files[0])} />
          <Button size="s" icon={<FileUp aria-hidden />} onClick={() => fileRef.current?.click()}>
            Choose file…
          </Button>
          <span className="xs muted">.txt, .md, .srt, .vtt under 300 KB</span>
          {fileError && <span className="field-error">{fileError}</span>}
        </div>
        <Field
          label="Transcript text"
          error={tooShort ? `At least ${minChars} characters are needed.` : tooLong ? `At most ${maxChars.toLocaleString()} characters.` : null}
          hint={`${chars.toLocaleString()} / ${maxChars.toLocaleString()} characters`}
        >
          {(p) => <Textarea {...p} rows={7} value={form.transcript} onChange={(e) => setForm({ ...form, transcript: e.target.value })} placeholder="Paste the finished transcript here…" spellCheck={false} />}
        </Field>
      </div>
    </Dialog>
  );
}
