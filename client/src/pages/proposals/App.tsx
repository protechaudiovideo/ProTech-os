import { loadApp } from '@/shell/AppOpening';
import { lazy } from 'react';
import { Navigate, Link, type RouteObject } from 'react-router';
import { AppShell, RequireAuth } from './components/AppShell';
import { ButtonLink, EmptyState } from './components/ui';

export const Overview = loadApp(() => import('./pages/overview/Overview'));
const Studio = lazy(() => import('./pages/studio/Studio'));
const TranscriptDetail = lazy(() => import('./pages/studio/TranscriptDetail'));
const Opportunities = lazy(() => import('./pages/opportunities/Opportunities'));
const ReconcileHistory = lazy(async () => ({default:(await import('./pages/ProposalHistory')).ReconcileHistory}));
const ProposalHistory = lazy(async () => ({default:(await import('./pages/ProposalHistory')).ProposalHistory}));
const DToolsHistory = lazy(() => import('./pages/DToolsHistory'));
const QuotesDirectory = lazy(() => import('./pages/quotes/QuotesDirectory'));
const QuoteEditor = lazy(() => import('./pages/quotes/QuoteEditor'));
const QuotePreview = lazy(() => import('./pages/quotes/QuotePreview'));
const PublicationView = lazy(() => import('./pages/proposal/PublicationView'));
const Projects = lazy(() => import('./pages/projects/Projects'));
const ProjectDetail = lazy(() => import('./pages/projects/ProjectDetail'));
const Clients = lazy(() => import('./pages/clients/Clients'));
const Catalog = lazy(() => import('./pages/catalog/Catalog'));
const ProposalLibrary = lazy(() => import('./pages/library/ProposalLibrary'));
const Payments = lazy(() => import('./pages/payments/Payments'));
const Accounting = lazy(() => import('./pages/accounting/Accounting'));
const AgentConnections = lazy(() => import('./pages/agents/AgentConnections'));
const Settings = lazy(() => import('./pages/settings/Settings'));
const Consultations = lazy(() => import('./pages/consultations/Consultations'));
const ConsultationDetail = lazy(() => import('./pages/consultations/ConsultationDetail'));
const Engineering = lazy(() => import('./pages/engineering/Engineering'));

function NotFound() {
  return (
    <EmptyState title="Page not found" action={<ButtonLink variant="primary"><Link to="/overview">Go to Overview</Link></ButtonLink>}>
      This link does not match a page in Proposals. The record may be in another workspace or the link may be mistyped.
    </EmptyState>
  );
}

// Fieldline's routes, under /proposals in ProTech OS (see ProposalsApp). Its own /login and /setup pages are
// replaced by ProTech OS sign-in (D-07); the fictional example proposal (/studio/example) was removed (cut list A6).
export const routes: RouteObject[] = [
  {
    element: <RequireAuth />,
    children: [
      // Standalone, print-friendly views (no app chrome).
      { path: '/proposal/:publicationId', element: <PublicationView /> },
      { path: '/quotes/:quoteId/preview', element: <QuotePreview /> },
      {
        element: <AppShell />,
        children: [
          { path: '/', element: <Navigate to="/overview" replace /> },
          { path: '/overview', element: <Overview /> },
          { path: '/dashboard', element: <Navigate to="/overview" replace /> },
          { path: '/studio', element: <Studio /> },
          { path: '/assistant', element: <Navigate to="/studio" replace /> },
          { path: '/studio/:transcriptId', element: <TranscriptDetail /> },
          { path: '/consultations', element: <Consultations /> },
          { path: '/engineering', element: <Engineering /> },
          { path: '/consultations/:consultationId', element: <ConsultationDetail /> },
          { path: '/opportunities', element: <Opportunities /> },
          { path: '/quotes', element: <QuotesDirectory /> },
          { path: '/quotes/:quoteId', element: <QuoteEditor /> },
          { path: '/history', element: <ProposalHistory /> },
          { path: '/history/reconcile', element: <ReconcileHistory /> },
          { path: '/history/:kind/:id', element: <DToolsHistory /> },
          { path: '/projects', element: <Projects /> },
          { path: '/projects/:projectId', element: <ProjectDetail /> },
          { path: '/clients', element: <Clients /> },
          { path: '/catalog', element: <Catalog /> },
          { path: '/library', element: <ProposalLibrary /> },
          { path: '/payments', element: <Payments /> },
          { path: '/accounting', element: <Accounting /> },
          { path: '/agents', element: <AgentConnections /> },
          { path: '/settings', element: <Settings /> },
          { path: '*', element: <NotFound /> },
        ],
      },
    ],
  },
];
