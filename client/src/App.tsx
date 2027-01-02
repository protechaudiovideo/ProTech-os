import { useSessionReturn } from '@/connect/links';
import { Button } from '@/components/ui/button';
import { PrivateJobAccess } from '@/pages/crm/job-access';
import { FeedbackPage, FeedbackThread } from '@/pages/admin/feedback';
import { IntegrationHealthPage } from '@/pages/admin/health';
import { Redirect, Route, Switch, useLocation } from 'wouter';
import { QueryClientProvider } from '@tanstack/react-query';
import { TooltipProvider } from '@/components/ui/tooltip';
import { Toaster } from '@/components/ui/toaster';
import { queryClient } from '@/lib/queryClient';
import { useAuth } from '@/hooks/use-auth';
import { PageRecovery } from '@/components/page-recovery';
import { PackageStartup } from '@/pages/protrack-app/PackageStartup';
import { AppOpening, AppOpeningScope, loadApp } from '@/shell/AppOpening';
import { AppShell } from '@/shell/AppShell';
import { AccountLinkPage, LoginPage, MfaPage, SetupPage } from '@/pages/auth';
import { ActivityPage } from '@/pages/activity';
import { AccountPage, HomePage, ModulePage, NotFoundPage, NotificationsPage } from '@/pages/main';
import { UsersPage } from '@/pages/admin/users';
import { InboxPage } from '@/pages/inbox';
import { RolesPage } from '@/pages/admin/roles';
import { TokensPage } from '@/pages/admin/tokens';
import { DataMovePage } from '@/pages/admin/datamove';
import { CompanyCamMovePage } from '@/pages/admin/companycam-move';
import { IntegrationsPage } from '@/pages/admin/integrations';
import { VendorCredentialsPage } from '@/pages/admin/vendor-credentials';
import { MyDayPage } from '@/pages/my-day';
import { MorePage } from '@/pages/more';
import { JobSettingsPage } from '@/pages/job-settings';
import { CustomerLinkPage } from '@/pages/customer-link';
import { CustomerDetailPage, CustomersPage } from '@/pages/crm/customers';
import { FollowUpsPage, PipelinePage } from '@/pages/crm/pipeline';
import { ProductsPage, ProjectDetailPage, ProjectsPage } from '@/pages/crm/catalog';
import { ReviewPage } from '@/pages/crm/review';
import { JobLinksPage } from '@/pages/crm/job-links';
import { BusinessRulesPage } from '@/pages/admin/business-rules';
import { AutomationsPage } from '@/pages/admin/automations';
import { useStartPage } from '@/lib/start-page';
import { SettingsHub, SettingsLayout } from '@/pages/settings-hub';
import { IntakePage } from '@/pages/intake/IntakePage';
import { IntakeClientPage } from '@/pages/intake/IntakeClientPage';
import { SignLayout } from '@/pages/sign/layout';
import SignDashboard from '@/pages/sign/dashboard';
import SignDocuments from '@/pages/sign/documents';
import SignDocumentNew from '@/pages/sign/document-new';
import SignDocumentDetail from '@/pages/sign/document-detail';
import SignTemplates from '@/pages/sign/templates';
import SignContacts from '@/pages/sign/contacts';
import SignSettings from '@/pages/sign/settings';
import SignPage from '@/pages/sign/sign';
import CalculatorApp, { calculatorRedirect } from '@/pages/calculator/CalculatorApp';
import { preparePageRecovery } from '@/lib/page-version';
import { lazy, Suspense, useEffect } from 'react';
import { BrandLogo } from '@/components/brand-logo';
import { UploadDock } from '@/pages/photos/components';

// Proposals (Fieldline) is large (editor, Stripe, drag and drop): loaded when first opened.
const ProposalsApp = loadApp(() => import('@/pages/proposals/ProposalsApp'));
const ConduitCalculator = loadApp(() => import('@/pages/conduit/ConduitCalculator'));
const ProjectsApp = loadApp(() => import('@/pages/projects-app/ProjectsApp'));
const InventoryApp = loadApp(() => import('@/pages/inventory-app/InventoryApp'));
const TimeclockApp = loadApp(() => import('@/pages/timeclock-app/TimeclockApp'));
const ProtrackApp = loadApp(() => import('@/pages/protrack-app/ProtrackApp'));
const OriginSharedApp = lazy(() => import('@/pages/origin/OriginApp').then((m) => ({ default: m.OriginSharedApp })));
const RackBuilderApp = loadApp(() => import('@/pages/rackbuilder/RackBuilderApp'));
const MessagesPage = loadApp(() => import('@/messages/Messages'));
const LayoutApp = loadApp(() => import('@/pages/layout/LayoutApp'));
const AutoSmsApp = loadApp(() => import('@/pages/autosms/AutoSmsApp'));
const MissionControlScreen = lazy(() => import('@/pages/missioncontrol/MissionControlApp').then((m) => ({ default: m.MissionControlScreen })));
const MissionControlDeviceLink = lazy(() => import('@/pages/missioncontrol/device-link'));
const BalancesApp = loadApp(() => import('@/pages/balances/BalancesApp'));
const ServiceApp = loadApp(() => import('@/pages/service/ServiceApp'));
const InvoicesPage = loadApp(async () => ({ default: (await import('@/pages/money/invoices')).InvoicesPage }));
const AccountingPage = loadApp(async () => ({ default: (await import('@/pages/money/accounting')).AccountingPage }));
const PurchasingApp = loadApp(() => import('@/pages/purchasing/PurchasingApp'));
const PaymentsPage = loadApp(async () => ({ default: (await import('@/pages/money/payments')).PaymentsPage }));
const InvoiceDetailPage = loadApp(async () => ({ default: (await import('@/pages/money/invoice-detail')).InvoiceDetailPage }));
// The client's pay page (docs/features/payments.md): Stripe's fields load only here.
const MembershipSample = lazy(() => import('@/pages/service/membership/MembershipSample').then(m=>({default:m.MembershipSample})));
const ServicePortal = lazy(() => import('@/pages/service/ServicePortal').then(m=>({default:m.ServicePortal})));
const PayPage = lazy(() => import('@/pages/pay/PayPage').then((m) => ({ default: m.PayPage })));
const ReceiptPage = lazy(() => import('@/pages/pay/PayPage').then((m) => ({ default: m.ReceiptPage })));
const PrintableInvoice = lazy(() => import('@/pages/pay/PayPage').then((m) => ({ default: m.PrintableInvoice })));
const PortalApp = lazy(() => import('@/pages/portal/PortalApp'));
const PhotosPage = loadApp(async () => ({ default: (await import('@/pages/photos/PhotosPage')).PhotosPage }));
// Files (docs/features/files.md): company folders and a folder for every customer and job.
const DriveApp = loadApp(() => import('@/pages/drive/DriveApp'));
// Parking tickets (docs/features/parking-tickets.md): photograph, read with Claude, Ben approves, Penny pays.
const ParkingApp = loadApp(() => import('@/pages/parking/ParkingApp'));
// Onboarding (Launchpad, D-49; docs/features/onboarding.md): training paths, practical sign-offs, readiness.
const OnboardingApp = loadApp(() => import('@/pages/onboarding/OnboardingApp'));
// The design-system showcase (D-45): every components/ds component in its states, for Ben and the module rebuilds.
const DesignPage = loadApp(async () => ({ default: (await import('@/pages/design')).DesignPage }));
const PROPOSALS_STANDALONE = /^\/proposals\/(proposal\/[^/]+|quotes\/[^/]+\/preview)\/?$/;

function Routes() {
  const [location] = useLocation();
  // The customer's private link page needs no login.
  const customerLink = /^\/c\/([A-Za-z0-9_-]{20,})$/.exec(location);
  if (customerLink) return <CustomerLinkPage token={customerLink[1]!} />;
  // A client's invoice and pay page (private link, no login): /pay/<token>, its receipt and its printable invoice.
  if (location === '/service-access/sample') return <Suspense fallback={<AppOpening/>}><MembershipSample /></Suspense>;
  const serviceAccess=/^\/service-access\/([A-Za-z0-9_-]{32,100})\/?$/.exec(location);
  if(serviceAccess)return <Suspense fallback={<AppOpening/>}><ServicePortal token={serviceAccess[1]}/></Suspense>;
  const payLink = /^\/pay\/([A-Za-z0-9_-]{40,60})(?:\/(invoice|receipt\/([0-9a-f-]{36})))?\/?$/.exec(location);
  if (payLink) {
    const [, token, sub, receiptId] = payLink;
    return (
      <Suspense fallback={<AppOpening />}>
        {receiptId ? <ReceiptPage token={token!} paymentId={receiptId} /> : sub === 'invoice' ? <PrintableInvoice token={token!} /> : <PayPage token={token!} />}
      </Suspense>
    );
  }
  // The client portal (one private link per job): proposals, change orders, invoices. No login.
  const portal = /^\/portal\/([A-Za-z0-9_-]{43})(\/|$)/.exec(location);
  if (portal) return <Suspense fallback={<AppOpening />}><PortalApp token={portal[1]!} /></Suspense>;
  if (location === '/job-access') return <PrivateJobAccess />;
  // A client's private intake link (D-15) also needs no login.
  const intakeLink = /^\/i\/([A-Za-z0-9_-]{20,})$/.exec(location);
  if (intakeLink) return <IntakeClientPage token={intakeLink[1]!} />;
  // A signer's private link (43-character token): no login, no ProTech OS shell.
  if (/^\/sign\/[A-Za-z0-9_-]{43}$/.test(location)) return <Route path="/sign/:token" component={SignPage} />;
  // A shared Origin project (ORG-067): public and read-only, no login.
  const originShared = /^\/origin\/shared\/([A-Za-z0-9]{10,})$/.exec(location);
  if (originShared) return <Suspense fallback={<AppOpening />}><OriginSharedApp token={originShared[1]!} /></Suspense>;
  // A TV or wall screen opening its Mission Control device link (D-30b); the token is in the URL fragment.
  if (location === '/mission-control/device') return <Suspense fallback={<AppOpening />}><MissionControlDeviceLink /></Suspense>;
  return <SignedInRoutes location={location} />;
}

function SignedInRoutes({ location }: { location: string }) {
  const { data, user, isLoading, error, refetch } = useAuth();
  useEffect(() => {
    if (user) return preparePageRecovery();
  }, [user?.id]);

  const sessionReturn = useSessionReturn(!!data && !user, !!user, !!user && user.kind !== 'device' && (user.access.crm ?? 'none') !== 'none');
  const startPage = useStartPage(user, location);
  if (error && !data) {
    return (
      <div className="flex min-h-svh items-center justify-center p-6 text-center">
        <div className="max-w-sm space-y-2">
          <BrandLogo className="mx-auto mb-4 h-12" />
          <p className="font-medium" data-testid="text-unavailable">ProTech OS is not available right now.</p>
          <Button type="button" onClick={() => void refetch()}>Try again</Button>
        </div>
      </div>
    );
  }
  if (isLoading || !data) return <AppOpening />;

  if (data.challenge) return <MfaPage challenge={data.challenge} />;

  const linkMatch = /^\/account\/([A-Za-z0-9_-]{20,})$/.exec(location);
  if (linkMatch) return <AccountLinkPage token={linkMatch[1]!} />;

  if (!user) {
    if (data.needsSetup) return location === '/setup' ? <SetupPage /> : <Redirect to="/setup" />;
    return location === '/login' ? <LoginPage /> : <Redirect to="/login" />;
  }

  // A Mission Control screen (D-30b) shows Mission Control alone, with no ProTech OS shell.
  if (user.kind === 'device') {
    if (location !== '/mission-control') return <Redirect to="/mission-control" />;
    return <Suspense fallback={<AppOpening />}><MissionControlScreen /></Suspense>;
  }

  if (sessionReturn) return <Redirect to={sessionReturn} replace />;
  if (startPage) return <Redirect to={startPage} replace />;
  const crm = (user.access.crm ?? 'none') !== 'none';
  const sign = (user.access.sign ?? 'none') !== 'none';
  const proposals = (user.access.proposals ?? 'none') !== 'none';
  const origin = (user.access.origin ?? 'none') !== 'none';
  const kgear = (user.access.kgear ?? 'none') !== 'none';
  const calculator = origin || kgear;
  const legacyDisplayHome = (user.access.missioncontrol ?? 'none') === 'none' ? '/' : '/inbox';
  // Fieldline's print-friendly proposal pages: no ProTech OS shell.
  if (proposals && PROPOSALS_STANDALONE.test(location)) return <Suspense fallback={<AppOpening />}><ProposalsApp standalone /></Suspense>;
  return (
    <AppShell>
      <SettingsLayout user={user} location={location}>
      <PageRecovery inShell><Switch>
        <Route path="/" component={HomePage} />
        <Route path="/login"><Redirect to="/" /></Route>
        <Route path="/setup"><Redirect to="/" /></Route>
        <Route path="/m/crm"><Redirect to="/customers" /></Route>
        <Route path="/m/intake"><Redirect to="/intake" /></Route>
        {(user.access.intake ?? 'none') !== 'none' && <Route path="/intake" component={IntakePage} />}
        <Route path="/m/sign"><Redirect to="/sign" /></Route>
        {sign && <Route path="/sign"><SignLayout><SignDashboard /></SignLayout></Route>}
        {sign && <Route path="/sign/documents"><SignLayout><SignDocuments /></SignLayout></Route>}
        {sign && <Route path="/sign/documents/new"><SignLayout><SignDocumentNew /></SignLayout></Route>}
        {sign && <Route path="/sign/documents/:id">{() => <SignLayout><SignDocumentDetail /></SignLayout>}</Route>}
        {sign && <Route path="/sign/templates"><SignLayout><SignTemplates /></SignLayout></Route>}
        {sign && <Route path="/sign/contacts"><SignLayout><SignContacts /></SignLayout></Route>}
        {sign && <Route path="/sign/settings"><SignLayout><SignSettings /></SignLayout></Route>}
        <Route path="/m/proposals"><Redirect to="/proposals/overview" /></Route>
        <Route path="/m/projects"><Redirect to="/jobs" /></Route>
        <Route path="/m/inventory"><Redirect to="/inventory" /></Route>
        {(user.access.inventory ?? 'none') !== 'none' && <Route path="/inventory/*?"><Suspense fallback={<AppOpening />}><InventoryApp /></Suspense></Route>}
        <Route path="/m/timeclock"><Redirect to="/timeclock" /></Route>
        {(user.access.timeclock ?? 'none') !== 'none' && <Route path="/timeclock/*?"><Suspense fallback={<AppOpening />}><TimeclockApp /></Suspense></Route>}
        <Route path="/m/protrack"><Redirect to="/protrack" /></Route>
        {(user.access.protrack ?? 'none') !== 'none' && (
          <Route path="/protrack/*?">
            <PackageStartup user={user} home={/^\/protrack\/?$/.test(location)}>
              <Suspense fallback={<AppOpening />}><ProtrackApp /></Suspense>
            </PackageStartup>
          </Route>
        )}
        {/* One "Speaker & amp calculator" (plan 5.11): Origin and KGEAR behind one switch; old addresses redirect. */}
        {(user.access.projects ?? 'none') !== 'none' && <Route path="/conduit"><Suspense fallback={<AppOpening />}><ConduitCalculator /></Suspense></Route>}
        {calculator && <Route path="/calculator/*?"><CalculatorApp /></Route>}
        {origin && <Route path="/m/origin"><Redirect to={calculatorRedirect(location)} replace /></Route>}
        {origin && <Route path="/origin/*?"><Redirect to={calculatorRedirect(location)} replace /></Route>}
        {(user.access.projects ?? 'none') !== 'none' && <Route path="/jobs/*?"><Suspense fallback={<AppOpening />}><ProjectsApp /></Suspense></Route>}
        {proposals && <Route path="/proposals/*?"><Suspense fallback={<AppOpening />}><ProposalsApp /></Suspense></Route>}
        {kgear && <Route path="/m/kgear"><Redirect to={calculatorRedirect(location)} replace /></Route>}
        {kgear && <Route path="/kgear"><Redirect to={calculatorRedirect(location)} replace /></Route>}
        <Route path="/m/rackbuilder"><Redirect to="/rack-builder" /></Route>
        {(user.access.rackbuilder ?? 'none') !== 'none' && <Route path="/rack-builder/*?"><Suspense fallback={<AppOpening />}><RackBuilderApp /></Suspense></Route>}
        {/* Layout (D-49, docs/features/layout.md): floor-plan design plans tied to jobs. */}
        <Route path="/m/layout"><Redirect to="/layout" /></Route>
        {(user.access.layout ?? 'none') !== 'none' && <Route path="/layout/*?"><Suspense fallback={<AppOpening />}><LayoutApp /></Suspense></Route>}
        <Route path="/m/autosms"><Redirect to="/auto-sms" /></Route>
        {(user.access.autosms ?? 'none') !== 'none' && <Route path="/auto-sms/*?"><Suspense fallback={<AppOpening />}><AutoSmsApp /></Suspense></Route>}
        {/* Retired display app bookmarks. Dedicated device sessions are handled before the shell. */}
        <Route path="/m/missioncontrol"><Redirect to={legacyDisplayHome} replace /></Route>
        <Route path="/mission-control/*?"><Redirect to={legacyDisplayHome} replace /></Route>
        <Route path="/m/balances"><Redirect to="/balances" /></Route>
        {(user.access.balances ?? 'none') !== 'none' && <Route path="/balances/*?"><Suspense fallback={<AppOpening />}><BalancesApp /></Suspense></Route>}
        <Route path="/m/service"><Redirect to="/service" /></Route>
        {(user.access.service ?? 'none') !== 'none' && <Route path="/service/*?"><Suspense fallback={<AppOpening />}><ServiceApp /></Suspense></Route>}
        {(user.isAdmin || (user.access.balances ?? 'none') !== 'none') && <Route path="/invoices"><Suspense fallback={<AppOpening />}><InvoicesPage /></Suspense></Route>}
        {(user.isAdmin || (user.access.balances ?? 'none') !== 'none') && <Route path="/invoices/:id">{(p) => <Suspense fallback={<AppOpening />}><InvoiceDetailPage key={p.id} id={p.id} /></Suspense>}</Route>}
        {(user.isAdmin || (user.access.balances ?? 'none') !== 'none') && <Route path="/payments"><Suspense fallback={<AppOpening />}><PaymentsPage /></Suspense></Route>}
        {(user.isAdmin || (user.access.balances ?? 'none') !== 'none') && <Route path="/accounting"><Suspense fallback={<AppOpening />}><AccountingPage /></Suspense></Route>}
        {/* Photos (CompanyCam-lite, docs/features/photos.md): Photos and Customers "view". */}
        <Route path="/m/photos"><Redirect to="/photos" /></Route>
        {crm && (user.access.photos ?? 'none') !== 'none' && <Route path="/photos/*?"><Suspense fallback={<AppOpening />}><PhotosPage /></Suspense></Route>}
        <Route path="/m/drive"><Redirect to="/files" /></Route>
        {(user.access.drive ?? 'none') !== 'none' && <Route path="/files/*?"><Suspense fallback={<AppOpening />}><DriveApp /></Suspense></Route>}
        <Route path="/m/parkingtickets"><Redirect to="/parking-tickets" /></Route>
        {(user.access.parkingtickets ?? 'none') !== 'none' && <Route path="/parking-tickets/*?"><Suspense fallback={<AppOpening />}><ParkingApp /></Suspense></Route>}
        <Route path="/m/onboarding"><Redirect to="/onboarding" /></Route>
        {(user.access.onboarding ?? 'none') !== 'none' && <Route path="/onboarding/*?"><Suspense fallback={<AppOpening />}><OnboardingApp /></Suspense></Route>}
        <Route path="/m/purchasing"><Redirect to="/purchasing" /></Route>
        {(user.access.purchasing ?? 'none') !== 'none' && <Route path="/purchasing/*?"><Suspense fallback={<AppOpening />}><PurchasingApp /></Suspense></Route>}
        <Route path="/m/:key">{(p) => <ModulePage moduleKey={p.key} />}</Route>
        {crm && <Route path="/customers" component={CustomersPage} />}
        {crm && <Route path="/customers/:id">{(p) => <CustomerDetailPage key={p.id} id={p.id} />}</Route>}
        {crm && <Route path="/pipeline" component={PipelinePage} />}
        {crm && <Route path="/follow-ups" component={FollowUpsPage} />}
        {crm && <Route path="/projects" component={ProjectsPage} />}
        {crm && <Route path="/projects/:id">{(p) => <ProjectDetailPage key={p.id} id={p.id} />}</Route>}
        {crm && <Route path="/products" component={ProductsPage} />}
        {crm && <Route path="/crm/review" component={ReviewPage} />}
        {/* D-51: the old "D-Tools and review" address now opens the review list; the D-Tools import is gone. */}
        <Route path="/crm/d-tools"><Redirect to="/crm/review" /></Route>
        {(user.access.crm ?? 'none') === 'manage' && <Route path="/crm/job-links" component={JobLinksPage} />}
        {(user.access.missioncontrol ?? 'none') !== 'none' && <Route path="/inbox"><InboxPage /></Route>}
        {(user.access.missioncontrol ?? 'none') !== 'none' && <Route path="/inbox/answered"><InboxPage settled /></Route>}
        <Route path="/feedback"><FeedbackPage mine /></Route>
        <Route path="/feedback/:id">{p => <FeedbackThread key={p.id} id={p.id} admin={user.isAdmin} />}</Route>
        <Route path="/messages"><Suspense fallback={<AppOpening />}><MessagesPage /></Suspense></Route>
        <Route path="/notifications" component={NotificationsPage} />
        <Route path="/account" component={AccountPage} />
        <Route path="/activity/:app" component={ActivityPage} />
        <Route path="/settings/notifications/:app" component={SettingsHub} />
        <Route path="/settings/:group?" component={SettingsHub} />
        {/* Phones: the tab bar's More (everything this person can open), and the design-system showcase. */}
        <Route path="/more" component={MorePage} />
        <Route path="/design"><Suspense fallback={<AppOpening />}><DesignPage /></Suspense></Route>
        {user.isAdmin && <Route path="/admin/feedback"><FeedbackPage /></Route>}
        {user.isAdmin && <Route path="/admin/users" component={UsersPage} />}
        {user.isAdmin && <Route path="/admin/roles" component={RolesPage} />}
        {user.isAdmin && <Route path="/admin/tokens" component={TokensPage} />}
        {user.isAdmin && <Route path="/admin/data-move" component={DataMovePage} />}
        {/* D-51: the D-Tools move-out page is gone; its old address opens Data move. */}
        {user.isAdmin && <Route path="/admin/data-move/dtools"><Redirect to="/admin/data-move" /></Route>}
        {user.isAdmin && <Route path="/admin/data-move/companycam" component={CompanyCamMovePage} />}
        {user.isAdmin && <Route path="/admin/business-rules" component={BusinessRulesPage} />}
        {user.isAdmin && <Route path="/admin/health" component={IntegrationHealthPage} />}
        {user.isAdmin && <Route path="/admin/integrations" component={IntegrationsPage} />}
        {user.isAdmin && <Route path="/admin/vendor-credentials" component={VendorCredentialsPage} />}
        {/* Automations: admins switch rules; project managers (Projects manage) can read them. */}
        {(user.isAdmin || user.access.projects === 'manage') && <Route path="/admin/automations" component={AutomationsPage} />}
        {crm && (user.isAdmin || ['edit', 'manage'].includes(user.access.projects ?? 'none')) && <Route path="/my-day" component={MyDayPage} />}
        {crm && (user.isAdmin || user.access.projects === 'manage') && <Route path="/job-settings" component={JobSettingsPage} />}
        <Route component={NotFoundPage} />
      </Switch></PageRecovery>
      </SettingsLayout>
      {/* Photos waiting to upload (kept on the device until they are sent). */}
      {crm && (user.access.photos ?? 'none') !== 'none' && <UploadDock />}
    </AppShell>
  );
}

export default function App() {
  return (
    <QueryClientProvider client={queryClient}>
      <TooltipProvider>
        <PageRecovery><AppOpeningScope><Routes /></AppOpeningScope></PageRecovery>
        <Toaster />
      </TooltipProvider>
    </QueryClientProvider>
  );
}
