import { isValidElement, type ReactElement, type ReactNode } from "react";
import { describe, expect, it, vi } from "vitest";
import { ideaFixture } from "@/test/fixtures";
import { renderPage } from "@/test/render";
import { IdeaRow, type IdeaRowProps } from "./IdeaRow";

// The click case calls the component as a plain function (no DOM in the node
// test environment), so the i18n hook resolves English without a provider.
vi.mock("@/shared/i18n", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/shared/i18n")>();
  return {
    ...actual,
    useI18n: () => ({
      locale: "en" as const,
      setLocale: () => undefined,
      t: (key: Parameters<typeof actual.translate>[1], params?: Parameters<typeof actual.translate>[2]) =>
        actual.translate("en", key, params),
    }),
  };
});

const now = new Date(2026, 10, 27, 12, 0, 0, 0);

type ElementProps = Record<string, unknown> & { children?: ReactNode };

function renderRow(idea = ideaFixture(), extra: Partial<IdeaRowProps> = {}) {
  return renderPage(
    <ul>
      <IdeaRow
        idea={idea}
        now={now}
        locale="en"
        onOpen={() => undefined}
        onToggle={() => undefined}
        {...extra}
      />
    </ul>,
  );
}

function findElement(
  node: ReactNode,
  predicate: (props: ElementProps) => boolean,
): ReactElement<ElementProps> | null {
  if (Array.isArray(node)) {
    for (const child of node) {
      const found = findElement(child, predicate);
      if (found) return found;
    }
    return null;
  }
  if (!isValidElement<ElementProps>(node)) return null;
  if (predicate(node.props)) return node;
  return findElement(node.props.children, predicate);
}

function count(html: string, needle: RegExp): number {
  return html.match(needle)?.length ?? 0;
}

describe("IdeaRow", () => {
  it("shows no overdue pill for a someday idea with a past due date", () => {
    // Arrange
    const idea = ideaFixture({ status: "someday", dueDate: "2026-11-20" });

    // Act
    const html = renderRow(idea);

    // Assert
    expect(html).not.toContain("is-overdue");
    expect(html).toContain("Someday");
  });

  it("opens a done idea from its title instead of reopening it", () => {
    // Arrange
    const onOpen = vi.fn();
    const onToggle = vi.fn();
    const tree = IdeaRow({
      idea: ideaFixture({ status: "done", completedAt: "2026-11-26T08:00:00Z" }),
      now,
      locale: "en",
      onOpen,
      onToggle,
    });
    const button = findElement(tree, (props) => props.className === "idea-title");

    // Act
    (button?.props.onClick as (() => void) | undefined)?.();

    // Assert
    expect(button).not.toBeNull();
    expect(onOpen).toHaveBeenCalledTimes(1);
    expect(onToggle).not.toHaveBeenCalled();
  });

  it("renders at most two pills for a row with every field set", () => {
    // Arrange
    const idea = ideaFixture({
      title: "Call the dentist",
      status: "doing",
      priority: "high",
      dueDate: "2026-11-25",
      remindBeforeMinutes: 120,
      tags: ["health", "home"],
      projectId: "personal",
    });

    // Act
    const html = renderRow(idea, { projectName: "Personal" });

    // Assert
    expect(count(html, /class="idea-chip[ "]/g)).toBeLessThanOrEqual(2);
    expect(html).toContain("is-overdue");
    expect(html).toContain("2d overdue");
    expect(html).toContain("Personal");
    expect(html).not.toContain(">personal<");
  });

  it("uses overdue wording for a timed due that passed earlier today", () => {
    // Arrange
    const idea = ideaFixture({
      dueAt: new Date(2026, 10, 27, 9, 30).toISOString(),
    });

    // Act (now is 12:00 the same day)
    const html = renderRow(idea);

    // Assert
    expect(html).toContain("idea-due is-overdue");
    expect(html).toContain("overdue · 09:30");
  });

  it("marks a high-priority idea with the row modifier", () => {
    const html = renderRow(ideaFixture({ priority: "high" }));
    expect(html).toContain("idea-row--high");
    expect(renderRow(ideaFixture({ priority: "normal" }))).not.toContain(
      "idea-row--high",
    );
  });

  it("names the open button after the title, not the due date", () => {
    const html = renderRow(
      ideaFixture({ title: "Renew the insurance", dueDate: "2026-11-30" }),
    );
    expect(html).toMatch(
      /<button[^>]*class="idea-title"[^>]*aria-label="Renew the insurance"/,
    );
  });

  it("keeps the strike-through and data id on a closed row", () => {
    const html = renderRow(
      ideaFixture({
        title: "Call the dentist",
        status: "done",
        dueDate: "2026-11-25",
        remindBeforeMinutes: 120,
        completedAt: "2026-11-26T08:00:00Z",
      }),
    );
    expect(html).toContain("<s>Call the dentist</s>");
    expect(html).not.toContain("is-overdue");
    expect(html).not.toContain("Remind");
    expect(html).toContain(
      'data-idea-id="idea-2026-11-27-fixture-01jcs0000000000000000000"',
    );
  });

  it("marks the cursor row for keyboard navigation", () => {
    const html = renderRow(ideaFixture(), { cursor: true });
    expect(html).toMatch(/class="idea-row[^"]*is-cursor/);
  });

  it("shows the Notes action only when a handler is given", () => {
    const withNotes = renderRow(ideaFixture({ title: "Ship notes" }), {
      onOpenNotes: () => undefined,
    });
    expect(withNotes).toContain('data-testid="ideas-row-notes"');
    expect(withNotes).toContain('aria-label="Notes for “Ship notes”"');
    expect(renderRow()).not.toContain("ideas-row-notes");
  });

  it("keeps the Notes action out of the title button and calls its handler", () => {
    const onOpen = vi.fn();
    const onOpenNotes = vi.fn();
    const tree = IdeaRow({
      idea: ideaFixture(),
      now,
      locale: "en",
      onOpen,
      onToggle: () => undefined,
      onOpenNotes,
    });
    const button = findElement(tree, (props) => props.className === "idea-notes-btn");

    (button?.props.onClick as (() => void) | undefined)?.();

    expect(button).not.toBeNull();
    expect(onOpenNotes).toHaveBeenCalledTimes(1);
    expect(onOpen).not.toHaveBeenCalled();
  });
});
