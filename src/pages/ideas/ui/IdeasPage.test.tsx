import { describe, expect, it } from "vitest";
import { createFakeIdeasSource, FAKE_IDEA_PROBLEMS, fakeIdeas } from "../api/fakeIdeas";
import { IdeasStore } from "../model/IdeasStore";
import { ProjectsStore } from "@/entities/project/model/ProjectsStore";
import { project } from "@/test/fixtures";
import { projectsSource } from "@/test/api";
import { renderPage } from "@/test/render";
import { createIdeasPageExportSource, IdeasPage } from "./IdeasPage";

const now = new Date(2026, 10, 27, 12, 0, 0, 0);

function stores() {
  const ideas = new IdeasStore(createFakeIdeasSource({ now: () => now }), {
    now: () => now,
  });
  ideas.items = fakeIdeas(now);
  ideas.problems = FAKE_IDEA_PROBLEMS;
  ideas.loaded = true;
  const projects = new ProjectsStore(projectsSource());
  projects.items = [
    project({ id: "lv24", name: "LV24" }),
    project({ id: "lv24-brain", name: "LV24 Brain" }),
    project({ id: "lv24-brain-desktop", name: "LV24 Brain Desktop" }),
    project({ id: "personal", name: "Personal" }),
  ];
  projects.loaded = true;
  projects.selectedId = "lv24";
  return { ideas, projects };
}

describe("IdeasPage", () => {
  it("renders the Focus groups, chips and the collapsed Done group", () => {
    const { ideas, projects } = stores();
    const html = renderPage(<IdeasPage ideas={ideas} projects={projects} />);

    expect(html).toContain('<h2 class="sr-only">Ideas</h2>');
    expect(html).toContain("5 open");
    expect(html).toContain("2 due today");
    expect(html).toContain("Overdue");
    expect(html).toContain("Today");
    expect(html).toContain("Next 7 days");
    expect(html).toContain("Later");
    expect(html).toContain("Позвонить стоматологу");
    expect(html).toContain("2d overdue");
    expect(html).toContain("18:00");
    expect(html).not.toContain("Remind 2 h");
    expect(html).toContain("All day");
    expect(html).toContain("LV24 Brain Desktop");
    expect(html).toContain("idea-row--high");
    expect(html).toContain('aria-expanded="false"');
    expect(html).not.toContain("Починить футер");
    expect(html).toContain('role="tabpanel"');
    expect(html).toContain('role="tablist"');
    expect(html).toContain('aria-selected="true"');
  });

  it("expands Done and strikes completed titles through", () => {
    const { ideas, projects } = stores();
    ideas.setShowDone(true);
    const html = renderPage(<IdeasPage ideas={ideas} projects={projects} />);
    expect(html).toContain('aria-expanded="true"');
    expect(html).toContain("<s>Починить футер</s>");
    expect(html).toContain("Перейти на Tailwind");
    expect(html).toContain("Dropped");
  });

  it("switches to the flat All view with every status", () => {
    const { ideas, projects } = stores();
    ideas.setView("all");
    const html = renderPage(<IdeasPage ideas={ideas} projects={projects} />);
    expect(html).toContain("Починить футер");
    expect(html).toContain("Посмотреть курс по Rust");
    expect(html).toContain("Someday");
    expect(html).toContain("Doing");
  });

  it("opens the calendar tab with the grid, agenda and export", () => {
    const { ideas, projects } = stores();
    ideas.setView("calendar");
    const html = renderPage(<IdeasPage ideas={ideas} projects={projects} />);
    expect(html).toContain("Calendar");
    expect(html).toContain('role="grid"');
    expect(html).toContain("November 2026");
    expect(html).toContain("Export .ics");
    expect(html).toContain("Agenda");
    expect(html).toContain("Тёмная тема для календаря");
    expect(html).not.toContain("idea-groups");
    expect((html.match(/role="gridcell"/g) ?? []).length).toBe(42);
  });

  it("exports only the visible scope through the default source", async () => {
    const { ideas } = stores();
    const source = createIdeasPageExportSource(ideas);
    const all = await source.fetchIcs();
    expect(all).toContain("SUMMARY:Тёмная тема для календаря");
    expect(all).toContain("SUMMARY:Позвонить стоматологу");

    ideas.setQuery("стоматолог");
    const filtered = await source.fetchIcs();
    expect(filtered).toContain("SUMMARY:Позвонить стоматологу");
    expect(filtered).not.toContain("SUMMARY:Тёмная тема для календаря");
  });

  it("filters by search and shows the no-match state", () => {
    const { ideas, projects } = stores();
    ideas.setQuery("стоматолог");
    const filtered = renderPage(
      <IdeasPage ideas={ideas} projects={projects} />,
    );
    expect(filtered).toContain("Позвонить стоматологу");
    expect(filtered).not.toContain("Тёмная тема для календаря");

    ideas.setQuery("zzz");
    const empty = renderPage(<IdeasPage ideas={ideas} projects={projects} />);
    expect(empty).toContain("No ideas match the search.");
    expect(empty).toContain("Clear search");
  });

  it("renders the empty state for a fresh list", () => {
    const { ideas, projects } = stores();
    ideas.items = [];
    const html = renderPage(<IdeasPage ideas={ideas} projects={projects} />);
    expect(html).toContain("Ideas captured in chat appear here.");
    expect(html).not.toContain("Press n");
  });

  it("uses the project-specific empty copy in project scope", () => {
    const { ideas, projects } = stores();
    ideas.setProject("lv24");
    ideas.setScope("project");
    const html = renderPage(<IdeasPage ideas={ideas} projects={projects} />);
    expect(html).toContain("No ideas in this project.");
  });

  it("surfaces a truncated list instead of silently dropping rows", () => {
    const { ideas, projects } = stores();
    ideas.total = 1001;
    const html = renderPage(<IdeasPage ideas={ideas} projects={projects} />);
    expect(html).toContain("Showing 8 of 1001 ideas.");
  });

  it("shows loading, load errors and problem rows", () => {
    const { ideas, projects } = stores();
    ideas.loaded = false;
    expect(
      renderPage(<IdeasPage ideas={ideas} projects={projects} />),
    ).toContain("Loading ideas…");

    ideas.loaded = true;
    ideas.error = "engine offline";
    const html = renderPage(<IdeasPage ideas={ideas} projects={projects} />);
    expect(html).toContain('role="alert"');
    expect(html).toContain("engine offline");
    expect(html).toContain("Unreadable idea files");
    expect(html).toContain(FAKE_IDEA_PROBLEMS[0].path);
    expect(html).toContain("git conflict markers");
  });

  it("posts completion and trash undo to the feedback channel, not inline", () => {
    // Effects do not run in the static renderer, so the inline copy must be
    // gone and the global channel must be mounted for the page effects.
    const { ideas, projects } = stores();
    ideas.lastCompleted = ideas.items[0];
    ideas.lastTrashed = ideas.items[1];
    const html = renderPage(<IdeasPage ideas={ideas} projects={projects} />);
    expect(html).toContain('class="feedback-channel"');
    expect(html).not.toContain("moved to trash.");
    expect(html).not.toContain("completed.");
  });

  it("keeps completion feedback out of the flow above the list", () => {
    // Arrange
    const { ideas, projects } = stores();
    ideas.lastCompleted = ideas.items[0];
    ideas.lastTrashed = ideas.items[1];
    ideas.actionError = "engine busy";
    ideas.quickAddError = "title too long";

    // Act
    const html = renderPage(<IdeasPage ideas={ideas} projects={projects} />);

    // Assert
    const listAt = html.indexOf('id="ideas-list"');
    expect(listAt).toBeGreaterThan(-1);
    expect(html.slice(0, listAt)).not.toMatch(/class="notice[ "]/);
  });

  it("folds the hint into the quick-add placeholder and labels the scope", () => {
    const { ideas, projects } = stores();
    const html = renderPage(<IdeasPage ideas={ideas} projects={projects} />);
    expect(html).not.toContain('<p class="muted small">Enter adds');
    expect(html).toMatch(/id="ideas-quick-add"[^>]*title="Enter adds/);
    expect(html).toMatch(/<span class="sr-only">Project scope<\/span>/);
    expect(html).not.toContain('<h2>Ideas</h2>');
    expect(html).not.toMatch(/id="ideas-list"[^>]*tabindex/);
  });

  it("renders the quick-add form and search box labels", () => {
    const { ideas, projects } = stores();
    const html = renderPage(<IdeasPage ideas={ideas} projects={projects} />);
    expect(html).toContain('for="ideas-quick-add"');
    expect(html).toContain("Capture an idea…");
    expect(html).toContain('type="submit"');
    expect(html).toContain(">Add</button>");
    expect(html).toContain('for="ideas-search"');
    expect(html).toContain("Search ideas…");
  });

  it("renders the drawer for an open idea with editable fields", () => {
    const { ideas, projects } = stores();
    const target = ideas.items[1];
    ideas.drawerId = target.id;
    const html = renderPage(<IdeasPage ideas={ideas} projects={projects} />);
    expect(html).toContain('role="dialog"');
    expect(html).toContain('aria-modal="true"');
    expect(html).toContain(`data-testid="idea-drawer-title">${target.title}</h2>`);
    expect(html).toContain('id="idea-title"');
    expect(html).toContain("Тёмная тема для календаря");
    expect(html).toContain('id="idea-project"');
    expect(html).toContain("Changes save automatically.");
    expect(html).toContain(">Delete</button>");
    expect(html).toContain(`data-idea-id="${target.id}"`);
  });

  it("asks before marking done from a reminder and leaves the idea open", () => {
    const { ideas, projects } = stores();
    const target = ideas.items[1];
    ideas.drawerId = target.id;
    const html = renderPage(
      <IdeasPage ideas={ideas} projects={projects} />,
      "en",
      [`/ideas?focus=${target.id}&confirm=done`],
    );
    expect(html).toContain('data-testid="ideas-done-confirm"');
    expect(html).toContain("Mark this idea as done?");
    expect(html).toContain('data-testid="ideas-done-confirm-btn"');
    expect(html).toContain(">Mark done</button>");
    expect(ideas.items[1]?.status).not.toBe("done");

    const plain = renderPage(
      <IdeasPage ideas={ideas} projects={projects} />,
      "en",
      [`/ideas?focus=${target.id}`],
    );
    expect(plain).not.toContain("ideas-done-confirm");
  });

  it("translates the headings and groups", () => {
    const { ideas, projects } = stores();
    const ru = renderPage(
      <IdeasPage ideas={ideas} projects={projects} />,
      "ru",
    );
    expect(ru).toContain('<h2 class="sr-only">Идеи</h2>');
    expect(ru).toContain("Сегодня");
    expect(ru).toContain("Ближайшие 7 дней");

    const zh = renderPage(
      <IdeasPage ideas={ideas} projects={projects} />,
      "zh",
    );
    expect(zh).toContain('<h2 class="sr-only">想法</h2>');
    expect(zh).toContain("今天");
  });

  it("registers Review as the fourth tab and renders its panel", () => {
    const { ideas, projects } = stores();
    ideas.setView("review");
    const html = renderPage(<IdeasPage ideas={ideas} projects={projects} />);
    const tabs = html.match(/role="tab"[^>]*>[^<]*</g) ?? [];
    expect(tabs.map((tab) => tab.slice(tab.lastIndexOf(">") + 1, -1))).toEqual([
      "Focus",
      "All",
      "Calendar",
      "Review",
    ]);
    expect(html).toMatch(/aria-selected="true"[^>]*>Review</);
    expect(html).toContain('data-testid="ideas-review-root"');
    expect(html).not.toContain('data-testid="ideas-group-list"');
    // The review shows its own problem notice; the list one would repeat it.
    expect(html).not.toContain('data-testid="ideas-problems"');
    // List-only chrome: search, open/today badges and the truncation notice.
    expect(html).not.toContain('data-testid="ideas-search-input"');
    expect(html).not.toContain("5 open");
  });
});
