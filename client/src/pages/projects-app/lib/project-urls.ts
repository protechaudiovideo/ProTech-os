type NamedProject = { id: string; name: string };

export function projectSlug(name: string): string {
  return name.normalize("NFKD").replace(/[\u0300-\u036f]/g, "")
    .toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "project";
}

export function projectPaths(projects: NamedProject[]): Map<string, string> {
  const paths = new Map<string, string>();
  const used = new Set<string>();
  for (const project of [...projects].sort((a, b) => a.id.localeCompare(b.id))) {
    const base = projectSlug(project.name);
    const duplicate = projects.some(p => p.id !== project.id && projectSlug(p.name) === base);
    let slug = duplicate ? `${base}-${project.id}` : base;
    while (used.has(slug) || projects.some(p => p.id === slug)) slug += `-${project.id}`;
    used.add(slug);
    paths.set(project.id, `/projects/${slug}`);
  }
  return paths;
}