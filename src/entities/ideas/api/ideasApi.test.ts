import { afterEach, describe, expect, it, vi } from "vitest";
import { apiClient, LocalApiError, toApiError } from "@/shared/api/client";
import { errorMessage } from "@/shared/lib/errors";
import {
  ideaBriefQuery,
  ideaCreateBody,
  ideaIcalQuery,
  ideaReview,
  ideaListQuery,
  ideaPatchBody,
  parseIdea,
  parseIdeaBrief,
  parseIdeaList,
  parseIdeaReview,
  snoozeIdea,
  updateIdea,
} from "./ideasApi";

const timedRow = {
  id: "idea-2026-11-26-calendar-dark-theme-01jcs6abcdefghjkmnpqrstvwx",
  project_id: "lv24-brain-desktop",
  title: "Тёмная тема календаря",
  body: "Проверить контраст и фокус.",
  status: "open",
  priority: "high",
  due_at: "2026-11-27T18:00:00+03:00",
  due_date: null,
  remind_before_minutes: 120,
  tags: ["ui", "calendar"],
  source: { type: "session", id: "ses_01", harness: "opencode" },
  completed_at: null,
  completion_note: "",
  created_at: "2026-11-25T07:00:00Z",
  updated_at: "2026-11-26T07:00:00Z",
  path: "projects/lv24-brain-desktop/ideas/idea-....md",
  provenance: { origin: "agent", reviewed: false, trust: "agent" },
  validity: { valid_from: null },
  relations: [],
  review: { review_after: null },
  unknown: "dropped",
};

describe("idea API mapping", () => {
  it("maps a timed row to camelCase and keeps the stored offset", () => {
    expect(parseIdea(timedRow)).toEqual({
      id: timedRow.id,
      projectId: "lv24-brain-desktop",
      title: "Тёмная тема календаря",
      status: "open",
      priority: "high",
      dueAt: "2026-11-27T18:00:00+03:00",
      remindBeforeMinutes: 120,
      tags: ["ui", "calendar"],
      body: "Проверить контраст и фокус.",
      source: { type: "session", id: "ses_01", harness: "opencode" },
      createdAt: "2026-11-25T07:00:00Z",
      updatedAt: "2026-11-26T07:00:00Z",
    });
  });

  it("maps an all-day list row without a body or reminder", () => {
    expect(
      parseIdea({
        ...timedRow,
        status: "someday",
        due_at: null,
        due_date: "2026-11-28",
        remind_before_minutes: null,
        source: null,
        body: undefined,
      }),
    ).toMatchObject({
      status: "someday",
      dueDate: "2026-11-28",
      body: "",
      tags: ["ui", "calendar"],
    });
    const row = parseIdea({
      ...timedRow,
      status: "someday",
      due_at: null,
      due_date: "2026-11-28",
      remind_before_minutes: null,
      source: null,
    });
    expect(row.dueAt).toBeUndefined();
    expect(row.remindBeforeMinutes).toBeUndefined();
    expect(row.source).toBeUndefined();
    expect(row.completedAt).toBeUndefined();
  });

  it("maps a done row with its completion metadata", () => {
    const row = parseIdea({
      ...timedRow,
      status: "done",
      due_at: null,
      due_date: "2026-11-26",
      completed_at: "2026-11-26T08:00:00Z",
      completion_note: "Готово в коммите 6d529fc",
    });
    expect(row.status).toBe("done");
    expect(row.completedAt).toBe("2026-11-26T08:00:00Z");
    expect(row.completionNote).toBe("Готово в коммите 6d529fc");
  });

  it("maps problems, total and project_source from the list page", () => {
    expect(
      parseIdeaList({
        ideas: [timedRow],
        problems: [
          {
            path: "projects/x/ideas/broken.md",
            kind: "idea",
            reason: "git conflict markers",
          },
        ],
        total: 4,
        project_source: "explicit",
      }),
    ).toEqual({
      ideas: [parseIdea(timedRow)],
      problems: [
        { path: "projects/x/ideas/broken.md", reason: "git conflict markers" },
      ],
      total: 4,
      projectSource: "explicit",
    });
  });

  it("rejects invalid rows instead of showing a zero idea", () => {
    expect(() =>
      parseIdea({ ...timedRow, due_at: timedRow.due_at, due_date: "2026-11-28" }),
    ).toThrow(/both due_at and due_date/);
    expect(() =>
      parseIdea({ ...timedRow, due_at: null, due_date: "2026-02-30" }),
    ).toThrow(/real calendar date/);
    expect(() => parseIdea({ ...timedRow, status: "archived" })).toThrow(
      /status/,
    );
    expect(() =>
      parseIdea({ ...timedRow, remind_before_minutes: 10081 }),
    ).toThrow(/0\.\.10080/);
    expect(() => parseIdeaList({ ideas: "nope", problems: [] })).toThrow(
      /must be an array/,
    );
  });

  it("maps the brief and its counts", () => {
    expect(
      parseIdeaBrief({
        text: "## Ideas - 4 open · 1 due today",
        ideas: [timedRow],
        open: 4,
        due_today: 1,
        muted: false,
      }),
    ).toEqual({
      text: "## Ideas - 4 open · 1 due today",
      ideas: [parseIdea(timedRow)],
      open: 4,
      dueToday: 1,
      muted: false,
    });
  });

  it("builds list, brief and ical queries", () => {
    expect(
      ideaListQuery({
        projectId: "lv24",
        statuses: ["open", "doing"],
        query: "theme",
        dueAfter: "2026-11-01T00:00:00Z",
        dueBefore: "2026-12-01T00:00:00Z",
        limit: 50,
      }),
    ).toEqual({
      project: "lv24",
      status: "open,doing",
      due_after: "2026-11-01T00:00:00Z",
      due_before: "2026-12-01T00:00:00Z",
      q: "theme",
      limit: 50,
    });
    expect(ideaListQuery({})).toEqual({
      project: undefined,
      status: undefined,
      due_before: undefined,
      due_after: undefined,
      q: undefined,
      limit: undefined,
    });
    expect(ideaBriefQuery({ projectId: "lv24", max: 3 })).toEqual({
      project: "lv24",
      scope: undefined,
      max: 3,
    });
    expect(ideaIcalQuery({ projectId: "lv24", includeDone: true })).toEqual({
      project: "lv24",
      include_done: true,
      tags: undefined,
      q: undefined,
    });
    expect(
      ideaIcalQuery({
        projectId: "lv24",
        query: "  theme  ",
        tags: ["ui", "calendar"],
      }),
    ).toEqual({
      project: "lv24",
      include_done: undefined,
      tags: "ui,calendar",
      q: "theme",
    });
    expect(ideaIcalQuery()).toEqual({
      project: undefined,
      include_done: undefined,
      tags: undefined,
      q: undefined,
    });
  });
});

describe("idea API patch mapping", () => {
  it("maps the camelCase patch fields", () => {
    expect(
      ideaPatchBody({
        title: "Renamed",
        projectId: "lv24",
        status: "doing",
        priority: "low",
        body: "Body",
      }),
    ).toEqual({
      title: "Renamed",
      project: "lv24",
      status: "doing",
      priority: "low",
      body: "Body",
    });
  });

  it("clears due, reminder and tags with the explicit flags", () => {
    expect(ideaPatchBody({ dueAt: null, dueDate: null })).toEqual({
      clear_due: true,
    });
    expect(ideaPatchBody({ remindBeforeMinutes: null })).toEqual({
      clear_reminder: true,
    });
    expect(ideaPatchBody({ tags: [] })).toEqual({ clear_tags: true });
  });

  it("replaces the other due kind instead of setting both", () => {
    expect(
      ideaPatchBody({ dueAt: "2026-11-27T18:00:00+03:00", dueDate: null }),
    ).toEqual({ due_at: "2026-11-27T18:00:00+03:00" });
    expect(ideaPatchBody({ dueDate: "2026-11-27", dueAt: null })).toEqual({
      due_date: "2026-11-27",
    });
    expect(ideaPatchBody({ remindBeforeMinutes: 0 })).toEqual({
      remind_before_minutes: 0,
    });
    expect(ideaPatchBody({ tags: ["ui"] })).toEqual({ tags: ["ui"] });
  });

  it("maps the completion note and ignores the read-only completion instant", () => {
    expect(ideaPatchBody({ completionNote: "done" })).toEqual({
      completion_note: "done",
    });
    expect(ideaPatchBody({ completionNote: null })).toEqual({
      completion_note: "",
    });
    expect(ideaPatchBody({ completedAt: null })).toEqual({});
  });
});

describe("idea API note-only save", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("PATCHes a completion note with no other writable field", async () => {
    const row = {
      ...timedRow,
      status: "done",
      completion_note: "shipped",
    };
    const patch = vi.spyOn(apiClient, "PATCH").mockResolvedValue({
      data: { idea: row },
      error: undefined,
      response: new Response("{}", { status: 200 }),
    } as never);

    const saved = await updateIdea("idea-1", { completionNote: "shipped" });

    expect(saved.idea.completionNote).toBe("shipped");
    expect(patch).toHaveBeenCalledTimes(1);
    expect(patch).toHaveBeenCalledWith("/v1/ideas/{id}", {
      params: { path: { id: "idea-1" } },
      body: {
        clear_due: false,
        clear_reminder: false,
        clear_tags: false,
        completion_note: "shipped",
      },
    });
  });
});

describe("idea API create mapping", () => {
  it("sends one due kind and the typed source", () => {
    expect(
      ideaCreateBody({
        title: "Idea",
        projectId: "lv24",
        dueAt: "2026-11-27T18:00:00+03:00",
        dueDate: "2026-11-28",
        remindBeforeMinutes: 60,
        priority: "high",
        tags: ["ui"],
        body: "Body",
        source: { type: "desktop" },
        completionNote: "shipped",
      }),
    ).toEqual({
      title: "Idea",
      body: "Body",
      project: "lv24",
      priority: "high",
      due_at: "2026-11-27T18:00:00+03:00",
      due_date: undefined,
      remind_before_minutes: 60,
      tags: ["ui"],
      source: { type: "desktop" },
      completion_note: "shipped",
    });
    expect(
      ideaCreateBody({ title: "All day", dueDate: "2026-11-28" }),
    ).toMatchObject({
      due_date: "2026-11-28",
      due_at: undefined,
      completion_note: undefined,
    });
  });
});

describe("idea API errors", () => {
  it("keeps the sanitized code, message and current revision", () => {
    const error = toApiError(new Response("{}", { status: 409 }), {
      error: {
        code: "conflict",
        message: "idea changed on another machine",
        current_revision: "2026-11-27T10:00:00Z",
      },
    });
    expect(error).toBeInstanceOf(LocalApiError);
    expect(error.status).toBe(409);
    expect(error.code).toBe("conflict");
    expect(error.currentRevision).toBe("2026-11-27T10:00:00Z");
    expect(errorMessage(error)).toBe("idea changed on another machine");
  });

  it("falls back to the status when the envelope is missing", () => {
    const error = toApiError(new Response("", { status: 500 }), undefined);
    expect(error.code).toBe("api_error");
    expect(errorMessage(error)).toBe("Local API returned status 500");
    const unsupported = toApiError(new Response("{}", { status: 400 }), {
      error: { code: "unsupported", message: "ideas need local or git mode" },
    });
    expect(errorMessage(unsupported)).toBe("ideas need local or git mode");
  });
});

describe("idea API 0.29 additions", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("lists with problems=false only when asked", () => {
    expect(ideaListQuery({ problems: false })).toMatchObject({
      problems: false,
    });
    expect(ideaListQuery({}).problems).toBeUndefined();
  });

  it("sends parse_due only when requested", () => {
    expect(
      ideaCreateBody({ title: "Pay rent tomorrow", parseDue: true }),
    ).toMatchObject({ parse_due: true });
    expect(ideaCreateBody({ title: "x" }).parse_due).toBeUndefined();
  });

  it("snoozes with a phrase and the revision", async () => {
    const post = vi.spyOn(apiClient, "POST").mockResolvedValue({
      data: { idea: { ...timedRow, due_at: null, due_date: "2026-11-30" } },
      error: undefined,
      response: new Response("{}", { status: 200 }),
    } as never);

    const idea = await snoozeIdea("idea-1", "next week", "2026-11-26T07:00:00Z");

    expect(idea.dueDate).toBe("2026-11-30");
    expect(post).toHaveBeenCalledWith("/v1/ideas/{id}/snooze", {
      params: { path: { id: "idea-1" } },
      body: { until: "next week", expected_updated_at: "2026-11-26T07:00:00Z" },
    });
  });

  it("snoozes without a revision and throws the conflict error", async () => {
    const post = vi.spyOn(apiClient, "POST").mockResolvedValue({
      data: undefined,
      error: {
        error: {
          code: "conflict",
          message: "stale",
          current_revision: "2026-11-27T10:00:00Z",
        },
      },
      response: new Response("{}", { status: 409 }),
    } as never);

    const error = await snoozeIdea("idea-1", "tomorrow").catch(
      (e: unknown) => e,
    );

    expect(post).toHaveBeenCalledWith("/v1/ideas/{id}/snooze", {
      params: { path: { id: "idea-1" } },
      body: { until: "tomorrow" },
    });
    expect(error).toBeInstanceOf(LocalApiError);
    expect((error as LocalApiError).currentRevision).toBe(
      "2026-11-27T10:00:00Z",
    );
  });

  it("maps the weekly review sections", async () => {
    const get = vi.spyOn(apiClient, "GET").mockResolvedValue({
      data: {
        stale_days: 14,
        overdue: [timedRow],
        stale: [],
        undated: [{ ...timedRow, id: "idea-u", due_at: null }],
        old_someday: [],
        problems: [
          { path: "projects/x/ideas/bad.md", kind: "idea", reason: "bad" },
        ],
      },
      error: undefined,
      response: new Response("{}", { status: 200 }),
    } as never);

    const review = await ideaReview({ projectId: "lv24", staleDays: 30 });

    expect(get).toHaveBeenCalledWith("/v1/ideas/review", {
      params: { query: { project: "lv24", stale_days: 30 } },
    });
    expect(review.staleDays).toBe(14);
    expect(review.overdue.map((idea) => idea.id)).toEqual([timedRow.id]);
    expect(review.undated[0].id).toBe("idea-u");
    expect(review.stale).toEqual([]);
    expect(review.oldSomeday).toEqual([]);
    expect(review.problems).toEqual([
      { path: "projects/x/ideas/bad.md", reason: "bad" },
    ]);
  });

  it("treats absent review problems as empty", () => {
    expect(
      parseIdeaReview({
        stale_days: 7,
        overdue: [],
        stale: [],
        undated: [],
        old_someday: [],
      }).problems,
    ).toEqual([]);
  });
});
