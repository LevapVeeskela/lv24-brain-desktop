import { describe, expect, it } from "vitest";
import { enqueueFeedback, type FeedbackMessage } from "./Feedback";

const shown = (messages: FeedbackMessage[]) => messages.map((message) => message.id);

describe("enqueueFeedback", () => {
  it("dedupes the same text, variant and callbacks", () => {
    const first = enqueueFeedback([], { text: "Saved", variant: "success" }, 1);
    const again = enqueueFeedback(first.messages, { text: "Saved", variant: "success" }, 2);
    expect(again.id).toBe(1);
    expect(shown(again.messages)).toEqual([1]);
  });

  it("keeps two callers apart when their action or dismiss differ", () => {
    const undoA = { label: "Undo", run: () => undefined };
    const undoB = { label: "Undo", run: () => undefined };
    const a = enqueueFeedback([], { text: "Moved", variant: "success", action: undoA }, 1);
    const b = enqueueFeedback(a.messages, { text: "Moved", variant: "success", action: undoB }, 2);
    expect(b.id).toBe(2);
    expect(shown(b.messages)).toEqual([1, 2]);

    const dismissA = () => undefined;
    const c = enqueueFeedback(b.messages, { text: "Moved", variant: "success", action: undoA, onDismiss: dismissA }, 3);
    expect(c.id).toBe(3);
    // The same caller again (same identities) reuses its own message.
    const d = enqueueFeedback(c.messages, { text: "Moved", variant: "success", action: undoA, onDismiss: dismissA }, 4);
    expect(d.id).toBe(3);
  });

  it("shows at most four messages, dropping the oldest", () => {
    let messages: FeedbackMessage[] = [];
    for (let id = 1; id <= 5; id += 1) {
      messages = enqueueFeedback(messages, { text: `m${id}`, variant: "error" }, id).messages;
    }
    expect(shown(messages)).toEqual([2, 3, 4, 5]);
  });
});
