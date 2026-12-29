import { SearchField } from '@/components/ui/search-field';
import { PageTools } from '@/shell/PageTools';
import { PageHeader } from '@/components/page-chrome';
import { LoadError } from '@/components/load-error';
import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { queryClient as osClient } from "@/lib/queryClient";
import type { AuthState } from "@/lib/types";
import { isDroppedItem } from "@shared/projects/item-visibility";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { peerLabel, peerRow } from "@/components/ui/peer-row";
import { cn } from "@/lib/utils";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { 
  BarChart,
  Bar,
  XAxis,
  YAxis,
  CartesianGrid,
  Tooltip,
  ResponsiveContainer,
  PieChart,
  Pie,
  Cell,
  Legend,
} from "recharts";
import { 
  BarChart3, 
  PieChart as PieChartIcon, 
  DollarSign, 
  Package,
  Building2,
  Layers
} from "lucide-react";
import type { Project, Item } from "@shared/schema/projects";

const CHART_COLORS = [
  "hsl(217, 91%, 60%)",
  "hsl(142, 76%, 36%)",
  "hsl(262, 83%, 58%)",
  "hsl(24, 95%, 53%)",
  "hsl(340, 82%, 52%)",
  "hsl(200, 85%, 45%)",
  "hsl(48, 96%, 53%)",
  "hsl(0, 0%, 45%)",
];

export default function Reports() {
  // Projects managers have the module's admin role. Pricing requires OS admin access.
  const { data: auth } = useQuery<AuthState>({ queryKey: ["/api/auth/state"] }, osClient);
  const osAdmin = auth?.user?.isAdmin === true;
  const [projectSearch, setProjectSearch] = useState("");
  const [selectedProjectId, setSelectedProjectId] = useState<string>("");

  const { data: projects, isLoading: projectsLoading, error: projectError, refetch: retryProjects } = useQuery<Project[]>({
    queryKey: ["/api/projects"],
  });

  const { data: items, isLoading: itemsLoading, error: itemError, refetch: retryItems } = useQuery<Item[]>({
    queryKey: ["/api/projects", selectedProjectId, "items"],
    enabled: !!selectedProjectId,
  });

  const filter = projectSearch.trim().toLowerCase();
  const reportChoices = filter ? projects?.filter(project => project.name.toLowerCase().includes(filter)) : projects?.slice(0, 5);
  // Roughly two short lines fit in a compact column. Give longer names
  // the command layout while allowing full names to wrap at any zoom.
  const wideNames = reportChoices?.some(project => project.name.length > 24);

  // Dropped rows (qty 0, never ordered) are left out of every report figure.
  const nonDroppedItems = items?.filter(item => !isDroppedItem(item));

  // Same rows as the project counters: not Returned and not dropped (PRO-303 option F).
  const includedItems = items?.filter(
    item => item.lastUpdatedStatus1?.trim().toLowerCase() !== "returned" && !isDroppedItem(item),
  );

  const pricedItems = osAdmin ? includedItems : undefined;
  const costBySystem = pricedItems?.reduce((acc, item) => {
    const system = item.system || "Uncategorized";
    const cost = parseFloat(item.extendedCost || "0");
    acc[system] = (acc[system] || 0) + cost;
    return acc;
  }, {} as Record<string, number>) || {};

  const costBySystemData = Object.entries(costBySystem)
    .map(([name, value]) => ({ name, value }))
    .sort((a, b) => b.value - a.value);

  const costByVendor = pricedItems?.reduce((acc, item) => {
    const vendor = item.vendor || "Unknown";
    const cost = parseFloat(item.extendedCost || "0");
    acc[vendor] = (acc[vendor] || 0) + cost;
    return acc;
  }, {} as Record<string, number>) || {};

  const costByVendorData = Object.entries(costByVendor)
    .map(([name, value]) => ({ name, value }))
    .sort((a, b) => b.value - a.value)
    .slice(0, 8);

  const itemsByStatus = nonDroppedItems?.reduce((acc, item) => {
    const status = item.lastUpdatedStatus1 || "No Status";
    acc[status] = (acc[status] || 0) + 1;
    return acc;
  }, {} as Record<string, number>) || {};

  const itemsByStatusData = Object.entries(itemsByStatus)
    .map(([name, value]) => ({ name, value }))
    .sort((a, b) => b.value - a.value);

  const itemsByReadyStatus = includedItems?.reduce((acc, item) => {
    let status = "Unstaged";
    if (item.inBinReady === "Yes") status = "Staged";
    else if (item.inBinReady === "N/A") status = "N/A";
    acc[status] = (acc[status] || 0) + 1;
    return acc;
  }, {} as Record<string, number>) || {};

  const itemsByReadyData = Object.entries(itemsByReadyStatus)
    .map(([name, value]) => ({ name, value }));

  const totalCost = pricedItems?.reduce((sum, item) => sum + parseFloat(item.extendedCost || "0"), 0) || 0;

  return (
    <div className="flex-1 overflow-auto overflow-x-hidden">
      <div className="p-3 md:p-6 max-w-7xl mx-auto space-y-4 md:space-y-6 min-w-0">
        <div className="flex flex-col gap-4 md:flex-row md:items-center md:justify-between">
          <div>
            <PageHeader title="Reports" />
            <p className="text-muted-foreground">
              {osAdmin ? "View cost and status analytics for your projects" : "View order and pickup status for your projects"}
            </p>
          </div>
          <div className="w-full md:w-72">
            <Select disabled={!!projectError} value={selectedProjectId} onValueChange={setSelectedProjectId}>
              <SelectTrigger aria-label="Select a project" data-testid="select-project">
                <SelectValue placeholder="Select a project" />
              </SelectTrigger>
              <SelectContent>
                {projectsLoading ? (
                  <SelectItem value="__loading" disabled>Loading...</SelectItem>
                ) : projects?.length === 0 ? (
                  <SelectItem value="__empty" disabled>No projects available</SelectItem>
                ) : (
                  projects?.map((project) => (
                    <SelectItem key={project.id} value={project.id}>
                      {project.name}
                    </SelectItem>
                  ))
                )}
              </SelectContent>
            </Select>
          </div>
        </div>

        {projectError ? <LoadError label="projects" error={projectError} retry={() => void retryProjects()} /> : !selectedProjectId ? (
          <Card>
            <CardContent className="@container space-y-3 py-4">
              <h3 className="text-sm font-medium">{projectsLoading ? "Loading projects…" : projects?.length ? "Open a report" : "No projects available"}</h3>
              {!!projects?.length && <PageTools search={
                <SearchField inToolbar label="Search project reports" placeholder="Search projects"
                    value={projectSearch} onChange={e => setProjectSearch(e.target.value)} />
              } />}
              <div className={cn("gap-1.5", wideNames
                ? [peerRow("commands"), "@4xl:grid-cols-5"]
                : [peerRow("columns"), "auto-rows-auto grid-cols-2 @xs:grid-cols-3 @2xl:grid-cols-5"])}>
                {reportChoices?.map(project => (
                  <Button key={project.id} type="button" variant="outline" size="sm" inset="compact" className={cn(peerLabel, "min-w-0 text-center")} onClick={() => setSelectedProjectId(project.id)}>
                    <span className="min-w-0 py-0.5">{project.name}</span>
                  </Button>
                ))}
                {filter && !reportChoices?.length &&
                  <p role="status" className="col-span-full text-sm text-muted-foreground">No matching projects.</p>}
              </div>
            </CardContent>
          </Card>
        ) : itemError ? <LoadError label="project items" error={itemError} retry={() => void retryItems()} /> : itemsLoading ? (
          <div className="grid grid-cols-1 gap-6 md:grid-cols-2">
            {(osAdmin ? [1, 2, 3, 4] : [1, 2]).map((i) => (
              <Card key={i}>
                <CardHeader>
                  <Skeleton className="h-5 w-32" />
                </CardHeader>
                <CardContent>
                  <Skeleton className="h-64" />
                </CardContent>
              </Card>
            ))}
          </div>
        ) : items?.length === 0 ? (
          <Card>
            <CardContent className="flex flex-col items-center justify-center py-16">
              <Package className="h-16 w-16 text-muted-foreground mb-4" />
              <h3 className="text-lg font-semibold mb-2">No Items</h3>
              <p className="text-muted-foreground">
                This project has no items yet. Add items to see reports.
              </p>
            </CardContent>
          </Card>
        ) : (
          <div className="space-y-6">
            {osAdmin && <Card>
              <CardHeader className="flex flex-row items-center justify-between gap-2 pb-2">
                <CardTitle className="text-sm font-medium text-muted-foreground">
                  Total Project Cost
                </CardTitle>
                <DollarSign className="h-4 w-4 text-muted-foreground" />
              </CardHeader>
              <CardContent>
                <div className="text-4xl font-bold tabular-nums" data-testid="text-total-project-cost">
                  ${totalCost.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                </div>
                <p className="text-sm text-muted-foreground mt-1">
                  Across {nonDroppedItems?.length} items
                </p>
              </CardContent>
            </Card>}

            <div className="grid grid-cols-1 gap-6 md:grid-cols-2">
              {osAdmin && <Card>
                <CardHeader>
                  <CardTitle className="flex items-center gap-2">
                    <Layers className="h-4 w-4" />
                    Cost by Group
                  </CardTitle>
                  <CardDescription>
                    Breakdown of costs by material group
                  </CardDescription>
                </CardHeader>
                <CardContent className="min-w-0">
                  <div className="min-w-0" style={{ height: Math.max(108, costBySystemData.length * 40 + 48) }}>
                    <ResponsiveContainer width="100%" height="100%">
                      <BarChart data={costBySystemData} layout="vertical" margin={{ left: 0, right: 22 }}>
                        <CartesianGrid strokeDasharray="3 3" horizontal={true} vertical={false} />
                        <XAxis type="number" minTickGap={16} tick={{ fontSize: 11 }} tickFormatter={(v: number) => `$${v.toLocaleString("en-US", { maximumFractionDigits: 2 })}`} />
                        <YAxis 
                          type="category" 
                          dataKey="name" 
                          width={94}
                          tick={{ fontSize: 11 }} 
                          tickFormatter={(value) => value.length > 15 ? value.substring(0, 15) + '...' : value}
                        />
                        <Tooltip 
                          formatter={(value: number) => [`$${value.toLocaleString(undefined, { minimumFractionDigits: 2 })}`, "Cost"]}
                          contentStyle={{ backgroundColor: 'hsl(var(--card))', border: '1px solid hsl(var(--border))' }}
                        />
                        <Bar dataKey="value" maxBarSize={28} fill="hsl(217, 91%, 60%)" radius={[0, 4, 4, 0]} />
                      </BarChart>
                    </ResponsiveContainer>
                  </div>
                  <dl className="divide-y text-sm">
                    {costBySystemData.map(({ name, value }) => (
                      <div key={name} className="flex justify-between gap-3 py-1">
                        <dt className="[overflow-wrap:anywhere]">{name}</dt>
                        <dd className="tabular-nums">{value.toLocaleString("en-US", { style: "currency", currency: "USD" })}</dd>
                      </div>
                    ))}
                  </dl>
                </CardContent>
              </Card>}

              {osAdmin && <Card>
                <CardHeader>
                  <CardTitle className="flex items-center gap-2">
                    <Building2 className="h-4 w-4" />
                    Cost by Vendor
                  </CardTitle>
                  <CardDescription>
                    Top vendors by total cost
                  </CardDescription>
                </CardHeader>
                <CardContent className="min-w-0">
                  <div className="h-80 min-w-0">
                    <ResponsiveContainer width="100%" height="100%">
                      <PieChart>
                        <Pie
                          data={costByVendorData}
                          cx="50%"
                          cy="50%"
                          labelLine={false}
                          outerRadius="52%"
                          innerRadius="26%"
                          fill="#8884d8"
                          dataKey="value"
                          paddingAngle={2}
                        >
                          {costByVendorData.map((entry, index) => (
                            <Cell key={`cell-${index}`} fill={CHART_COLORS[index % CHART_COLORS.length]} />
                          ))}
                        </Pie>
                        <Tooltip 
                          formatter={(value: number) => [`$${value.toLocaleString(undefined, { minimumFractionDigits: 2 })}`, "Cost"]}
                          contentStyle={{ backgroundColor: 'hsl(var(--card))', border: '1px solid hsl(var(--border))' }}
                        />
                        <Legend 
                          layout="vertical" 
                          align="right" 
                          verticalAlign="middle"
                          formatter={(value) => value.length > 12 ? value.substring(0, 12) + '...' : value}
                        />
                      </PieChart>
                    </ResponsiveContainer>
                  </div>
                </CardContent>
              </Card>}

              <Card>
                <CardHeader>
                  <CardTitle className="flex items-center gap-2">
                    <BarChart3 className="h-4 w-4" />
                    Items by Status
                  </CardTitle>
                  <CardDescription>
                    Distribution of items by order/shipping status
                  </CardDescription>
                </CardHeader>
                <CardContent className="min-w-0">
                  <div className="h-80 min-w-0">
                    <ResponsiveContainer width="100%" height="100%">
                      <BarChart data={itemsByStatusData} margin={{ bottom: 60 }}>
                        <CartesianGrid strokeDasharray="3 3" vertical={false} />
                        <XAxis 
                          dataKey="name" 
                          tick={{ fontSize: 10 }} 
                          interval={0} 
                          angle={-45} 
                          textAnchor="end" 
                          height={80}
                          tickFormatter={(value) => value.length > 12 ? value.substring(0, 12) + '...' : value}
                        />
                        <YAxis />
                        <Tooltip 
                          contentStyle={{ backgroundColor: 'hsl(var(--card))', border: '1px solid hsl(var(--border))' }}
                        />
                        <Bar dataKey="value" fill="hsl(142, 76%, 36%)" radius={[4, 4, 0, 0]} />
                      </BarChart>
                    </ResponsiveContainer>
                  </div>
                </CardContent>
              </Card>

              <Card>
                <CardHeader>
                  <CardTitle className="flex items-center gap-2">
                    <PieChartIcon className="h-4 w-4" />
                    Pickup Status
                  </CardTitle>
                  <CardDescription>
                    Items ready for pickup vs not ready
                  </CardDescription>
                </CardHeader>
                <CardContent className="min-w-0">
                  <div className="h-80 min-w-0">
                    <ResponsiveContainer width="100%" height="100%">
                      <PieChart>
                        <Pie
                          data={itemsByReadyData}
                          cx="50%"
                          cy="50%"
                          labelLine={false}
                          outerRadius="52%"
                          innerRadius="26%"
                          fill="#8884d8"
                          dataKey="value"
                          paddingAngle={2}
                        >
                          {itemsByReadyData.map(({ name }) => (
                            <Cell key={name} fill={name === "Staged" ? "hsl(var(--ok))" : name === "Unstaged" ? "hsl(var(--danger))" : "hsl(var(--ink-muted))"} />
                          ))}
                        </Pie>
                        <Tooltip 
                          contentStyle={{ backgroundColor: 'hsl(var(--card))', border: '1px solid hsl(var(--border))' }}
                        />
                        <Legend 
                          layout="vertical" 
                          align="right" 
                          verticalAlign="middle"
                        />
                      </PieChart>
                    </ResponsiveContainer>
                  </div>
                </CardContent>
              </Card>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
