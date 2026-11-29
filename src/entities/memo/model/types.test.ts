import { describe, expect, it } from "vitest";
import { requireRevision } from "./types";

describe("requireRevision", () => {
  it("returns the CAS token, or null when the memo has none", () => {
    expect(requireRevision({ updatedAt: "2026-11-28T10:00:00Z" })).toBe("2026-11-28T10:00:00Z");
    expect(requireRevision({ updatedAt: undefined })).toBeNull();
    expect(requireRevision({ updatedAt: "" })).toBeNull();
    expect(requireRevision({ updatedAt: "  " })).toBeNull();
  });
});
