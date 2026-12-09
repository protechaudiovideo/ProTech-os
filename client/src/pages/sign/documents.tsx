import { useMemo, useState } from "react";
import { Link } from "wouter";
import { useListDocuments, getListDocumentsQueryKey, DocumentStatus } from "@/pages/sign/lib/api";
import { FilePlus2, FileText, Search } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { EmptyState, ErrorState, PageHeader } from "@/pages/sign/components/states";
import { StatusBadge } from "@/pages/sign/components/status-badge";
import { fmtDate } from "@/pages/sign/lib/helpers";

type Sort = "updated" | "created" | "title" | "status";

export default function Documents() {
  const q = useListDocuments({ query: { queryKey: getListDocumentsQueryKey(), refetchInterval: 20000 } });
  const [search, setSearch] = useState("");
  const [status, setStatus] = useState("all");
  const [sort, setSort] = useState<Sort>("updated");

  const rows = useMemo(() => {
    const s = search.trim().toLowerCase();
    const list = (q.data ?? []).filter((d) => (status === "all" || d.status === status) &&
      (!s || d.title.toLowerCase().includes(s) || d.recipients.some((r) => r.name.toLowerCase().includes(s) || r.email.toLowerCase().includes(s))));
    return [...list].sort((a, b) => {
      if (sort === "title") return a.title.localeCompare(b.title);
      if (sort === "status") return a.status.localeCompare(b.status);
      if (sort === "created") return b.createdAt.localeCompare(a.createdAt);
      return b.updatedAt.localeCompare(a.updatedAt);
    });
  }, [q.data, search, status, sort]);

  return (
    <div>
      <PageHeader eyebrow="Documents" title="Every agreement" description="Search by title, signer name or email."
        actions={<Button asChild><Link href="/sign/documents/new" data-testid="link-new-document"><FilePlus2 className="mr-2 h-4 w-4" />New document</Link></Button>} />
      <div className="mb-6 flex flex-col gap-3 sm:flex-row">
        <div className="relative flex-1">
          <Search className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
          <Input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Search documents" className="h-11 bg-card pl-9" data-testid="input-search" />
        </div>
        <Select value={status} onValueChange={setStatus}>
          <SelectTrigger className="h-11 bg-card sm:w-48" data-testid="select-status"><SelectValue /></SelectTrigger>
          <SelectContent>
            <SelectItem value="all">All statuses</SelectItem>
            {Object.values(DocumentStatus).map((s) => <SelectItem key={s} value={s}>{s}</SelectItem>)}
          </SelectContent>
        </Select>
        <Select value={sort} onValueChange={(v) => setSort(v as Sort)}>
          <SelectTrigger className="h-11 bg-card sm:w-48" data-testid="select-sort"><SelectValue /></SelectTrigger>
          <SelectContent>
            <SelectItem value="updated">Recently updated</SelectItem>
            <SelectItem value="created">Newest first</SelectItem>
            <SelectItem value="title">Title A–Z</SelectItem>
            <SelectItem value="status">Status</SelectItem>
          </SelectContent>
        </Select>
      </div>
      {q.error ? <ErrorState error={q.error} onRetry={() => q.refetch()} /> : q.isLoading ? (
        <div className="space-y-2">{[0, 1, 2, 3, 4].map((i) => <Skeleton key={i} className="h-16" />)}</div>
      ) : !q.data?.length ? (
        <EmptyState icon={<FileText className="h-5 w-5" />} title="No documents yet" description="Upload a PDF or Word file and place fields for your signers."
          action={<Button asChild><Link href="/sign/documents/new">Upload a document</Link></Button>} />
      ) : !rows.length ? (
        <EmptyState icon={<Search className="h-5 w-5" />} title="No matches" description="Try a different search or clear the status filter."
          action={<Button variant="outline" onClick={() => { setSearch(""); setStatus("all"); }}>Clear filters</Button>} />
      ) : (
        <div className="overflow-hidden rounded-xl border bg-card">
          <div className="hidden grid-cols-[1fr_200px_140px_120px] gap-4 border-b bg-secondary/50 px-5 py-3 text-xs font-medium text-muted-foreground md:grid">
            <span>Title</span><span>Recipients</span><span>Status</span><span className="text-right">Updated</span>
          </div>
          <ul className="divide-y">
            {rows.map((d) => (
              <li key={d.id}>
                <Link href={`/sign/documents/${d.id}`} className="grid gap-2 px-5 py-4 hover:bg-secondary/40 md:grid-cols-[1fr_200px_140px_120px] md:items-center md:gap-4" data-testid={`row-document-${d.id}`}>
                  <div className="min-w-0">
                    <div className="truncate font-medium">{d.title}</div>
                    <div className="font-mono text-[11px] text-muted-foreground">{d.pageCount} {d.pageCount === 1 ? "page" : "pages"} · {d.fields.length} fields</div>
                  </div>
                  <div className="truncate text-sm text-muted-foreground">{d.recipients.map((r) => r.name).join(", ") || "—"}</div>
                  <div><StatusBadge status={d.status} /></div>
                  <div className="text-sm text-muted-foreground md:text-right">{fmtDate(d.updatedAt)}</div>
                </Link>
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}
