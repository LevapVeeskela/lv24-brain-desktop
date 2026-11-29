import { describe, expect, it, vi } from "vitest";
import type { ConnectionsStore } from "@/entities/connection/model/ConnectionsStore";
import type { EngineStore } from "@/entities/engine/model/EngineStore";
import type { IdeasTodaySource } from "@/entities/ideas";
import type { ProjectsStore } from "@/entities/project/model/ProjectsStore";
import type { RunsStore } from "@/entities/run/model/RunsStore";
import type { SettingsStore } from "@/entities/settings/model/SettingsStore";
import type { SyncStore } from "@/entities/sync/model/SyncStore";
import { renderPage } from "@/test/render";

// The card itself is covered by IdeasTodayCard.test.tsx; here it only echoes
// what the page passes, so the test pins the page → card wiring.
vi.mock("@/widgets/ideas-today/ui/IdeasTodayCard", () => ({
  IdeasTodayCard: ({ projectName }: { projectName?: (id: string) => string | undefined }) => (
    <output data-testid="ideas-today-wiring">
      {`known=${projectName?.("proj-a") ?? "-"};missing=${projectName?.("proj-x") ?? "-"}`}
    </output>
  ),
}));
vi.mock("@/widgets/engine-overview/ui/EngineOverview", () => ({ EngineOverview: () => null }));
vi.mock("@/widgets/run-log-panel/ui/RunLogPanel", () => ({ RunLogPanel: () => null }));

import { DashboardPage } from "./DashboardPage";

function renderDashboard(projects?: ProjectsStore): string {
  const engine = { isRunning: false, error: null } as unknown as EngineStore;
  const sync = { error: null, busy: false, summary: null } as unknown as SyncStore;
  const runs = { items: [], loaded: true, error: null, selectedRunId: null } as unknown as RunsStore;
  const connections = { items: [], count: 0, loaded: true, loading: false, error: null } as unknown as ConnectionsStore;
  return renderPage(
    <DashboardPage
      engine={engine}
      connections={connections}
      sync={sync}
      settings={{} as SettingsStore}
      runs={runs}
      ideas={{} as IdeasTodaySource}
      projects={projects}
    />,
  );
}

describe("DashboardPage", () => {
  it("passes registry names to the Ideas today card", () => {
    const projects = {
      items: [{ id: "proj-a", name: "Alpha project" }],
    } as unknown as ProjectsStore;
    const html = renderDashboard(projects);
    expect(html).toContain("known=Alpha project;missing=-");
  });

  it("passes a lookup that answers nothing without the projects store", () => {
    expect(renderDashboard()).toContain("known=-;missing=-");
  });
});
