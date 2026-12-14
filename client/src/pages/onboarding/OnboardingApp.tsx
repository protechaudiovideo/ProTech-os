// Onboarding (Launchpad brought into ProTech OS, D-49; docs/features/onboarding.md). View = your own training,
// edit = mentor sign-offs, manage = everyone (paths, readiness, content). The server checks every action again.
import { Route, Switch } from 'wouter';
import { NotFoundPage } from '../main';
import { useOnbAccess } from './common';
import { HomePage } from './home';
import { EquipmentPage, HelpDetailPage, HelpPage, LibraryItemPage, LibraryPage, NewHelpPage, TeamPage, ToolsPage } from './learner';
import { AuditPage, ContentItemPage, ContentPage, PoliciesPage } from './manage';
import { PeoplePage, PersonPage, PracticalPage, ReviewsPage } from './people';
import { StepPage } from './step';

const uuid = (id: string) => /^[0-9a-f-]{36}$/i.test(id);

export default function OnboardingApp() {
  const a = useOnbAccess();
  return (
    <Switch>
      <Route path="/onboarding" component={HomePage} />
      <Route path="/onboarding/step/:id">{(p) => (uuid(p.id) ? <StepPage key={p.id} id={p.id} /> : <NotFoundPage />)}</Route>
      <Route path="/onboarding/library" component={LibraryPage} />
      <Route path="/onboarding/library/:id">{(p) => (uuid(p.id) ? <LibraryItemPage key={p.id} id={p.id} /> : <NotFoundPage />)}</Route>
      <Route path="/onboarding/tools" component={ToolsPage} />
      <Route path="/onboarding/help" component={HelpPage} />
      <Route path="/onboarding/help/new" component={NewHelpPage} />
      <Route path="/onboarding/help/:id">{(p) => (uuid(p.id) ? <HelpDetailPage key={p.id} id={p.id} /> : <NotFoundPage />)}</Route>
      <Route path="/onboarding/equipment" component={EquipmentPage} />
      <Route path="/onboarding/team" component={TeamPage} />
      {a.mentor && <Route path="/onboarding/people" component={PeoplePage} />}
      {a.mentor && <Route path="/onboarding/people/:id">{(p) => (uuid(p.id) ? <PersonPage key={p.id} id={p.id} /> : <NotFoundPage />)}</Route>}
      {a.mentor && <Route path="/onboarding/practicals/:id">{(p) => (uuid(p.id) ? <PracticalPage key={p.id} id={p.id} /> : <NotFoundPage />)}</Route>}
      {a.mentor && <Route path="/onboarding/reviews" component={ReviewsPage} />}
      {a.manage && <Route path="/onboarding/content" component={ContentPage} />}
      {a.manage && <Route path="/onboarding/content/:id">{(p) => (uuid(p.id) ? <ContentItemPage key={p.id} id={p.id} /> : <NotFoundPage />)}</Route>}
      {a.manage && <Route path="/onboarding/policies" component={PoliciesPage} />}
      {a.manage && <Route path="/onboarding/audit" component={AuditPage} />}
      <Route component={NotFoundPage} />
    </Switch>
  );
}
