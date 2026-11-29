import { describe, expect, it } from "vitest";
import { REMINDER_LEAD_PRESETS } from "@/entities/ideas";
import { fakeIdeas } from "../api/fakeIdeas";
import { renderPage } from "@/test/render";
import { IdeaDrawer } from "./IdeaDrawer";

const now = new Date(2026, 10, 27, 12, 0, 0, 0);
const projects = [
  { id: "lv24", name: "LV24" },
  { id: "lv24-brain-desktop", name: "LV24 Brain Desktop" },
  { id: "personal", name: "Personal" },
];

function renderDrawer(
  index: number,
  overrides: { error?: string | null; onOpenNotes?: () => void } = {},
) {
  const idea = fakeIdeas(now)[index];
  return renderPage(
    <IdeaDrawer
      idea={idea}
      projects={projects}
      saving={false}
      error={overrides.error ?? null}
      onSave={() => undefined}
      onSnooze={async () => ({ status: "error" as const })}
      onTrash={() => undefined}
      onClose={() => undefined}
      onOpenNotes={overrides.onOpenNotes}
    />,
  );
}

describe("IdeaDrawer", () => {
  it("renders every editable field with the idea values", () => {
    const html = renderDrawer(1);
    expect(html).toContain('role="dialog"');
    expect(html).toContain("Тёмная тема для календаря");
    expect(html).toContain('id="idea-status"');
    expect(html).toContain('value="open" selected');
    expect(html).toContain('id="idea-priority"');
    expect(html).toContain('value="normal" selected');
    expect(html).toContain('id="idea-project"');
    expect(html).toContain('value="lv24-brain-desktop"');
    expect(html).toContain('id="idea-project-options"');
    expect(html).toContain('id="idea-due-date"');
    expect(html).toContain('value="2026-11-27"');
    expect(html).toContain('id="idea-due-time"');
    expect(html).toContain('value="18:00"');
    expect(html).toContain('id="idea-reminder"');
    expect(html).toContain('value="120" selected');
    expect(html).toContain('id="idea-tags"');
    expect(html).toContain('value="ui, calendar"');
    expect(html).toContain('id="idea-body"');
    expect(html).toContain("Проверить контраст и клавиатуру.");
    expect(html).toContain("session · opencode");
    expect(html).toContain("Changes save automatically.");
    expect(html).toContain("Delete");
    expect(html).toContain('for="idea-title"');
  });

  it("keeps an all-day idea on the date input only", () => {
    const html = renderDrawer(0);
    expect(html).toContain('value="2026-11-25"');
    expect(html).toContain('id="idea-due-time"');
    expect(html).not.toContain('value="09:00"');
    expect(html).toContain("Remind"); // the label, even without a lead
  });

  it("shows an action error once, as a quiet inline status", () => {
    // Without a failed field save of its own the drawer does not call it a
    // save failure (see drawer.test for the per-action wording).
    const html = renderDrawer(1, { error: "write failed" });
    expect(html).not.toContain('role="alert"');
    expect(html).not.toContain('class="notice');
    expect(html).toContain("Action failed: write failed");
    expect((html.match(/write failed/g) ?? []).length).toBe(1);
  });

  it("uses the idea title as the heading and has no Save button", () => {
    const html = renderDrawer(1);
    expect(html).toMatch(/<h2[^>]*>Тёмная тема для календаря<\/h2>/);
    expect(html).not.toContain("Idea details");
    expect(html).not.toContain(">Save<");
    expect(html).toContain('data-testid="idea-drawer-status"');
    expect(html).toContain('data-testid="idea-drawer-footer"');
  });

  it("offers the Settings reminder presets plus the idea's custom lead", () => {
    const html = renderDrawer(1);
    const select = html.slice(
      html.indexOf('id="idea-reminder"'),
      html.indexOf("</select>", html.indexOf('id="idea-reminder"')),
    );
    expect(html).toContain('<select id="idea-reminder"');
    expect((select.match(/<option/g) ?? []).length).toBe(
      REMINDER_LEAD_PRESETS.length + 1,
    );
    expect(select).toContain(">At the due time</option>");
    expect(select).toContain(">10 minutes before</option>");
    expect(select).toContain(">1 day before</option>");
    expect(select).toContain(">120 minutes before</option>");
    expect(html).not.toContain('type="number"');
  });

  it("offers snooze for an open idea, with tomorrow wired to the engine phrase", () => {
    const html = renderDrawer(1);
    expect(html).toContain('data-testid="idea-drawer-snooze-btn"');
    expect(html).toContain('aria-expanded="false"');
    expect(html).toContain('data-testid="idea-drawer-snooze-menu"');
    expect(html).toContain('data-until="in 1h"');
    expect(html).toContain('data-until="tomorrow"');
    expect(html).toContain('data-until="next week"');
    expect(html).toContain('data-testid="idea-drawer-snooze-custom-input"');
    // The custom field's submit differs from the footer "Snooze" toggle.
    expect(html).toMatch(/data-testid="idea-drawer-snooze-apply-btn"[^>]*>Apply</);
  });

  it("uses the shared snooze menu, opening above the footer with the drawer test ids", () => {
    const html = renderDrawer(1);
    for (const id of ["1h", "tomorrow", "next-week"]) {
      expect(html).toContain(`data-testid="idea-drawer-snooze-${id}"`);
    }
    expect(html).toMatch(/class="idea-snooze-menu"[^>]*data-testid="idea-drawer-snooze-menu"/);
    expect(html).not.toContain("idea-snooze-menu is-below");
  });

  it("hides snooze on done and dropped ideas", () => {
    expect(renderDrawer(6)).not.toContain("idea-drawer-snooze");
    expect(renderDrawer(7)).not.toContain("idea-drawer-snooze");
  });

  it("keeps the completion note compact", () => {
    const html = renderDrawer(6);
    expect(html).toMatch(/id="idea-completion-note" class="input idea-note-input"/);
  });

  it("offers only valid status transitions and the completion note", () => {
    const done = renderDrawer(6);
    expect(done).toContain('id="idea-completion-note"');
    expect(done).toContain(">Open</option>");
    expect(done).not.toContain(">Someday</option>");
    expect(done).not.toContain(">Doing</option>");

    const dropped = renderDrawer(7);
    expect(dropped).toContain(
      "Не нужно: уже есть свои токены и классы.",
    );
    expect(dropped).toContain(">Open</option>");
    expect(dropped).not.toContain(">Done</option>");
  });

  it("uses the transport-safe title limit and tag hint", () => {
    const html = renderDrawer(1);
    expect(html).toContain('maxLength="200"');
    expect(html).toContain("Comma-separated, up to 10.");
  });

  it("puts the Notes button in the header next to Close", () => {
    const html = renderDrawer(1, { onOpenNotes: () => undefined });
    const header = html.slice(
      html.indexOf("idea-drawer-header"),
      html.indexOf("idea-drawer-body"),
    );
    expect(header).toContain('data-testid="idea-drawer-notes-btn"');
    expect(header.indexOf("idea-drawer-notes-btn")).toBeLessThan(
      header.indexOf("idea-drawer-close-btn"),
    );
    expect(renderDrawer(1)).not.toContain("idea-drawer-notes-btn");
  });
});
