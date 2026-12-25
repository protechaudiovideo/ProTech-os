// What a client sees from their private intake link (D-15): the same questionnaire, without the
// staff-only PM recon section and without staff notes. No login.
import { useCallback, useEffect, useState } from 'react';
import { get } from '@/lib/api';
import { Button } from '@/components/ui/button';
import { Header, SECTIONS, SectionsView, Sidebar, StatusTags, sendJson, useAutosave, useSection, type Answer, type Answers } from './Questionnaire';

interface ClientIntake { name: string; sections: string[]; answers: Answers; secretsEnabled: boolean }

export function IntakeClientPage({ token }: { token: string }) {
  return <ClientQuestionnaire key={token} token={token} />;
}

function ClientQuestionnaire({ token }: { token: string }) {
  const [data, setData] = useState<ClientIntake | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [answers, setAnswers] = useState<Answers>({});
  const { sectionIndex, sidebarOpen, setSidebarOpen, goto, sectionsButton, compact, closeSections } = useSection();
  const url = `/api/public/intake/${token}`;
  const save = useCallback(async (p: Record<string, Answer | null>, opts?: { keepalive?: boolean }) => {
    try {
      await sendJson('PATCH', url, { answers: p }, opts?.keepalive);
    } catch (e) {
      // A revoked link must stop retries and remove the earlier site's answers.
      if (!(e instanceof Error) || !('status' in e) || e.status !== 404) throw e;
      setError(e.message);
      setData(null);
      setAnswers({});
    }
  }, [url]);
  const autosave = useAutosave(save);

  useEffect(() => {
    get<ClientIntake>(url).then((d) => { setData(d); setAnswers(d.answers); }, (e: Error & { status?: number }) => setError(e.message));
  }, [url]);

  if (error) {
    return (
      <div className="intake" style={{ minHeight: '100svh', margin: 0 }}>
        <main className="main"><Header name={null} /><div className="empty-state" data-testid="text-intake-link-invalid"><h2>Link not active</h2><p>{error}</p></div></main>
      </div>
    );
  }
  if (!data) return <div className="p-6" role="status">Opening questionnaire…</div>;
  const sections = SECTIONS.filter((s) => data.sections.includes(s.id));
  return (
    <div className="intake intake-client" style={{ minHeight: '100svh', margin: 0 }} data-testid="page-intake-client">
      <div className="app">
        <Sidebar
          open={sidebarOpen} sections={sections} answers={answers} sectionIndex={sectionIndex}
          onClose={compact ? closeSections : undefined}
          onSection={(i) => { goto(i); if (sidebarOpen) closeSections(); }}
          footer={<Button variant="outline" onClick={() => window.print()}>Print or save as PDF</Button>}
        >
          <div className="project-switcher"><label>Your project</label><div className="customer-link">{data.name}</div></div>
        </Sidebar>
        <main className="main" inert={sidebarOpen}>
          <Button type="button" variant="outline" ref={sectionsButton} className="sections-trigger"
            aria-controls="intake-sections" aria-expanded={sidebarOpen} onClick={() => setSidebarOpen(true)}>Sections</Button>
          <Header name={data.name} />
          <SectionsView
            sections={sections} sectionIndex={sectionIndex} answers={answers} onSection={goto} notesField="clientNotes" secretsDisabled={!data.secretsEnabled}
            onAnswer={(qid, a) => { setAnswers((prev) => ({ ...prev, [qid]: a })); autosave.queue(qid, a); }}
          />
        </main>
      </div>
      <StatusTags status={autosave.status} />
    </div>
  );
}
