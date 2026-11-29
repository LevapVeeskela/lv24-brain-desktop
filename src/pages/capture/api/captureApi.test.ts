import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ApiResponse } from "@/shared/api/types";

// The production singleton is exercised through its real client and
// transport; only the Tauri IPC underneath is replaced.
const invoke = vi.hoisted(() => vi.fn());
vi.mock("@/shared/api/tauri", () => ({ tauriInvoke: invoke }));

import { captureApi } from "./captureApi";

function reply(response: ApiResponse): void {
  invoke.mockImplementation(async (command: string) =>
    command === "api_request" ? response : undefined,
  );
}

describe("captureApi (production singleton)", () => {
  beforeEach(() => {
    invoke.mockReset();
  });

  it("posts the title with parse_due and a desktop source through api_request", async () => {
    reply({ status: 201, contentType: "application/json", body: "{}" });
    await captureApi.create("Pay rent next week");
    expect(invoke).toHaveBeenCalledWith("api_request", {
      method: "POST",
      path: "/v1/ideas",
      body: JSON.stringify({
        title: "Pay rent next week",
        source: { type: "desktop" },
        parse_due: true,
      }),
    });
  });

  it.each([
    ["a non-JSON body", "not json"],
    ["an empty body", ""],
  ])("counts a 201 with %s as saved (the body is read as text)", async (_label, body) => {
    reply({ status: 201, contentType: "application/json", body });
    await expect(captureApi.create("Pay rent")).resolves.toBeUndefined();
  });

  it.each([400, 422, 503])("surfaces the server message on %i", async (status) => {
    reply({
      status,
      contentType: "application/json",
      body: JSON.stringify({
        error: { code: "invalid_argument", message: "title must be at most 200 characters" },
      }),
    });
    const failure = captureApi.create("x");
    await expect(failure).rejects.toThrow("title must be at most 200 characters");
    await expect(failure).rejects.toMatchObject({ status, code: "invalid_argument" });
  });

  it("hides through capture_window_hide", async () => {
    invoke.mockResolvedValue(undefined);
    await captureApi.hide();
    expect(invoke).toHaveBeenCalledWith("capture_window_hide");
  });
});
