import { describe, expect, it, vi } from "vitest";
import { ReviewStore } from "@/entities/memory/model/ReviewStore";
import { memorySource } from "@/test/api";
import { proposal, proposalOutcome } from "@/test/fixtures";
import {
  acceptProposal,
  ideaFocusPath,
  isIdeaProposal,
  parseIdeaProposalBody,
  rejectProposal,
} from "./ideaProposal";

const BODY = [
  "Title:",
  "Review the nightly digest",
  "",
  "Due:",
  "2026-12-01",
  "",
  "Priority:",
  "high",
  "",
  "Body:",
  "- check findings",
  "Due: not a heading inside the body",
].join("\n");

describe("parseIdeaProposalBody", () => {
  it("reads the Title, Due, Priority and Body sections", () => {
    expect(parseIdeaProposalBody(BODY)).toEqual({
      title: "Review the nightly digest",
      dueDate: "2026-12-01",
      priority: "high",
      body: "- check findings\nDue: not a heading inside the body",
    });
  });

  it("maps a timed due to dueAt and leaves optional sections empty", () => {
    const parsed = parseIdeaProposalBody(
      "Title:\nCall back\n\nDue:\n2026-12-01T09:00:00Z",
    );
    expect(parsed).toEqual({
      title: "Call back",
      dueAt: "2026-12-01T09:00:00Z",
    });
  });

  it("returns null when the text is not an idea proposal body", () => {
    expect(parseIdeaProposalBody("just a free text")).toBeNull();
    expect(parseIdeaProposalBody("Title:\nX\n\nPriority:\nurgent")).toEqual({
      title: "X",
    });
  });
});

describe("idea proposal actions", () => {
  it("detects an idea proposal and builds the focus path", () => {
    expect(isIdeaProposal(proposal({ kind: "idea" }))).toBe(true);
    expect(isIdeaProposal(proposal())).toBe(false);
    expect(ideaFocusPath("idea 1")).toBe("/ideas?focus=idea%201");
  });

  it("accept promotes through the existing route without a kind conversion", async () => {
    const promote = vi.fn(async () =>
      proposalOutcome({ recordKind: "idea", recordId: "idea-1" }),
    );
    const review = new ReviewStore(memorySource({ promote }));
    const outcome = await acceptProposal(
      review,
      "lv24",
      proposal({ id: "prop-i", kind: "idea", title: "Review" }),
      "Review",
    );
    expect(outcome?.recordId).toBe("idea-1");
    expect(promote).toHaveBeenCalledWith("lv24", "prop-i", {});
  });

  it("forces a stale-marked idea proposal, the engine's only idea blocker", async () => {
    const promote = vi.fn(async () =>
      proposalOutcome({ recordKind: "idea", recordId: "idea-2" }),
    );
    const review = new ReviewStore(memorySource({ promote }));
    await acceptProposal(
      review,
      "lv24",
      proposal({ id: "prop-s", kind: "idea", title: "Old", status: "stale" }),
      "Old",
    );
    expect(promote).toHaveBeenCalledWith("lv24", "prop-s", { force: true });
  });

  it("keeps the decision kind and source flags for other proposals", async () => {
    const promote = vi.fn(async () => proposalOutcome());
    const review = new ReviewStore(memorySource({ promote }));
    await acceptProposal(
      review,
      "lv24",
      proposal({ sourceStale: true, localOnly: true }),
      "Renamed",
    );
    expect(promote).toHaveBeenCalledWith("lv24", "prop-1", {
      as: "decision",
      status: "proposed",
      title: "Renamed",
      force: true,
      yes: true,
    });
  });

  it("reject calls the dismiss route", async () => {
    const dismiss = vi.fn(async () =>
      proposalOutcome({ proposalStatus: "dismissed", dismissed: true }),
    );
    const review = new ReviewStore(memorySource({ dismiss }));
    await rejectProposal(review, "lv24", proposal({ id: "prop-i", kind: "idea" }));
    expect(dismiss).toHaveBeenCalledWith("lv24", "prop-i", {});
  });
});
