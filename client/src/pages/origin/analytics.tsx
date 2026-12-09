import { useState, useEffect } from "react";
import { BarChart3, Users, FolderKanban, CalendarDays, Speaker, Cpu, Clock } from "lucide-react";

const API_BASE = "/api/origin";

interface AnalyticsData {
  totalUsers: number;
  totalProjects: number;
  projectsThisMonth: number;
  topSpeakers: { id: string; name: string; count: number }[];
  topAmplifiers: { model: string; count: number }[];
  recentActivity: {
    id: number;
    projectName: string;
    userName: string;
    email: string;
    updatedAt: string;
  }[];
}

function StatCard({ icon: Icon, label, value, color }: { icon: React.ElementType; label: string; value: number | string; color: string }) {
  return (
    <div
      className="rounded-lg p-5"
      style={{ background: "hsl(var(--card))", border: "1px solid hsl(var(--foreground)/0.08)" }}
    >
      <div className="flex items-center gap-3 mb-3">
        <div
          className="w-9 h-9 rounded-lg flex items-center justify-center"
          style={{ background: `color-mix(in srgb, ${color} 8%, transparent)`, border: `1px solid color-mix(in srgb, ${color} 19%, transparent)` }}
        >
          <Icon className="w-4.5 h-4.5" style={{ color }} strokeWidth={1.5} />
        </div>
        <span className="text-[12px] uppercase tracking-wider font-medium" style={{ color: "hsl(var(--muted-foreground))" }}>
          {label}
        </span>
      </div>
      <div className="text-[28px] font-bold text-[hsl(var(--foreground))] leading-none" data-testid={`stat-${label.toLowerCase().replace(/\s+/g, "-")}`}>{value}</div>
    </div>
  );
}

function timeAgo(dateStr: string): string {
  const diff = Date.now() - new Date(dateStr).getTime();
  const mins = Math.floor(diff / 60000);
  if (mins < 1) return "Just now";
  if (mins < 60) return `${mins}m ago`;
  const hrs = Math.floor(mins / 60);
  if (hrs < 24) return `${hrs}h ago`;
  const days = Math.floor(hrs / 24);
  if (days < 30) return `${days}d ago`;
  return new Date(dateStr).toLocaleDateString();
}

export default function AnalyticsPage() {
  const [data, setData] = useState<AnalyticsData | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(false);

  useEffect(() => {
    (async () => {
      try {
        const res = await fetch(`${API_BASE}/admin/analytics`, { credentials: "same-origin" });
        if (res.ok) {
          setData(await res.json());
        } else {
          setError(true);
        }
      } catch {
        setError(true);
      } finally {
        setLoading(false);
      }
    })();
  }, []);

  if (false) {
    return (
      <div className="text-center py-20" style={{ color: "hsl(var(--muted-foreground))" }}>
        You do not have permission to access this page.
      </div>
    );
  }

  if (loading) {
    return (
      <div className="text-center py-20 text-[14px]" style={{ color: "hsl(var(--muted-foreground))" }}>
        Loading analytics...
      </div>
    );
  }

  if (error || !data) {
    return (
      <div className="text-center py-20 text-[14px]" style={{ color: "hsl(var(--muted-foreground))" }}>
        Failed to load analytics data.
      </div>
    );
  }

  const maxSpeakerCount = data.topSpeakers.length > 0 ? data.topSpeakers[0].count : 1;
  const maxAmpCount = data.topAmplifiers.length > 0 ? data.topAmplifiers[0].count : 1;

  return (
    <div className="max-w-[1000px] mx-auto space-y-6">
      <h1 className="text-[hsl(var(--foreground))] text-[20px] font-semibold flex items-center gap-2">
        <BarChart3 className="w-5 h-5" style={{ color: "hsl(var(--primary))" }} strokeWidth={1.5} />
        Analytics
      </h1>

      <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
        <StatCard icon={Users} label="Total Users" value={data.totalUsers} color="hsl(var(--primary))" />
        <StatCard icon={FolderKanban} label="Total Projects" value={data.totalProjects} color="hsl(var(--o-orange))" />
        <StatCard icon={CalendarDays} label="This Month" value={data.projectsThisMonth} color="hsl(var(--o-green))" />
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        <div
          className="rounded-lg overflow-hidden"
          style={{ background: "hsl(var(--card))", border: "1px solid hsl(var(--foreground)/0.08)" }}
        >
          <div
            className="px-5 py-3 flex items-center gap-2"
            style={{ background: "hsl(var(--muted))", borderBottom: "1px solid hsl(var(--foreground)/0.06)" }}
          >
            <Speaker className="w-4 h-4" style={{ color: "hsl(var(--primary))" }} strokeWidth={1.5} />
            <span className="text-[13px] font-medium text-[hsl(var(--foreground))]">Top Speakers</span>
            <span className="text-[11px] ml-auto" style={{ color: "hsl(var(--muted-foreground))" }}>by usage in saved projects</span>
          </div>
          <div className="p-4">
            {data.topSpeakers.length === 0 ? (
              <p className="text-[13px] text-center py-6" style={{ color: "hsl(var(--muted-foreground))" }}>No speaker data yet.</p>
            ) : (
              <div className="space-y-2.5">
                {data.topSpeakers.map((s, i) => (
                  <div key={s.id} className="flex items-center gap-3">
                    <span className="text-[11px] font-medium w-5 text-right shrink-0" style={{ color: "hsl(var(--muted-foreground))" }}>
                      {i + 1}
                    </span>
                    <div className="flex-1 min-w-0">
                      <div className="flex items-center justify-between mb-1">
                        <span className="text-[12px] text-[hsl(var(--foreground))] truncate pr-2" data-testid="text-top-speaker">{s.name}</span>
                        <span className="text-[11px] font-medium shrink-0" style={{ color: "hsl(var(--primary))" }}>
                          {s.count}
                        </span>
                      </div>
                      <div className="h-1 rounded-full overflow-hidden" style={{ background: "hsl(var(--foreground)/0.06)" }}>
                        <div
                          className="h-full rounded-full transition-all"
                          style={{ width: `${(s.count / maxSpeakerCount) * 100}%`, background: "hsl(var(--primary))" }}
                        />
                      </div>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>

        <div
          className="rounded-lg overflow-hidden"
          style={{ background: "hsl(var(--card))", border: "1px solid hsl(var(--foreground)/0.08)" }}
        >
          <div
            className="px-5 py-3 flex items-center gap-2"
            style={{ background: "hsl(var(--muted))", borderBottom: "1px solid hsl(var(--foreground)/0.06)" }}
          >
            <Cpu className="w-4 h-4" style={{ color: "hsl(var(--o-orange))" }} strokeWidth={1.5} />
            <span className="text-[13px] font-medium text-[hsl(var(--foreground))]">Top Amplifiers</span>
            <span className="text-[11px] ml-auto" style={{ color: "hsl(var(--muted-foreground))" }}>by recommendation</span>
          </div>
          <div className="p-4">
            {data.topAmplifiers.length === 0 ? (
              <p className="text-[13px] text-center py-6" style={{ color: "hsl(var(--muted-foreground))" }}>No amplifier data yet.</p>
            ) : (
              <div className="space-y-2.5">
                {data.topAmplifiers.map((a, i) => (
                  <div key={a.model} className="flex items-center gap-3">
                    <span className="text-[11px] font-medium w-5 text-right shrink-0" style={{ color: "hsl(var(--muted-foreground))" }}>
                      {i + 1}
                    </span>
                    <div className="flex-1 min-w-0">
                      <div className="flex items-center justify-between mb-1">
                        <span className="text-[12px] text-[hsl(var(--foreground))] truncate pr-2">{a.model}</span>
                        <span className="text-[11px] font-medium shrink-0" style={{ color: "hsl(var(--o-orange))" }}>
                          {a.count}
                        </span>
                      </div>
                      <div className="h-1 rounded-full overflow-hidden" style={{ background: "hsl(var(--foreground)/0.06)" }}>
                        <div
                          className="h-full rounded-full transition-all"
                          style={{ width: `${(a.count / maxAmpCount) * 100}%`, background: "hsl(var(--o-orange))" }}
                        />
                      </div>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      </div>

      <div
        className="rounded-lg overflow-hidden"
        style={{ background: "hsl(var(--card))", border: "1px solid hsl(var(--foreground)/0.08)" }}
      >
        <div
          className="px-5 py-3 flex items-center gap-2"
          style={{ background: "hsl(var(--muted))", borderBottom: "1px solid hsl(var(--foreground)/0.06)" }}
        >
          <Clock className="w-4 h-4" style={{ color: "hsl(var(--primary))" }} strokeWidth={1.5} />
          <span className="text-[13px] font-medium text-[hsl(var(--foreground))]">Recent Activity</span>
          <span className="text-[11px] ml-auto" style={{ color: "hsl(var(--muted-foreground))" }}>last 10 projects</span>
        </div>
        {data.recentActivity.length === 0 ? (
          <div className="px-5 py-8 text-center text-[13px]" style={{ color: "hsl(var(--muted-foreground))" }}>
            No recent activity.
          </div>
        ) : (
          <div className="divide-y" style={{ borderColor: "hsl(var(--foreground)/0.06)" }}>
            {data.recentActivity.map((item) => (
              <div key={item.id} className="flex items-center justify-between px-5 py-3">
                <div className="flex items-center gap-3 min-w-0">
                  <div
                    className="w-7 h-7 rounded-full flex items-center justify-center text-[11px] font-medium shrink-0"
                    style={{ background: "hsl(var(--primary)/0.15)", color: "hsl(var(--primary))" }}
                  >
                    {item.userName.charAt(0).toUpperCase()}
                  </div>
                  <div className="min-w-0">
                    <div className="text-[13px] text-[hsl(var(--foreground))] font-medium truncate">{item.projectName}</div>
                    <div className="text-[11px]" style={{ color: "hsl(var(--muted-foreground))" }}>
                      {item.userName}
                    </div>
                  </div>
                </div>
                <span className="text-[11px] shrink-0 ml-3" style={{ color: "hsl(var(--muted-foreground))" }}>
                  {timeAgo(item.updatedAt)}
                </span>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
