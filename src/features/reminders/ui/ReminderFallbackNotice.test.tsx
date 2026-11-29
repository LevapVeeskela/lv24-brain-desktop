import { isValidElement, type ReactElement, type ReactNode } from "react";
import { describe, expect, it, vi } from "vitest";
import type { FallbackReminder } from "../model/types";
import {
  ReminderFallbackNotice,
  type ReminderFallbackNoticeProps,
} from "./ReminderFallbackNotice";

// The component is called as a plain function (no DOM in the node test
// environment), so the i18n hook resolves English without a provider.
vi.mock("@/shared/i18n", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/shared/i18n")>();
  return {
    ...actual,
    useI18n: () => ({
      locale: "en" as const,
      setLocale: () => undefined,
      t: (
        key: Parameters<typeof actual.translate>[1],
        params?: Parameters<typeof actual.translate>[2],
      ) => actual.translate("en", key, params),
    }),
  };
});

type ElementProps = Record<string, unknown> & { children?: ReactNode };

/** Walks children and every element-valued prop (the Notice `action` slot). */
function findByTestId(
  node: unknown,
  testId: string,
): ReactElement<ElementProps> | null {
  if (Array.isArray(node)) {
    for (const child of node) {
      const found = findByTestId(child, testId);
      if (found) return found;
    }
    return null;
  }
  if (!isValidElement<ElementProps>(node)) return null;
  if (node.props["data-testid"] === testId) return node;
  for (const value of Object.values(node.props)) {
    const found = findByTestId(value, testId);
    if (found) return found;
  }
  return null;
}

const timed: FallbackReminder = {
  key: "idea-a|2026-11-27T12:00:00Z|due",
  ideaId: "idea-a",
  title: "Fix the footer",
  trigger: "due",
  allDay: false,
};

function render(fallback: FallbackReminder) {
  const props: ReminderFallbackNoticeProps = {
    fallback,
    busy: false,
    onSnooze: vi.fn(),
    onDone: vi.fn(),
    onOpen: vi.fn(),
    onDismiss: vi.fn(),
  };
  return { props, tree: ReminderFallbackNotice(props) };
}

function click(tree: unknown, testId: string): void {
  const button = findByTestId(tree, testId);
  expect(button, testId).not.toBeNull();
  (button?.props.onClick as () => void)();
}

describe("ReminderFallbackNotice", () => {
  it("snoozes by the engine phrases, never bare 1h", () => {
    const { props, tree } = render(timed);

    click(tree, "reminders-fallback-snooze-1h");
    click(tree, "reminders-fallback-snooze-tomorrow");

    expect(props.onSnooze).toHaveBeenNthCalledWith(1, "in 1h");
    expect(props.onSnooze).toHaveBeenNthCalledWith(2, "tomorrow");
    expect(props.onDone).not.toHaveBeenCalled();
  });

  it("Done asks for confirmation instead of completing", () => {
    const { props, tree } = render(timed);

    click(tree, "reminders-fallback-done");

    expect(props.onDone).toHaveBeenCalledTimes(1);
    expect(props.onSnooze).not.toHaveBeenCalled();
    expect(props.onDismiss).not.toHaveBeenCalled();
  });

  it("opens and dismisses the banner", () => {
    const { props, tree } = render(timed);

    click(tree, "reminders-fallback-open");
    click(tree, "reminders-fallback-dismiss");

    expect(props.onOpen).toHaveBeenCalledTimes(1);
    expect(props.onDismiss).toHaveBeenCalledTimes(1);
  });

  it("disables its actions while another banner's snooze is in flight", () => {
    const props: ReminderFallbackNoticeProps = {
      fallback: timed,
      busy: false,
      locked: true,
      onSnooze: vi.fn(),
      onDone: vi.fn(),
      onOpen: vi.fn(),
      onDismiss: vi.fn(),
    };
    const tree = ReminderFallbackNotice(props);
    for (const id of [
      "reminders-fallback-snooze-1h",
      "reminders-fallback-snooze-tomorrow",
      "reminders-fallback-done",
    ]) {
      expect(findByTestId(tree, id)?.props.disabled, id).toBe(true);
    }
    // Open and Dismiss never write, so they stay available.
    expect(findByTestId(tree, "reminders-fallback-open")?.props.disabled).toBeUndefined();
  });

  it("has no hour step for an all-day idea", () => {
    const { tree } = render({ ...timed, allDay: true });

    expect(findByTestId(tree, "reminders-fallback-snooze-1h")).toBeNull();
    expect(findByTestId(tree, "reminders-fallback-snooze-tomorrow")).not.toBeNull();
  });
});
