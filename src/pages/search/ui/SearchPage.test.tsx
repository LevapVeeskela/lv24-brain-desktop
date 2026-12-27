import { describe, expect, it } from "vitest";
import { EngineStore } from "@/entities/engine/model/EngineStore";
import { SearchStore } from "@/entities/memory/model/SearchStore";
import { ProjectsStore } from "@/entities/project/model/ProjectsStore";
import { memorySource, projectsSource } from "@/test/api";
import { project, searchPage } from "@/test/fixtures";
import { renderPage } from "@/test/render";
import { SearchPage } from "./SearchPage";

function stores() {
  const projects = new ProjectsStore(projectsSource());
  projects.items = [project()];
  projects.loaded = true;
  projects.selectedId = "lv24";
  const search = new SearchStore(memorySource());
  search.setProject("lv24");
  return { projects, search, engine: new EngineStore() };
}

describe("SearchPage", () => {
  it.each([
    ["en", "Recency", "Importance", "Pin boost"],
    ["ru", "Давность", "Важность", "Вклад закрепления"],
    ["zh", "时效性", "重要性", "置顶加权"],
  ] as const)("links to each result's own project and translates real signals in %s", (locale, recency, importance, pin) => {
    const all = stores();
    const hit = {
      id: "state-1", kind: "state", title: "Status", preview: "", projectId: "проект 开发 #1?",
      score: 0.9, matchReasons: ["bm25", "importance", "pin", "recency", "vector"],
    };
    all.search.query = "status";
    all.search.allProjects = true;
    all.search.hits = [
      { ...hit, validFrom: "2026-01-03T05:30:00Z", explain: { bm25: 0.5, recency: 0, importance: 0.11, pin: 0.2, link: 0 } },
      { ...hit, kind: "note", id: "n 2", title: "A".repeat(300) },
      { ...hit, kind: "note", id: "", title: "", projectId: "", matchReasons: [] },
    ];
    const html = renderPage(<SearchPage {...all} />, locale);
    const project = encodeURIComponent(hit.projectId);
    expect(html).toContain(`href="/projects/${project}"`);
    expect(html).toContain(`href="/memory/note/n%202?project=${project}"`);
    expect(html).not.toContain('href="/projects/"');
    expect(html).not.toContain("project=lv24");
    expect(html).not.toContain("/memory/state/");
    expect(html).toContain("2026-01-03T05:30:00Z");
    expect(html).toContain(recency);
    expect(html).toContain(importance);
    expect(html).toContain(pin);
    expect(html).toContain("0.110");
    expect(html).not.toContain("undefined");
  });
  it("renders ranked results, filters and explain data", () => {
    const { projects, search, engine } = stores();
    const page = searchPage(
      [
        {
          id: "dec-1",
          projectId: "lv24",
          kind: "decision",
          title: "Use SQLite FTS5",
          preview: "Switched from LIKE queries.",
          score: 0.8,
          matchReasons: ["title"],
          explain: { bm25: 1, recency: 0.2, importance: 0.3, pin: 0, link: 0.1 },
        },
      ],
      { query: "sqlite" },
    );
    search.query = "sqlite";
    search.appliedQuery = "sqlite";
    search.searched = true;
    search.hits = page.hits;
    search.filters.explain = true;
    const html = renderPage(
      <SearchPage search={search} projects={projects} engine={engine} />,
    );
    expect(html).toContain('aria-label="Search records…"');
    expect(html).toContain("1 results");
    expect(html).toContain("Use SQLite FTS5");
    expect(html).toContain("/memory/decision/dec-1");
    expect(html).toContain("Score 0.80");
    expect(html).toContain("Ranking signals");
    expect(html).toContain("Explain ranking");
    expect(html).toContain(">Decision</label>");
  });

  it("renders the short-query and empty-result states", () => {
    const short = stores();
    short.search.query = "";
    expect(
      renderPage(
        <SearchPage
          search={short.search}
          projects={short.projects}
          engine={short.engine}
        />,
      ),
    ).toContain("Type at least 2 characters.");

    const empty = stores();
    empty.search.query = "nothing";
    empty.search.appliedQuery = "nothing";
    empty.search.searched = true;
    const html = renderPage(
      <SearchPage
        search={empty.search}
        projects={empty.projects}
        engine={empty.engine}
      />,
    );
    expect(html).toContain('No matches for &quot;nothing&quot;.');
  });

  it("shows search failures as an alert with retry", () => {
    const { projects, search, engine } = stores();
    search.query = "broken";
    search.appliedQuery = "broken";
    search.searched = true;
    search.error = "index down";
    const html = renderPage(
      <SearchPage search={search} projects={projects} engine={engine} />,
    );
    expect(html).toContain('role="alert"');
    expect(html).toContain("index down");
    expect(html).not.toContain("No matches");
    expect(html).toContain("Retry");
  });
});
