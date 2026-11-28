import { describe, expect, it, vi } from "vitest";
import { renderPage } from "@/test/render";
import { ContextInbox, type NotesWindowApi } from "@/features/notes-window";
import { NotesShell } from "./NotesShell";

vi.mock("@tauri-apps/api/window", () => ({
  getCurrentWindow: () => ({ label: "notes", isAlwaysOnTop: async () => false }),
}));

const api: NotesWindowApi = {
  takeContext: async () => null,
  setAlwaysOnTop: async (on) => on,
  isAlwaysOnTop: async () => false,
  hide: async () => undefined,
};

describe("NotesShell", () => {
  it.each([
    ["en", "Keep on top", "Hide", "Notes"],
    ["ru", "Поверх окон", "Скрыть", "Заметки"],
    ["zh", "置顶", "隐藏", "笔记"],
  ] as const)("renders the %s header controls and placeholder", (locale, pin, hide, title) => {
    const html = renderPage(<NotesShell api={api} inbox={new ContextInbox(api.takeContext)} />, locale);
    expect(html).toContain('data-testid="notes-shell-root"');
    expect(html).toContain('data-testid="notes-shell-body"');
    expect(html).toMatch(/data-testid="notes-window-pin"[^>]*>/);
    expect(html).toContain('aria-pressed="false"');
    expect(html).toContain('role="toolbar"');
    expect(html).toContain(`>${pin}<`);
    expect(html).toContain(`>${hide}<`);
    expect(html).toContain(`>${title}</h1>`);
  });

  it("has no inline styles", () => {
    expect(renderPage(<NotesShell api={api} inbox={new ContextInbox(api.takeContext)} />)).not.toContain("style=");
  });
});
