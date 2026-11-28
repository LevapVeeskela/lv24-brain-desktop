import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import { ideaCreateBody } from "@/entities/ideas/api/ideasApi";
import type { IdeaCreateInput } from "@/entities/ideas";
import createClient from "openapi-fetch";
import type { paths } from "@/shared/api/generated/schema";
import { createTauriFetch } from "@/shared/api/transport";
import { LOCAL_API_ORIGIN, type ApiResponse, type InvokeFn } from "@/shared/api/types";
import { renderPage } from "@/test/render";
import {
  CAPTURE_CONFIRM_MS,
  CAPTURE_TITLE_MAX,
  CaptureStore,
  createCaptureApi,
  createIdeaPoster,
  postCapturedIdea,
  type CaptureApi,
} from "../index";
import { CapturePage } from "./CapturePage";

interface Harness {
  store: CaptureStore;
  api: CaptureApi & {
    create: ReturnType<typeof vi.fn>;
    hide: ReturnType<typeof vi.fn>;
  };
  timers: Array<{ run: () => void; ms: number }>;
}

function harness(overrides: Partial<CaptureApi> = {}): Harness {
  const api = {
    create: vi.fn(async () => undefined),
    hide: vi.fn(async () => undefined),
    ...overrides,
  } as Harness["api"];
  const timers: Harness["timers"] = [];
  const store = new CaptureStore({
    api,
    schedule: (run, ms) => {
      timers.push({ run, ms });
      return () => undefined;
    },
  });
  return { store, api, timers };
}

const enter = { key: "Enter", composing: false };
const escape = { key: "Escape", composing: false };

describe("CapturePage keyboard", () => {
  it("Enter posts the trimmed title, shows Captured and hides after the confirmation", async () => {
    const { store, api, timers } = harness();
    store.setText("  Call the dentist tomorrow 9:00  ");

    expect(store.handleKey(enter)).toBe(true);
    await store.pending;

    expect(api.create).toHaveBeenCalledTimes(1);
    expect(api.create).toHaveBeenCalledWith("Call the dentist tomorrow 9:00");
    expect(store.phase).toBe("captured");
    expect(store.text).toBe("");
    expect(api.hide).not.toHaveBeenCalled();

    expect(timers).toHaveLength(1);
    expect(timers[0].ms).toBe(CAPTURE_CONFIRM_MS);
    timers[0].run();
    expect(api.hide).toHaveBeenCalledTimes(1);
    expect(store.phase).toBe("idle");
  });

  it("the real api creates with parse_due:true and a desktop source", async () => {
    const create = vi.fn(async (input: IdeaCreateInput) => {
      void input;
      return undefined;
    });
    const invoke = vi.fn(async () => undefined);
    const api = createCaptureApi({ create, invoke });

    await api.create("Pay rent next week");
    await api.hide();

    const input = create.mock.calls[0][0];
    expect(input).toEqual({
      title: "Pay rent next week",
      parseDue: true,
      source: { type: "desktop" },
    });
    const wire = JSON.parse(JSON.stringify(ideaCreateBody(input))) as Record<string, unknown>;
    expect(wire).toEqual({
      title: "Pay rent next week",
      parse_due: true,
      source: { type: "desktop" },
    });
    expect(invoke).toHaveBeenCalledWith("capture_window_hide");
  });

  it("any 2xx counts as saved even when the body does not parse (no duplicate on retry)", async () => {
    const post = vi.fn(async (body: unknown) => {
      void body;
      return { data: { idea: { nonsense: true } }, response: new Response(null, { status: 201 }) };
    });
    await expect(
      postCapturedIdea({ title: "Pay rent", parseDue: true, source: { type: "desktop" } }, post),
    ).resolves.toBeUndefined();
    expect(post.mock.calls[0][0]).toMatchObject({
      title: "Pay rent",
      parse_due: true,
      source: { type: "desktop" },
    });

    const failing = vi.fn(async () => ({
      error: { error: { code: "unavailable", message: "engine down" } },
      response: new Response(null, { status: 503 }),
    }));
    await expect(
      postCapturedIdea({ title: "x", parseDue: true, source: { type: "desktop" } }, failing),
    ).rejects.toThrow("engine down");
  });

  describe("through the real client and transport", () => {
    const input: IdeaCreateInput = {
      title: "Pay rent next week",
      parseDue: true,
      source: { type: "desktop" },
    };

    function realPoster(reply: ApiResponse) {
      const invoke = vi.fn(async () => reply);
      const client = createClient<paths>({
        baseUrl: LOCAL_API_ORIGIN,
        fetch: createTauriFetch(invoke as unknown as InvokeFn),
      });
      return { invoke, post: createIdeaPoster(client) };
    }

    it("(a) 201 with a non-JSON body counts as saved", async () => {
      const { invoke, post } = realPoster({
        status: 201,
        contentType: "application/json",
        body: "not json",
      });
      await expect(postCapturedIdea(input, post)).resolves.toBeUndefined();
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

    it("(b) 201 with an empty body counts as saved", async () => {
      const { post } = realPoster({ status: 201, contentType: "application/json", body: "" });
      await expect(postCapturedIdea(input, post)).resolves.toBeUndefined();
    });

    it.each([400, 422])("(c) %i surfaces the server validation message", async (status) => {
      const { post } = realPoster({
        status,
        contentType: "application/json",
        body: JSON.stringify({
          error: { code: "invalid_argument", message: "title must be at most 200 characters" },
        }),
      });
      const failure = postCapturedIdea(input, post);
      await expect(failure).rejects.toThrow("title must be at most 200 characters");
      await expect(failure).rejects.toMatchObject({ status, code: "invalid_argument" });
    });
  });

  it("Esc hides and discards the draft", async () => {
    const { store, api } = harness();
    store.setText("half a thought");

    expect(store.handleKey(escape)).toBe(true);
    await store.pending;

    expect(api.hide).toHaveBeenCalledTimes(1);
    expect(api.create).not.toHaveBeenCalled();
    expect(store.text).toBe("");
  });

  it("empty or whitespace input does nothing", async () => {
    const { store, api, timers } = harness();
    for (const text of ["", "   ", "\t \n"]) {
      store.setText(text);
      store.handleKey(enter);
      await store.pending;
    }
    expect(api.create).not.toHaveBeenCalled();
    expect(api.hide).not.toHaveBeenCalled();
    expect(timers).toHaveLength(0);
    expect(store.phase).toBe("idle");
  });

  it("Enter while an IME composition is open does not submit", async () => {
    const { store, api } = harness();
    store.setText("明天");
    expect(store.handleKey({ key: "Enter", composing: true })).toBe(false);
    await store.pending;
    expect(api.create).not.toHaveBeenCalled();
  });

  it("refuses a title above the engine limit and never double-posts", async () => {
    const { store, api } = harness();
    store.setText("x".repeat(CAPTURE_TITLE_MAX + 1));
    store.handleKey(enter);
    await store.pending;
    expect(api.create).not.toHaveBeenCalled();

    let release: () => void = () => undefined;
    api.create.mockImplementationOnce(
      () => new Promise<void>((resolve) => {
        release = resolve;
      }),
    );
    store.setText("x".repeat(CAPTURE_TITLE_MAX));
    store.handleKey(enter);
    store.handleKey(enter);
    expect(store.phase).toBe("saving");
    release();
    await store.pending;
    expect(api.create).toHaveBeenCalledTimes(1);
  });

  it("a failed save keeps the text and stays open for a retry", async () => {
    const { store, api } = harness({
      create: vi.fn(async () => {
        throw new Error("engine unavailable");
      }),
    });
    store.setText("Keep me");
    store.handleKey(enter);
    await store.pending;
    expect(store.phase).toBe("error");
    expect(store.text).toBe("Keep me");
    expect(api.hide).not.toHaveBeenCalled();
    store.setText("Keep me!");
    expect(store.phase).toBe("idle");
  });

  it("other keys are left to the input", () => {
    const { store } = harness();
    expect(store.handleKey({ key: "a", composing: false })).toBe(false);
  });
});

describe("CapturePage render", () => {
  it("the error state has a visible --danger border", () => {
    const css = readFileSync(new URL("./capture.css", import.meta.url), "utf8");
    const rule = /\.capture-page\.capture-page--error\s*\{([^}]*)\}/.exec(css);
    expect(rule?.[1]).toMatch(/border-color:\s*var\(--danger\)/);
    expect(rule?.[1]).toMatch(/box-shadow:\s*inset 0 0 0 1px var\(--danger\)/);
  });

  it.each([
    ["en", "Capture an idea"],
    ["ru", "Запишите идею"],
    ["zh", "记下一个想法"],
  ] as const)("renders the %s input with test ids and the title limit", (locale, placeholder) => {
    const { store } = harness();
    const html = renderPage(<CapturePage store={store} />, locale);
    expect(html).toContain('data-testid="capture-page-root"');
    expect(html).toContain('data-testid="capture-input"');
    expect(html).toContain(`maxLength="${CAPTURE_TITLE_MAX}"`);
    expect(html).toContain(placeholder);
    expect(html).toContain('role="status"');
    expect(html).not.toContain("style=");
  });

  it("shows the captured confirmation and the retry hint", async () => {
    const { store } = harness();
    store.setText("Done thing");
    store.handleKey(enter);
    await store.pending;
    expect(renderPage(<CapturePage store={store} />)).toContain("Captured ✓");

    const failing = harness({
      create: vi.fn(async () => {
        throw new Error("boom");
      }),
    });
    failing.store.setText("x");
    failing.store.handleKey(enter);
    await failing.store.pending;
    const html = renderPage(<CapturePage store={failing.store} />, "ru");
    expect(html).toContain("Не сохранено");
    expect(html).toContain('aria-invalid="true"');
  });
});
