import { describe, expect, it, vi } from "vitest";
import { renderPage } from "@/test/render";
import {
  parseCaptureStatus,
  type CaptureSettingsApi,
  type CaptureStatus,
} from "../api/captureSettingsApi";
import { CaptureSettingsStore } from "../model/CaptureSettingsStore";
import { CaptureSettings } from "./CaptureSettings";

const off: CaptureStatus = { enabled: false, shortcut: "Ctrl+Alt+Space", error: null };

function makeStore(overrides: Partial<CaptureSettingsApi> = {}) {
  const api = {
    get: vi.fn(async () => off),
    set: vi.fn(async (request: { enabled: boolean; shortcut: string }) => ({
      enabled: request.enabled,
      shortcut: request.shortcut.trim(),
      error: null,
    })),
    ...overrides,
  };
  return { api, store: new CaptureSettingsStore(api) };
}

describe("CaptureSettingsStore", () => {
  it("loads the default: off with Ctrl+Alt+Space", async () => {
    const { store } = makeStore();
    await store.load();
    expect(store.status).toEqual(off);
    expect(store.draft).toBe("Ctrl+Alt+Space");
  });

  it("enabling sends the current shortcut", async () => {
    const { store, api } = makeStore();
    await store.load();
    await store.setEnabled(true);
    expect(api.set).toHaveBeenCalledWith({ enabled: true, shortcut: "Ctrl+Alt+Space" });
    expect(store.status?.enabled).toBe(true);
  });

  it("turning off sends the stored shortcut, not a rejected draft", async () => {
    const { store, api } = makeStore({ get: vi.fn(async () => ({ ...off, enabled: true })) });
    await store.load();
    store.setDraft("Shift+");
    await store.setEnabled(false);
    expect(api.set).toHaveBeenCalledWith({ enabled: false, shortcut: "Ctrl+Alt+Space" });
    expect(store.status?.enabled).toBe(false);
  });

  it("a conflict keeps the toggle off and names the shortcut", async () => {
    const { store } = makeStore({
      set: vi.fn(async (request) => ({
        enabled: false,
        shortcut: request.shortcut,
        error: "conflict" as const,
      })),
    });
    await store.load();
    store.setDraft("Ctrl+Shift+K");
    await store.setEnabled(true);
    expect(store.status?.enabled).toBe(false);
    expect(store.error).toBe("conflict");
    expect(store.errorShortcut).toBe("Ctrl+Shift+K");
  });

  it("Apply after a startup conflict retries with the hotkey on", async () => {
    const { store, api } = makeStore({
      get: vi.fn(async () => ({ ...off, error: "conflict" as const })),
    });
    await store.load();
    await store.applyShortcut();
    expect(api.set).toHaveBeenCalledWith({ enabled: true, shortcut: "Ctrl+Alt+Space" });
    expect(store.status?.enabled).toBe(true);
    expect(store.error).toBeNull();
  });

  it("an invalid shortcut keeps the draft for editing", async () => {
    const { store } = makeStore({
      set: vi.fn(async () => ({ ...off, error: "modifier" as const })),
    });
    await store.load();
    store.setDraft("Shift+K");
    await store.applyShortcut();
    expect(store.draft).toBe("Shift+K");
    expect(store.error).toBe("modifier");
    store.setDraft("Ctrl+K");
    expect(store.error).toBeNull();
  });

  it("validates the command result at the boundary", () => {
    expect(parseCaptureStatus({ enabled: true, shortcut: "Alt+N", error: null })).toEqual({
      enabled: true,
      shortcut: "Alt+N",
      error: null,
    });
    expect(() => parseCaptureStatus({ enabled: "yes", shortcut: "Alt+N" })).toThrow();
    expect(() => parseCaptureStatus({ enabled: true, shortcut: "Alt+N", error: "boom" })).toThrow();
  });
});

describe("CaptureSettings", () => {
  it.each([
    ["en", "Quick capture", "Enable the quick-capture shortcut", "Apply shortcut"],
    ["ru", "Быстрая запись", "Включить сочетание быстрой записи", "Применить сочетание"],
    ["zh", "快速记录", "启用快速记录快捷键", "应用快捷键"],
  ] as const)("renders the %s section off by default", async (locale, title, toggle, apply) => {
    const { store } = makeStore();
    await store.load();
    const html = renderPage(<CaptureSettings store={store} />, locale);
    expect(html).toContain('data-testid="capture-settings-card"');
    expect(html).toContain('data-testid="capture-settings-toggle"');
    expect(html).toContain('data-testid="capture-settings-shortcut-input"');
    expect(html).toContain('data-testid="capture-settings-apply-btn"');
    expect(html).toContain(title);
    expect(html).toContain(toggle);
    expect(html).toContain(apply);
    expect(html).toContain('value="Ctrl+Alt+Space"');
    expect(html).not.toContain('checked=""');
    expect(html).not.toContain("style=");
  });

  it("shows the conflict error and keeps the toggle off", async () => {
    const { store } = makeStore({
      set: vi.fn(async (request) => ({
        enabled: false,
        shortcut: request.shortcut,
        error: "conflict" as const,
      })),
    });
    await store.load();
    await store.setEnabled(true);
    const html = renderPage(<CaptureSettings store={store} />);
    expect(html).toContain("Ctrl+Alt+Space is already used by another app");
    expect(html).toContain('aria-invalid="true"');
    expect(html).not.toContain('checked=""');
  });

  it("a refused Apply that kept the old shortcut says it stays active", async () => {
    const { store } = makeStore({
      get: vi.fn(async () => ({ ...off, enabled: true })),
      set: vi.fn(async () => ({
        enabled: true,
        shortcut: "Ctrl+Alt+Space",
        error: "conflict" as const,
      })),
    });
    await store.load();
    store.setDraft("Ctrl+Shift+K");
    await store.applyShortcut();
    const html = renderPage(<CaptureSettings store={store} />);
    expect(html).toContain("Ctrl+Shift+K is already used by another app");
    expect(html).toContain("Ctrl+Alt+Space stays active");
    expect(html).toContain('checked=""');
    expect(store.draft).toBe("Ctrl+Alt+Space");
  });

  it("shows the active hint when registered", async () => {
    const { store } = makeStore({ get: vi.fn(async () => ({ ...off, enabled: true })) });
    await store.load();
    const html = renderPage(<CaptureSettings store={store} />, "ru");
    expect(html).toContain('checked=""');
    expect(html).toContain("Включено: нажмите Ctrl+Alt+Space в любом приложении.");
  });
});
