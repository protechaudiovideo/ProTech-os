// ProTrack → Packages, phone first on the design system (D-45; docs/features/protrack.md, "Changed (D-45
// redesign)"). The page header says where packages come from and when email was last checked (with Check now), and
// three headline numbers that filter the list: arriving today, in transit, problems. Under it: Active / Processed /
// Returns, then search and Filter (status, carrier, label). Active packages sit in groups (Needs a look, Delivered,
// Out for delivery, Arriving, Waiting for tracking) as plain rows that open the package. "Select" in the header turns
// the rows into checkboxes with an action bar (Process, Add label, Delete; Mark active on Processed). The phone's +
// button takes a photo of a box into Received photos; Add package is in the header.
import { useEffect, useMemo, useRef, useState } from "react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { useLocation } from "wouter";
import { Camera, CheckCheck, Download, Filter, Images, Package as PackageIcon, Plus, RefreshCw, RotateCcw, Search, Tags, Trash2, X } from "lucide-react";
import { BottomSheet, EmptyState, ListGroup, ListRow, PageHeader, useFab, useIsPhone, type HeadlineNumber } from "@/components/ds";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { DropdownMenuItem } from "@/components/ui/dropdown-menu";
import { useToast } from "@/hooks/use-toast";
import { cn } from "@/lib/utils";
import { queryClient, apiRequest } from "@/pages/protrack-app/lib/queryClient";
import { formatDateEST } from "@/pages/protrack-app/lib/date-utils";
import { AddPackageForm } from "@/pages/protrack-app/components/add-package-form";
import { PackageDetail } from "@/pages/protrack-app/components/package-detail";
import { PackageRow, PackageRowSkeleton } from "@/pages/protrack-app/components/package-row";
import { PackagesSegmented, ProtrackMenu, usePackageCounts } from "@/pages/protrack-app/components/packages-chrome";
import { ChoiceList, ChoiceRow, ConfirmSheet, ProcessSheet } from "@/pages/protrack-app/components/sheets";
import { useReceivedPhotoCapture } from "@/pages/protrack-app/hooks/use-received-photo";
import { usePackageParam } from "@/pages/protrack-app/hooks/use-package-param";
import { GROUP_ORDER, GROUP_TITLES, arrivingToday, compareInGroup, groupOf, type GroupKey } from "@/pages/protrack-app/lib/package-status";
import type { Carrier, Label, PackageStatus, PackageWithLabels, UnassignedPhoto } from "@shared/schema/protrack";

const PROCESSED_PAGE_SIZE = 20;

interface ProcessedPackagesPage { packages: PackageWithLabels[]; total: number; page: number; pageSize: number; totalPages: number }
interface EmailSyncSettings { lastEmailScan: string | null }

type StatusFilter = "all" | "today" | PackageStatus;
type View = "active" | "processed";

const STATUS_FILTERS: Array<{ value: StatusFilter; label: string }> = [
  { value: "all", label: "All active" },
  { value: "today", label: "Arriving today" },
  { value: "out_for_delivery", label: "Out for delivery" },
  { value: "in_transit", label: "In transit" },
  { value: "pending", label: "Waiting for tracking" },
  { value: "delivered", label: "Delivered" },
  { value: "exception", label: "Exception" },
  { value: "canceled", label: "Canceled" },
];
const CARRIERS: Array<{ value: Carrier | "all"; label: string }> = [
  { value: "all", label: "All carriers" },
  { value: "fedex", label: "FedEx" },
  { value: "ups", label: "UPS" },
  { value: "usps", label: "USPS" },
  { value: "amazon", label: "Amazon" },
  { value: "other", label: "Other" },
];

export default function Home() {
  const { toast } = useToast();
  const phone = useIsPhone();
  const [, navigate] = useLocation();
  const params = new URLSearchParams(window.location.search);
  const [view, setViewState] = useState<View>(() => (params.get("view") === "processed" ? "processed" : "active"));
  // Today and the shell's search link here with ?q=<tracking number or PO> (TOD-041).
  const [search, setSearch] = useState(() => params.get("q") ?? "");
  const [debouncedSearch, setDebouncedSearch] = useState(search.trim());
  const [statusFilter, setStatusFilter] = useState<StatusFilter>("all");
  const [carrierFilter, setCarrierFilter] = useState<Carrier | "all">("all");
  const [labelFilter, setLabelFilter] = useState<string | null>(null);
  const [processedPage, setProcessedPage] = useState(1);
  const [selectMode, setSelectMode] = useState(false);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [sheet, setSheet] = useState<null | "add" | "filters" | "process" | "delete" | "label">(null);
  const [isExporting, setIsExporting] = useState(false);
  const [openId, openPackage, closePackage] = usePackageParam();
  const listTop = useRef<HTMLDivElement>(null);

  const setView = (v: View) => {
    setViewState(v);
    const u = new URL(window.location.href);
    if (v === "processed") u.searchParams.set("view", "processed"); else u.searchParams.delete("view");
    window.history.replaceState(window.history.state, "", u);
  };

  useEffect(() => {
    const t = window.setTimeout(() => setDebouncedSearch(search.trim()), 300);
    return () => window.clearTimeout(t);
  }, [search]);
  useEffect(() => {
    setProcessedPage(1);
    setSelected(new Set());
    setSelectMode(false);
  }, [search, statusFilter, carrierFilter, labelFilter, view]);

  const { data: packages = [], isLoading: activeLoading } = useQuery<PackageWithLabels[]>({
    queryKey: ["/api/packages", "active"],
    refetchInterval: 30000,
    refetchOnWindowFocus: true,
  });
  const { data: counts } = usePackageCounts();
  const { data: emailSettings, isLoading: emailLoading, isError: emailError } = useQuery<EmailSyncSettings>({
    queryKey: ["/api/email/settings"],
    refetchInterval: 30000,
    refetchOnWindowFocus: true,
  });
  const { data: labels = [] } = useQuery<Label[]>({ queryKey: ["/api/labels"] });
  const { data: unassigned = [] } = useQuery<UnassignedPhoto[]>({ queryKey: ["/api/unassigned-photos"], refetchInterval: 60000 });

  const processedQuery = useMemo(() => {
    const p = new URLSearchParams({ page: String(processedPage), limit: String(PROCESSED_PAGE_SIZE) });
    if (debouncedSearch) p.set("search", debouncedSearch);
    if (carrierFilter !== "all") p.set("carrier", carrierFilter);
    if (labelFilter) p.set("label", labelFilter);
    return p.toString();
  }, [processedPage, debouncedSearch, carrierFilter, labelFilter]);
  const { data: processedData, isLoading: processedLoading, isFetching: processedFetching } = useQuery<ProcessedPackagesPage>({
    queryKey: ["/api/packages", "processed", processedQuery],
    queryFn: async () => (await apiRequest("GET", `/api/packages/processed?${processedQuery}`)).json(),
    enabled: view === "processed",
    refetchInterval: 30000,
    refetchOnWindowFocus: true,
  });
  useEffect(() => {
    if (processedData && processedData.totalPages > 0 && processedPage > processedData.totalPages) setProcessedPage(processedData.totalPages);
  }, [processedData, processedPage]);
  const processedPackages = processedData?.packages ?? [];
  const isLoading = view === "processed" ? processedLoading : activeLoading;

  // Email check, then carrier refresh, one after the other (TRK-016).
  const sync = useMutation({
    mutationFn: async () => {
      const scan = await apiRequest("POST", "/api/email/scan").then((r) => r.json()).catch(() => ({ packagesFound: 0 }));
      const refresh = await apiRequest("POST", "/api/packages/refresh-all").then((r) => r.json()).catch(() => ({ refreshed: 0 }));
      return { scan, refresh };
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/packages"] });
      queryClient.invalidateQueries({ queryKey: ["/api/admin/audit-logs"] });
    },
    onError: () => toast({ title: "Couldn't check now", description: "Try again in a minute.", variant: "destructive" }),
    onSettled: () => queryClient.invalidateQueries({ queryKey: ["/api/email/settings"] }),
  });

  const endSelect = () => { setSelectMode(false); setSelected(new Set()); };
  const bulkDelete = useMutation({
    mutationFn: async (ids: string[]) => (await apiRequest("POST", "/api/packages/bulk-delete", { packageIds: ids })).json(),
    onSuccess: (_d, ids) => {
      queryClient.invalidateQueries({ queryKey: ["/api/packages"] });
      queryClient.invalidateQueries({ queryKey: ["/api/admin/audit-logs"] });
      toast({ title: ids.length === 1 ? "Package deleted" : `${ids.length} packages deleted` });
      setSheet(null);
      endSelect();
    },
    onError: () => toast({ title: "Couldn't delete", description: "Try again.", variant: "destructive" }),
  });
  const bulkUnarchive = useMutation({
    mutationFn: async (ids: string[]) => (await apiRequest("POST", "/api/packages/bulk-unarchive", { packageIds: ids })).json(),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/packages"] });
      queryClient.invalidateQueries({ queryKey: ["/api/admin/audit-logs"] });
      toast({ title: "Back in Active", description: "The selected packages are active again." });
      endSelect();
    },
    onError: () => toast({ title: "Couldn't restore", description: "Try again.", variant: "destructive" }),
  });
  // Add one label to every selected package. Only the label: the one-package rule that renames a package to
  // "<Label> Package" (TRK-032) is not applied in bulk, so names that came from emails are never overwritten at once.
  const bulkLabel = useMutation({
    mutationFn: async (label: Label) => {
      const list = view === "processed" ? processedPackages : packages;
      for (const id of selected) {
        if (list.find((x) => x.id === id)?.labels?.some((l) => l.id === label.id)) continue;
        await apiRequest("POST", `/api/packages/${id}/labels/${label.id}`);
      }
    },
    onSuccess: (_d, label) => {
      queryClient.invalidateQueries({ queryKey: ["/api/packages"] });
      queryClient.invalidateQueries({ queryKey: ["/api/package-labels-map"] });
      toast({ title: `Label “${label.name}” added` });
      setSheet(null);
      endSelect();
    },
    onError: () => toast({ title: "Couldn't add the label", description: "Try again.", variant: "destructive" }),
  });

  const active = useMemo(() => packages.filter((p) => p.status !== "processed" && p.status !== "canceled"), [packages]);
  const stats = useMemo(() => ({
    today: active.filter(arrivingToday).length,
    transit: active.filter((p) => p.status === "in_transit").length,
    problems: active.filter((p) => p.status === "exception").length,
  }), [active]);

  const shown = useMemo(() => {
    if (view === "processed") return processedPackages;
    const q = search.trim().toLowerCase();
    return packages.filter((p) => {
      if (statusFilter === "canceled") { if (p.status !== "canceled") return false; }
      else if (p.status === "processed" || p.status === "canceled") return false;
      if (q && !(p.trackingNumber.toLowerCase().includes(q) || p.name?.toLowerCase().includes(q) || p.carrier.toLowerCase().includes(q) || p.poNumber?.toLowerCase().includes(q))) return false;
      if (statusFilter === "today" && !arrivingToday(p)) return false;
      if (statusFilter === "pending" && p.status !== "pending" && p.status !== "unknown") return false;
      if (!["all", "today", "canceled", "pending"].includes(statusFilter) && p.status !== statusFilter) return false;
      if (carrierFilter !== "all" && p.carrier !== carrierFilter) return false;
      if (labelFilter && !p.labels?.some((l) => l.id === labelFilter)) return false;
      return true;
    });
  }, [view, processedPackages, packages, search, statusFilter, carrierFilter, labelFilter]);

  const groups = useMemo(() => {
    if (view === "processed") return [] as Array<{ key: GroupKey; items: PackageWithLabels[] }>;
    const by = new Map<GroupKey, PackageWithLabels[]>();
    for (const p of shown) {
      const k = groupOf(p);
      by.set(k, [...(by.get(k) ?? []), p]);
    }
    return GROUP_ORDER.filter((k) => by.has(k)).map((k) => ({ key: k, items: by.get(k)!.sort(compareInGroup) }));
  }, [view, shown]);
  // The order on screen, for "select all".
  const ordered = view === "processed" ? shown : groups.flatMap((g) => g.items);

  const filterCount = (view === "active" && statusFilter !== "all" ? 1 : 0) + (carrierFilter !== "all" ? 1 : 0) + (labelFilter ? 1 : 0);
  const clearFilters = () => { setStatusFilter("all"); setCarrierFilter("all"); setLabelFilter(null); setSearch(""); };
  const toggleStat = (f: StatusFilter) => { setView("active"); setStatusFilter((cur) => (cur === f ? "all" : f)); };

  const toggle = (id: string) => setSelected((cur) => {
    const next = new Set(cur);
    if (next.has(id)) next.delete(id); else next.add(id);
    return next;
  });
  const allSelected = ordered.length > 0 && ordered.every((p) => selected.has(p.id));
  const selectAll = () => setSelected(allSelected ? new Set() : new Set(ordered.map((p) => p.id)));

  // The phone's + button: photograph a box into Received photos, then show it there to link.
  const fabCapture = useReceivedPhotoCapture({
    testId: "input-fab-camera-file",
    onSaved: () => navigate("/photos?view=unlinked"),
  });
  useFab(selectMode || openId ? null : { label: "Take photo", icon: Camera, onClick: fabCapture.openCamera, testId: "button-fab" });

  const handleExportCSV = async () => {
    if (shown.length === 0) return;
    setIsExporting(true);
    try {
      let rows: PackageWithLabels[] = view === "processed" ? [] : ordered;
      if (view === "processed") {
        const first = new URLSearchParams(processedQuery);
        first.set("page", "1");
        const firstPage: ProcessedPackagesPage = await (await apiRequest("GET", `/api/packages/processed?${first}`)).json();
        rows = [...firstPage.packages];
        for (let page = 2; page <= firstPage.totalPages; page += 1) {
          const p = new URLSearchParams(first);
          p.set("page", String(page));
          const result: ProcessedPackagesPage = await (await apiRequest("GET", `/api/packages/processed?${p}`)).json();
          rows.push(...result.packages);
        }
      }
      const headers = ["Tracking Number", "Carrier", "Name", "Status", "Estimated Delivery"];
      // A-TRK-18: quotes inside a cell are doubled, and a cell that starts like a formula is neutralized.
      const cell = (c: string) => `"${(/^[=+\-@\t\r]/.test(c) ? `'${c}` : c).replace(/"/g, '""')}"`;
      const csv = [headers.join(","), ...rows.map((p) => [p.trackingNumber, p.carrier, p.name || "", p.status, p.estimatedDelivery ? formatDateEST(p.estimatedDelivery, "MM/dd/yyyy") : ""].map(cell).join(","))].join("\n");
      const url = URL.createObjectURL(new Blob([csv], { type: "text/csv;charset=utf-8;" }));
      const a = document.createElement("a");
      a.href = url;
      a.download = `packages-${new Date().toISOString().split("T")[0]}.csv`;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      URL.revokeObjectURL(url);
    } catch (error) {
      toast({ title: "Export failed", description: error instanceof Error ? error.message : "Try again.", variant: "destructive" });
    } finally {
      setIsExporting(false);
    }
  };

  // The context line: where packages come from and when email was last checked (Eastern time).
  const last = emailSettings?.lastEmailScan ? new Date(emailSettings.lastEmailScan) : null;
  const checked = emailLoading ? "…" : emailError ? "unavailable" : !last || Number.isNaN(last.getTime()) ? null : formatDateEST(last, "MMM d, h:mm a");
  const description = selectMode ? (
    <span data-testid="text-selected-count">{selected.size} selected</span>
  ) : (
    <span className="inline-flex flex-wrap items-center gap-x-1">
      <span>From emails · <span data-testid="text-last-sync">{checked ? `checked ${checked}` : "not checked yet"}</span></span>
      <button
        type="button"
        onClick={() => sync.mutate()}
        disabled={sync.isPending}
        className="-my-1.5 inline-flex min-h-8 items-center gap-1 rounded-lg px-1.5 font-semibold text-brand hover:bg-brand-soft disabled:opacity-60"
        aria-label="Check email and carriers now"
        data-testid="button-sync"
      >
        <RefreshCw className={cn("size-3.5", sync.isPending && "animate-spin")} aria-hidden />
        {sync.isPending ? "Checking…" : "Check now"}
      </button>
    </span>
  );

  const headline: HeadlineNumber[] = [
    { value: stats.today, label: "Arriving today", onClick: () => toggleStat("today"), active: view === "active" && statusFilter === "today", tone: stats.today ? "info" : undefined, testId: "stat-arriving-today" },
    { value: stats.transit, label: "In transit", onClick: () => toggleStat("in_transit"), active: view === "active" && statusFilter === "in_transit", testId: "stat-in-transit" },
    { value: stats.problems, label: stats.problems === 1 ? "Problem" : "Problems", onClick: () => toggleStat("exception"), active: view === "active" && statusFilter === "exception", tone: stats.problems ? "danger" : undefined, testId: "stat-problems" },
  ];

  const actions = selectMode ? (
    <>
      <Button variant="secondary" className="min-h-10" onClick={selectAll} disabled={ordered.length === 0} data-testid="button-select-all">{allSelected ? "Deselect all" : "Select all"}</Button>
      <Button variant="outline" className="min-h-10" onClick={endSelect} data-testid="button-select-cancel">Done</Button>
    </>
  ) : (
    <>
      <Button variant="outline" className="min-h-10" onClick={() => setSelectMode(true)} disabled={ordered.length === 0} data-testid="button-select">Select</Button>
      <ProtrackMenu>
        <DropdownMenuItem onSelect={handleExportCSV} disabled={shown.length === 0 || isExporting} data-testid="button-export-csv"><Download />{isExporting ? "Exporting…" : "Export CSV"}</DropdownMenuItem>
      </ProtrackMenu>
      <Button
        variant={phone ? "secondary" : "default"}
        size={phone ? "icon" : "default"}
        className={phone ? "size-10" : "min-h-10"}
        onClick={() => setSheet("add")}
        aria-label="Add package"
        data-testid="button-add-package"
      >
        <Plus className={phone ? "!size-5" : undefined} />{!phone && "Add package"}
      </Button>
    </>
  );

  const totalEver = (counts?.deployed ?? active.length) + (counts?.processed ?? 0) + (counts?.canceled ?? 0);
  const filtered = !!search.trim() || filterCount > 0;

  return (
    <div className="mx-auto max-w-5xl" data-testid="page-packages">
      {/* On phones the actions sit beside the title (the context line runs full width under both). */}
      <div className="relative">
        <PageHeader title="Packages" description={description} actions={phone ? undefined : actions} stats={selectMode ? undefined : headline} className="mb-4" />
        {phone && <div className="absolute right-0 top-[-3px] flex items-center gap-2" data-testid="header-actions">{actions}</div>}
      </div>

      <PackagesSegmented value={view} onChange={setView} className="md:min-w-[360px]" />

      <div className="mt-3 flex items-center gap-2" ref={listTop}>
        <div className="relative min-w-0 flex-1 md:max-w-sm">
          <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-ink-muted" aria-hidden />
          <Input
            type="search"
            inputMode="search"
            placeholder="Search name, tracking, P.O."
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            className="h-11 rounded-xl border-control-border bg-surface pl-9 text-base md:h-10 md:text-sm"
            aria-label="Search packages"
            data-testid="input-search"
          />
        </div>
        <Button variant={filterCount ? "secondary" : "outline"} className="min-h-11 shrink-0 md:min-h-10" onClick={() => setSheet("filters")} data-testid="button-filters">
          <Filter />Filter{filterCount ? ` · ${filterCount}` : ""}
        </Button>
      </div>
      {filterCount > 0 && (
        <p className="mt-2 flex flex-wrap items-center gap-x-2 text-small text-ink-muted" data-testid="text-active-filters">
          Showing {[
            view === "active" && statusFilter !== "all" ? STATUS_FILTERS.find((s) => s.value === statusFilter)?.label : null,
            carrierFilter !== "all" ? CARRIERS.find((c) => c.value === carrierFilter)?.label : null,
            labelFilter ? labels.find((l) => l.id === labelFilter)?.name : null,
          ].filter(Boolean).join(" · ")}
          <button type="button" onClick={() => { setStatusFilter("all"); setCarrierFilter("all"); setLabelFilter(null); }} className="inline-flex min-h-8 items-center rounded-lg px-1.5 font-semibold text-brand hover:bg-brand-soft" data-testid="button-clear-filters">Clear</button>
        </p>
      )}

      {/* Photos of boxes taken before their package was in ProTrack, waiting to be linked. */}
      {view === "active" && !selectMode && unassigned.length > 0 && (
        <ListGroup className="mt-1">
          <ListRow icon={Images} tone="warn" title="Received photos to link" meta={`${unassigned.length} ${unassigned.length === 1 ? "photo is" : "photos are"} not on a package yet`} href="/photos?view=unlinked" testId="row-received-photos" />
        </ListGroup>
      )}

      <div className="pb-2" data-testid="package-list">
        {isLoading ? (
          <ListGroup title="Loading packages…">{[1, 2, 3, 4].map((i) => <PackageRowSkeleton key={i} />)}</ListGroup>
        ) : shown.length === 0 ? (
          <div className="mt-4 rounded-xl border border-line bg-surface">
            {filtered ? (
              <EmptyState
                title={search.trim() ? `No ${view === "processed" ? "processed " : ""}packages match “${search.trim()}”` : "No packages match these filters"}
                description="Check the spelling, or clear the search and filters."
                onClearFilter={clearFilters}
                testId="empty-packages"
              />
            ) : view === "processed" ? (
              <EmptyState icon={CheckCheck} title="Nothing processed yet" description="A package moves here once it is photographed and stored in a location." testId="empty-packages" />
            ) : totalEver === 0 ? (
              <EmptyState
                icon={PackageIcon}
                title="No packages yet"
                description="Packages arrive here from vendor and carrier emails. A package that has no email can be added by hand."
                action={<Button onClick={() => setSheet("add")}><Plus />Add package</Button>}
                testId="empty-packages"
              />
            ) : (
              <EmptyState icon={CheckCheck} title="Nothing on the way" description="Every package is processed. New ones arrive from emails." testId="empty-packages" />
            )}
          </div>
        ) : view === "processed" ? (
          <ListGroup title={`Processed · ${processedData?.total ?? shown.length}`} testId="group-processed">
            {shown.map((p) => (
              <PackageRow key={p.id} pkg={p} selectMode={selectMode} selected={selected.has(p.id)} onOpen={() => openPackage(p.id)} onToggle={() => toggle(p.id)} />
            ))}
          </ListGroup>
        ) : (
          groups.map((g) => (
            <ListGroup key={g.key} title={`${GROUP_TITLES[g.key]} · ${g.items.length}`} testId={`group-${g.key}`}>
              {g.items.map((p) => (
                <PackageRow
                  key={p.id}
                  pkg={p}
                  selectMode={selectMode}
                  selected={selected.has(p.id)}
                  onOpen={() => openPackage(p.id)}
                  onToggle={() => toggle(p.id)}
                  onProcess={() => { setSelected(new Set([p.id])); setSheet("process"); }}
                />
              ))}
            </ListGroup>
          ))
        )}

        {view === "processed" && processedData && processedData.total > PROCESSED_PAGE_SIZE && (
          <div className="mt-3 flex items-center justify-between gap-3">
            <p className="text-small text-ink-muted" data-testid="text-processed-page-summary">
              {(processedData.page - 1) * processedData.pageSize + 1}–{Math.min(processedData.page * processedData.pageSize, processedData.total)} of {processedData.total}
            </p>
            <div className="flex items-center gap-2">
              <Button variant="outline" className="min-h-10" disabled={processedPage <= 1 || processedFetching} onClick={() => { setProcessedPage((p) => Math.max(1, p - 1)); listTop.current?.scrollIntoView({ block: "start" }); }} data-testid="button-processed-previous">Previous</Button>
              <span className="text-small font-medium text-ink" data-testid="text-processed-page">Page {processedData.page} of {processedData.totalPages}</span>
              <Button variant="outline" className="min-h-10" disabled={processedPage >= processedData.totalPages || processedFetching} onClick={() => { setProcessedPage((p) => Math.min(processedData.totalPages, p + 1)); listTop.current?.scrollIntoView({ block: "start" }); }} data-testid="button-processed-next">Next</Button>
            </div>
          </div>
        )}
        {selectMode && <div aria-hidden className="h-24" />}
      </div>

      {/* Select mode: the actions for the selected packages, docked above the tab bar. */}
      {selectMode && (
        <div
          className="fixed inset-x-0 z-30 border-t border-line bg-surface/95 backdrop-blur supports-[backdrop-filter]:bg-surface/85 md:inset-x-auto md:left-1/2 md:bottom-6 md:-translate-x-1/2 md:rounded-2xl md:border md:shadow-sheet"
          style={{ bottom: phone ? "var(--shell-bottom-inset)" : undefined }}
          data-testid="bulk-action-bar"
          role="toolbar"
          aria-label={`${selected.size} selected`}
        >
          <div className="mx-auto flex max-w-lg items-stretch justify-around gap-1 px-2 py-1.5 md:gap-2 md:px-3">
            {view === "processed" ? (
              <BarButton icon={RotateCcw} label="Mark active" onClick={() => bulkUnarchive.mutate([...selected])} disabled={!selected.size || bulkUnarchive.isPending} testId="button-bulk-mark-active" />
            ) : (
              <BarButton icon={CheckCheck} label="Process" onClick={() => setSheet("process")} disabled={!selected.size || statusFilter === "canceled"} testId="button-bulk-process" />
            )}
            <BarButton icon={Tags} label="Add label" onClick={() => setSheet("label")} disabled={!selected.size || labels.length === 0} testId="button-bulk-label" />
            <BarButton icon={Trash2} label="Delete" onClick={() => setSheet("delete")} disabled={!selected.size} danger testId="button-bulk-delete" />
            <BarButton icon={X} label="Cancel" onClick={endSelect} testId="button-bulk-cancel" />
          </div>
        </div>
      )}

      <AddPackageForm open={sheet === "add"} onOpenChange={(o) => setSheet(o ? "add" : null)} />
      <PackageDetail
        packageId={openId}
        initial={openId ? [...packages, ...processedPackages].find((p) => p.id === openId) ?? null : null}
        open={!!openId}
        onOpenChange={(o) => { if (!o) closePackage(); }}
      />
      <ProcessSheet
        open={sheet === "process"}
        onOpenChange={(o) => { setSheet(o ? "process" : null); if (!o && !selectMode) setSelected(new Set()); }}
        packageIds={[...selected]}
        title={selected.size === 1 ? ordered.find((p) => selected.has(p.id))?.name ?? undefined : undefined}
        onDone={() => endSelect()}
      />
      <ConfirmSheet
        open={sheet === "delete"}
        onOpenChange={(o) => setSheet(o ? "delete" : null)}
        title={selected.size === 1 ? "Delete 1 package?" : `Delete ${selected.size} packages?`}
        description="Their photos, labels and tracking history are deleted too. This can't be undone."
        confirmLabel="Delete"
        pending={bulkDelete.isPending}
        onConfirm={() => bulkDelete.mutate([...selected])}
        testId="button-delete"
      />
      <BottomSheet
        open={sheet === "label"}
        onOpenChange={(o) => setSheet(o ? "label" : null)}
        title={selected.size === 1 ? "Add a label" : `Add a label to ${selected.size} packages`}
        description="New labels are made in Settings or on a package."
        testId="sheet-bulk-label"
      >
        <ChoiceList label="Label">
          {labels.map((l) => (
            <ChoiceRow key={l.id} selected={false} onClick={() => !bulkLabel.isPending && bulkLabel.mutate(l)} testId={`option-bulk-label-${l.id}`}>
              <span className="inline-flex items-center gap-2"><span aria-hidden className="size-2 rounded-full" style={{ backgroundColor: l.color }} />{l.name}</span>
            </ChoiceRow>
          ))}
        </ChoiceList>
      </BottomSheet>
      <FilterSheet
        open={sheet === "filters"}
        onOpenChange={(o) => setSheet(o ? "filters" : null)}
        view={view}
        status={statusFilter}
        carrier={carrierFilter}
        label={labelFilter}
        labels={labels}
        onStatus={setStatusFilter}
        onCarrier={setCarrierFilter}
        onLabel={setLabelFilter}
        onClear={() => { setStatusFilter("all"); setCarrierFilter("all"); setLabelFilter(null); }}
        count={view === "processed" ? processedData?.total ?? 0 : shown.length}
      />
      {fabCapture.elements}
    </div>
  );
}

function BarButton({ icon: Icon, label, onClick, disabled, danger, testId }: { icon: typeof Trash2; label: string; onClick: () => void; disabled?: boolean; danger?: boolean; testId: string }) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      className={cn(
        "flex min-h-12 min-w-16 flex-1 flex-col items-center justify-center gap-0.5 rounded-xl px-2 text-label md:min-w-20",
        "hover:bg-surface-sunk focus-visible:outline-2 focus-visible:outline-brand disabled:pointer-events-none disabled:opacity-40",
        danger ? "text-danger" : "text-brand",
      )}
      data-testid={testId}
    >
      <Icon className="size-[22px]" aria-hidden />
      {label}
    </button>
  );
}

function Chip({ on, onClick, children, testId }: { on: boolean; onClick: () => void; children: React.ReactNode; testId?: string }) {
  return (
    <button
      type="button"
      aria-pressed={on}
      onClick={onClick}
      className={cn(
        "inline-flex min-h-9 items-center gap-1.5 rounded-lg px-3 text-[14px] font-medium",
        on ? "bg-brand-soft text-brand-ink" : "bg-surface-sunk text-ink hover:bg-line",
        "focus-visible:outline-2 focus-visible:outline-brand",
      )}
      data-testid={testId}
    >
      {children}
    </button>
  );
}

function FilterSheet({ open, onOpenChange, view, status, carrier, label, labels, onStatus, onCarrier, onLabel, onClear, count }: {
  open: boolean; onOpenChange: (o: boolean) => void; view: View;
  status: StatusFilter; carrier: Carrier | "all"; label: string | null; labels: Label[];
  onStatus: (s: StatusFilter) => void; onCarrier: (c: Carrier | "all") => void; onLabel: (l: string | null) => void; onClear: () => void; count: number;
}) {
  return (
    <BottomSheet
      open={open}
      onOpenChange={onOpenChange}
      title="Filter packages"
      description={view === "processed" ? "Processed packages, by carrier and label." : "Active packages, by status, carrier and label."}
      testId="sheet-filters"
      footer={
        <>
          <Button variant="outline" onClick={onClear} data-testid="button-filters-clear">Clear filters</Button>
          <Button onClick={() => onOpenChange(false)} data-testid="button-filters-done">Show {count} {count === 1 ? "package" : "packages"}</Button>
        </>
      }
    >
      <div className="space-y-5">
        {view === "active" && (
          <fieldset>
            <legend className="mb-2 text-small font-semibold text-ink-muted">Status</legend>
            <div className="flex flex-wrap gap-2">
              {STATUS_FILTERS.map((s) => (
                <Chip key={s.value} on={status === s.value} onClick={() => onStatus(s.value)} testId={`filter-status-${s.value}`}>
                  {s.value !== "all" && s.value !== "today" && <span aria-hidden className={cn("size-1.5 rounded-full bg-current", s.value === "exception" ? "text-danger" : "opacity-50")} />}
                  {s.label}
                </Chip>
              ))}
            </div>
          </fieldset>
        )}
        <fieldset>
          <legend className="mb-2 text-small font-semibold text-ink-muted">Carrier</legend>
          <div className="flex flex-wrap gap-2">
            {CARRIERS.map((c) => <Chip key={c.value} on={carrier === c.value} onClick={() => onCarrier(c.value)} testId={`filter-carrier-${c.value}`}>{c.label}</Chip>)}
          </div>
        </fieldset>
        {labels.length > 0 && (
          <fieldset>
            <legend className="mb-2 text-small font-semibold text-ink-muted">Label</legend>
            <div className="flex flex-wrap gap-2">
              <Chip on={!label} onClick={() => onLabel(null)} testId="filter-label-all">All labels</Chip>
              {labels.map((l) => (
                <Chip key={l.id} on={label === l.id} onClick={() => onLabel(l.id)} testId={`button-filter-label-${l.id}`}>
                  <span aria-hidden className="size-2 rounded-full" style={{ backgroundColor: l.color }} />{l.name}
                </Chip>
              ))}
            </div>
          </fieldset>
        )}
      </div>
    </BottomSheet>
  );
}
