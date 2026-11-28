import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

// Shared stores call Tauri `listen()` unconditionally, and the notes window
// has no event permission. The notes branch must never construct them.
const spies = vi.hoisted(() => {
  const constructed: string[] = [];
  const store = (name: string) =>
    vi.fn(function listeningStore() {
      constructed.push(name);
      throw new Error(`listening store constructed: ${name}`);
    });
  return {
    constructed,
    label: { current: "notes" },
    EngineStore: store("EngineStore"),
    SettingsStore: store("SettingsStore"),
    RemindersStore: store("RemindersStore"),
    listen: vi.fn(async () => () => undefined),
  };
});

vi.mock("@tauri-apps/api/window", () => ({
  getCurrentWindow: () => ({
    label: spies.label.current,
    isAlwaysOnTop: async () => false,
  }),
}));
vi.mock("@tauri-apps/api/event", () => ({ listen: spies.listen }));
// The node test environment has no `window` for HashRouter.
vi.mock("react-router-dom", async (importOriginal) => {
  const actual = await importOriginal<typeof import("react-router-dom")>();
  const { createElement } = await import("react");
  return {
    ...actual,
    HashRouter: ({ children }: { children?: React.ReactNode }) =>
      createElement(actual.MemoryRouter, { initialEntries: ["/notes"] }, children),
  };
});
vi.mock("@/entities/engine/model/EngineStore", () => ({
  EngineStore: spies.EngineStore,
}));
vi.mock("@/entities/settings/model/SettingsStore", () => ({
  SettingsStore: spies.SettingsStore,
}));
vi.mock("@/features/reminders/model/RemindersStore", () => ({
  RemindersStore: spies.RemindersStore,
}));

const { App } = await import("./App");

describe("App window branch", () => {
  beforeEach(() => {
    spies.constructed.length = 0;
    spies.listen.mockClear();
  });

  it("renders the notes shell in the notes window without listening stores", () => {
    spies.label.current = "notes";
    const html = renderToStaticMarkup(<App />);
    expect(html).toContain('data-testid="notes-shell-root"');
    expect(html).toContain('data-testid="notes-page-root"');
    expect(spies.constructed).toEqual([]);
    expect(spies.EngineStore).not.toHaveBeenCalled();
    expect(spies.SettingsStore).not.toHaveBeenCalled();
    expect(spies.RemindersStore).not.toHaveBeenCalled();
    expect(spies.listen).not.toHaveBeenCalled();
  });

  it("renders the capture bar in the capture window without listening stores", () => {
    spies.label.current = "capture";
    const html = renderToStaticMarkup(<App />);
    expect(html).toContain('data-testid="capture-page-root"');
    expect(html).toContain('data-testid="capture-input"');
    expect(html).not.toContain('data-testid="notes-shell-root"');
    expect(spies.constructed).toEqual([]);
    expect(spies.EngineStore).not.toHaveBeenCalled();
    expect(spies.SettingsStore).not.toHaveBeenCalled();
    expect(spies.RemindersStore).not.toHaveBeenCalled();
    expect(spies.listen).not.toHaveBeenCalled();
  });

  it("builds the root store in the main window (control for the spies)", () => {
    spies.label.current = "main";
    expect(() => renderToStaticMarkup(<App />)).toThrow(
      /listening store constructed/,
    );
    expect(spies.constructed.length).toBeGreaterThan(0);
  });
});
