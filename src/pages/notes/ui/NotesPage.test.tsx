import { runInAction } from "mobx";
import { describe, expect, it } from "vitest";
import { renderPage } from "@/test/render";
import { createFakeMemosSource, memoFixture } from "../api/fakeMemos";
import { NotesStore } from "../model/NotesStore";
import { NotesPage, notesSectionOrder } from "./NotesPage";

const windowApi = { hide: async () => undefined };

function storeWith(setup?: (store: NotesStore) => void): NotesStore {
  const store = new NotesStore({ source: createFakeMemosSource() });
  const memo = memoFixture({ effectiveTitle: "Pricing thoughts", author: "agent", source: "mcp", pinned: true });
  runInAction(() => {
    store.items = [memo];
    store.loaded = true;
    store.selectedId = memo.id;
    store.selected = memo;
    store.draft = { title: "", body: memo.body };
    setup?.(store);
  });
  return store;
}

describe("NotesPage", () => {
  it.each([
    ["en", "All", "Pinned", "Trash", "New note", "Agent", "Saved"],
    ["ru", "Все", "Закреплённые", "Корзина", "Новая заметка", "Агент", "Сохранено"],
    ["zh", "全部", "已置顶", "回收站", "新建笔记", "代理", "已保存"],
  ] as const)("renders the %s labels, roles and test ids", (locale, all, pinned, trash, create, agent, saved) => {
    const store = storeWith((s) => {
      s.saveState = "saved";
    });
    const html = renderPage(<NotesPage store={store} windowApi={windowApi} />, locale);
    expect(html).toContain('data-testid="notes-page-root"');
    expect(html).toContain('data-testid="notes-list"');
    expect(html).toContain('role="listbox"');
    expect(html).toContain('role="option"');
    expect(html).toContain('aria-selected="true"');
    expect(html).toMatch(/<textarea[^>]*data-testid="notes-editor"/);
    expect(html).toContain('data-testid="notes-save-status"');
    expect(html).toContain('data-testid="notes-list-select"');
    expect(html).toContain(`>${all}<`);
    expect(html).toContain(`>${pinned}<`);
    expect(html).toContain(`>${trash}<`);
    expect(html).toContain(`>${create}<`);
    expect(html).toContain(`>${agent}<`);
    expect(html).toContain(`>${saved}<`);
    expect(html).toContain("Pricing thoughts");
  });

  it("shows Keep mine / Take theirs on a conflict", () => {
    const store = storeWith((s) => {
      s.saveState = "conflict";
      s.conflict = { theirs: memoFixture({ body: "their text" }), currentRevision: "2026-11-28T09:30:00.000Z", op: { kind: "text" } };
    });
    const html = renderPage(<NotesPage store={store} windowApi={windowApi} />, "en");
    expect(html).toContain('data-testid="notes-conflict"');
    expect(html).toContain(">Keep mine<");
    expect(html).toContain(">Take theirs<");
    expect(html).toContain("their text");
    // "Your text" is shown once, in the panel, not again in the textarea.
    expect(html).not.toMatch(/<textarea[^>]*data-testid="notes-editor"/);
  });

  it("puts the find row before the picker and editor, and after them when short", () => {
    expect(notesSectionOrder(false)).toEqual(["find", "pick", "layout"]);
    expect(notesSectionOrder(true)).toEqual(["pick", "layout", "find"]);
    // No media in the node renderer: the default order is the DOM order.
    const html = renderPage(<NotesPage store={storeWith()} windowApi={windowApi} />, "en");
    expect(html.indexOf('data-testid="notes-search"')).toBeLessThan(
      html.indexOf('data-testid="notes-list-select"'),
    );
  });

  it("names the New note button even when its label is hidden", () => {
    const html = renderPage(<NotesPage store={storeWith()} windowApi={windowApi} />, "en");
    expect(html).toMatch(/aria-label="New note"[^>]*data-testid="notes-new"/);
  });

  it("marks a problem file read-only with a git hint", () => {
    const store = storeWith((s) => {
      s.problem = { path: "projects/personal/memos/x.md", reason: "conflict markers" };
      s.saveState = "error";
    });
    const html = renderPage(<NotesPage store={store} windowApi={windowApi} />, "en");
    expect(html).toContain('data-testid="notes-problem"');
    expect(html).toMatch(/<textarea[^>]*readOnly=""|<textarea[^>]*readonly=""/);
    expect(html).toContain("git");
  });

  it("renders the personal-project confirm", () => {
    const store = storeWith((s) => {
      s.personalConfirm = true;
    });
    const html = renderPage(<NotesPage store={store} windowApi={windowApi} />, "en");
    expect(html).toContain("Create personal project?");
  });

  it("previews Markdown as text only", () => {
    const store = storeWith((s) => {
      s.preview = true;
      s.draft = { title: "", body: "# Head\n\n<script>alert(1)</script>" };
    });
    const html = renderPage(<NotesPage store={store} windowApi={windowApi} />, "en");
    expect(html).toContain('data-testid="notes-preview"');
    expect(html).not.toContain("<script>");
    expect(html).toContain("&lt;script&gt;");
  });

  it("keeps the listbox reachable by keyboard when nothing is selected", () => {
    const store = storeWith((s) => {
      s.selectedId = null;
      s.selected = null;
    });
    const html = renderPage(<NotesPage store={store} windowApi={windowApi} />, "en");
    expect(html).toMatch(/role="option" aria-selected="false" tabindex="0"/i);
  });

  it("offers the filters as a select for narrow windows", () => {
    const html = renderPage(<NotesPage store={storeWith()} windowApi={windowApi} />, "en");
    expect(html).toContain('data-testid="notes-filter-select"');
  });

  it("says that the pin is re-applied on a pin conflict", () => {
    const store = storeWith((s) => {
      s.saveState = "conflict";
      s.conflict = { theirs: memoFixture({ body: "their text" }), currentRevision: "r2", op: { kind: "pin", pinned: true } };
    });
    const html = renderPage(<NotesPage store={store} windowApi={windowApi} />, "en");
    expect(html).toContain("re-applies your pin change");
    expect(html).not.toContain("Your text is kept");
  });

  it("shows the pending context switch", async () => {
    const store = storeWith((s) => {
      s.dirty = true;
      s.saveState = "conflict";
      s.conflict = { theirs: memoFixture(), currentRevision: "r2", op: { kind: "text" } };
    });
    await store.applyContext("project:lv24-brain");
    const html = renderPage(<NotesPage store={store} windowApi={windowApi} />, "en");
    expect(html).toContain('data-testid="notes-switch-pending"');
    expect(html).toContain("Switching to Project: lv24-brain after this note is saved");
  });

  it("has no inline styles", () => {
    expect(renderPage(<NotesPage store={storeWith()} windowApi={windowApi} />)).not.toContain("style=");
  });
});

describe("NotesPage accessible names", () => {
  it.each(["en", "ru", "zh"] as const)("gives the %s editor section and its toolbar distinct names", (locale) => {
    const html = renderPage(<NotesPage store={storeWith()} windowApi={windowApi} />, locale);
    const section = html.match(/<section class="notes-editor-pane" aria-label="([^"]+)"/)?.[1];
    const toolbar = html.match(/role="toolbar" aria-label="([^"]+)"/g)?.map((tag) => tag.match(/aria-label="([^"]+)"/)![1]);
    expect(section).toBeTruthy();
    expect(toolbar?.length).toBeGreaterThan(0);
    expect(toolbar).not.toContain(section);
  });
});
