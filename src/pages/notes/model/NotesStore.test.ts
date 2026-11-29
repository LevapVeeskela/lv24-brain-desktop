import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  MEMO_BODY_MAX_BYTES,
  MemoConflictError,
  MemoProblemError,
  type Memo,
  type MemosSource,
} from "@/entities/memo";
import { createFakeMemosSource, memoFixture } from "../api/fakeMemos";
import { NOTES_AUTOSAVE_MS, NotesStore } from "./NotesStore";

const now = () => new Date("2026-11-28T10:00:00.000Z");

function spySource(source: MemosSource) {
  return {
    list: vi.fn(source.list),
    get: vi.fn(source.get),
    create: vi.fn(source.create),
    update: vi.fn(source.update),
    trash: vi.fn(source.trash),
    restore: vi.fn(source.restore),
  };
}

async function selected(memos: Memo[] = [memoFixture()]) {
  const fake = createFakeMemosSource({ now, memos });
  const source = spySource(fake);
  const store = new NotesStore({ source });
  await store.load();
  await store.select(memos[0].id);
  return { fake, source, store };
}

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
});

describe("NotesStore autosave", () => {
  it("debounces: three edits within 500 ms send one PATCH with the last text", async () => {
    const { source, store } = await selected();
    store.editBody("a");
    await vi.advanceTimersByTimeAsync(250);
    store.editBody("ab");
    await vi.advanceTimersByTimeAsync(250);
    store.editBody("abc");
    expect(source.update).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(NOTES_AUTOSAVE_MS);
    await store.settled();
    expect(source.update).toHaveBeenCalledTimes(1);
    expect(source.update.mock.calls[0][1]).toMatchObject({
      body: "abc",
      expectedUpdatedAt: "2026-11-28T09:00:00.000Z",
    });
    expect(store.saveState).toBe("saved");
    expect(store.dirty).toBe(false);
  });

  it("serializes saves and uses the latest updatedAt for each PATCH", async () => {
    const { source, store } = await selected();
    store.editBody("one");
    const first = store.saveNow();
    store.editBody("two");
    const second = store.saveNow();
    await Promise.all([first, second]);
    expect(source.update).toHaveBeenCalledTimes(2);
    const firstRevision = source.update.mock.calls[0][1].expectedUpdatedAt;
    const secondRevision = source.update.mock.calls[1][1].expectedUpdatedAt;
    expect(secondRevision).not.toBe(firstRevision);
    expect(secondRevision).toBe((await source.update.mock.results[0].value as Memo).updatedAt);
    expect(store.draft.body).toBe("two");
  });

  it("never sends a PATCH without expected_updated_at: a memo without updatedAt blocks saving", async () => {
    const memo = memoFixture({ updatedAt: undefined });
    const { source, store } = await selected([memo]);
    expect(store.saveState).toBe("error");
    expect(store.errorKind).toBe("missingRevision");
    expect(store.editable).toBe(false);
    store.editBody("changed");
    await store.saveNow();
    expect(source.update).not.toHaveBeenCalled();
  });

  it("refuses a body beyond 64 KiB on the client", async () => {
    const { source, store } = await selected();
    store.editBody("x".repeat(MEMO_BODY_MAX_BYTES + 1));
    expect(store.limitHit).toBe(true);
    expect(store.draft.body).not.toHaveLength(MEMO_BODY_MAX_BYTES + 1);
    await store.saveNow();
    expect(source.update).not.toHaveBeenCalled();
    store.editBody("x".repeat(MEMO_BODY_MAX_BYTES - 10));
    expect(store.limitHit).toBe(false);
    expect(store.nearLimit).toBe(true);
  });

  it("caps the title at 200 characters", async () => {
    const { store } = await selected();
    store.editTitle("t".repeat(250));
    expect(store.draft.title).toHaveLength(200);
  });
});

describe("NotesStore conflict", () => {
  it("keeps the local text and enters the conflict state", async () => {
    const { fake, store } = await selected();
    fake.touch(store.selectedId!, "theirs");
    store.editBody("mine");
    await store.saveNow();
    expect(store.saveState).toBe("conflict");
    expect(store.draft.body).toBe("mine");
    expect(store.conflict?.theirs?.body).toBe("theirs");
  });

  it("Keep mine re-PATCHes with currentRevision", async () => {
    const { fake, source, store } = await selected();
    const theirs = fake.touch(store.selectedId!, "theirs");
    store.editBody("mine");
    await store.saveNow();
    await store.keepMine();
    expect(source.update).toHaveBeenCalledTimes(2);
    expect(source.update.mock.calls[1][1]).toMatchObject({
      body: "mine",
      expectedUpdatedAt: theirs.updatedAt,
    });
    expect(store.saveState).toBe("saved");
    expect(store.conflict).toBeNull();
    expect((await fake.get(store.selectedId!)).body).toBe("mine");
  });

  it("Take theirs replaces the draft with the stored memo", async () => {
    const { fake, source, store } = await selected();
    fake.touch(store.selectedId!, "theirs");
    store.editBody("mine");
    await store.saveNow();
    store.takeTheirs();
    expect(store.draft.body).toBe("theirs");
    expect(store.conflict).toBeNull();
    expect(store.dirty).toBe(false);
    store.editBody("theirs plus");
    await store.saveNow();
    expect(source.update).toHaveBeenCalledTimes(2);
    expect(store.saveState).toBe("saved");
  });

  it("refetches the stored memo when the conflict carries no current memo", async () => {
    const { fake, source, store } = await selected();
    const theirs = fake.touch(store.selectedId!, "theirs");
    source.update.mockRejectedValueOnce(new MemoConflictError("stale", theirs.updatedAt));
    store.editBody("mine");
    await store.saveNow();
    expect(source.get).toHaveBeenCalledWith(store.selectedId);
    expect(store.conflict?.theirs?.body).toBe("theirs");
    expect(store.draft.body).toBe("mine");
  });

  it("does not autosave while the conflict is open", async () => {
    const { fake, source, store } = await selected();
    fake.touch(store.selectedId!, "theirs");
    store.editBody("mine");
    await store.saveNow();
    store.editBody("mine 2");
    await vi.advanceTimersByTimeAsync(NOTES_AUTOSAVE_MS * 2);
    expect(source.update).toHaveBeenCalledTimes(1);
  });
});

describe("NotesStore problem files", () => {
  it("shows a problem file as not editable and never retries", async () => {
    const { source, store } = await selected();
    source.update.mockRejectedValue(
      new MemoProblemError("unreadable", { path: "projects/personal/memos/x.md", reason: "conflict markers" }),
    );
    store.editBody("mine");
    await store.saveNow();
    expect(store.problem?.reason).toBe("conflict markers");
    expect(store.editable).toBe(false);
    expect(store.saveState).toBe("error");
    store.editBody("again");
    await vi.advanceTimersByTimeAsync(NOTES_AUTOSAVE_MS * 2);
    await store.saveNow();
    expect(source.update).toHaveBeenCalledTimes(1);
  });

  it("a problem on open makes the editor read-only", async () => {
    const fake = createFakeMemosSource({ now, memos: [memoFixture()] });
    const source = spySource(fake);
    source.get.mockRejectedValueOnce(new MemoProblemError("unreadable", { path: "p", reason: "bad frontmatter" }));
    const store = new NotesStore({ source });
    await store.select(memoFixture().id);
    expect(store.problem?.reason).toBe("bad frontmatter");
    expect(store.editable).toBe(false);
  });
});

describe("NotesStore create", () => {
  it("creates a note in the current idea context", async () => {
    const fake = createFakeMemosSource({ now });
    const source = spySource(fake);
    const store = new NotesStore({ source });
    await store.applyContext("idea:idea-2026-11-28-a");
    store.editBody("first words");
    await store.saveNow();
    expect(source.create).toHaveBeenCalledWith(expect.objectContaining({ body: "first words", ideaId: "idea-2026-11-28-a" }));
    expect(store.selectedId).toMatch(/^memo-fake-/);
    store.editBody("first words and more");
    await store.saveNow();
    expect(source.create).toHaveBeenCalledTimes(1);
    expect(source.update).toHaveBeenCalledTimes(1);
  });

  it("asks before creating the personal project, then retries with createPersonal", async () => {
    const fake = createFakeMemosSource({ now, projects: [] });
    const source = spySource(fake);
    const store = new NotesStore({ source });
    store.editBody("global thought");
    await store.saveNow();
    expect(store.personalConfirm).toBe(true);
    expect(store.draft.body).toBe("global thought");
    expect(source.create).toHaveBeenCalledTimes(1);
    expect(source.create.mock.calls[0][0].createPersonal).toBeUndefined();

    await store.confirmCreatePersonal();
    expect(source.create).toHaveBeenCalledTimes(2);
    expect(source.create.mock.calls[1][0]).toMatchObject({ createPersonal: true, body: "global thought" });
    expect(store.personalConfirm).toBe(false);
    expect(store.saveState).toBe("saved");
    expect(store.selectedId).not.toBeNull();
  });

  it("cancelling the personal confirm keeps the draft unsaved", async () => {
    const fake = createFakeMemosSource({ now, projects: [] });
    const source = spySource(fake);
    const store = new NotesStore({ source });
    store.editBody("global thought");
    await store.saveNow();
    store.cancelCreatePersonal();
    expect(store.personalConfirm).toBe(false);
    expect(store.dirty).toBe(true);
    expect(store.draft.body).toBe("global thought");
    await vi.advanceTimersByTimeAsync(NOTES_AUTOSAVE_MS * 2);
    expect(source.create).toHaveBeenCalledTimes(1);
  });
});

describe("NotesStore trash and undo", () => {
  it("trashes the selected note and undo restores it", async () => {
    const { fake, source, store } = await selected();
    const id = store.selectedId!;
    await store.trashSelected();
    expect(source.trash).toHaveBeenCalledWith(id);
    expect(store.items.some((memo) => memo.id === id)).toBe(false);
    expect(store.lastTrashed?.id).toBe(id);
    expect(fake.snapshot().trashed).toHaveLength(1);

    await store.undoTrash();
    expect(source.restore).toHaveBeenCalledWith(id);
    expect(store.lastTrashed).toBeNull();
    expect(store.selectedId).toBe(id);
    expect(store.items.some((memo) => memo.id === id)).toBe(true);
  });

  it("flushes pending text before trashing", async () => {
    const { fake, source, store } = await selected();
    store.editBody("last words");
    await store.trashSelected();
    expect(source.update).toHaveBeenCalledTimes(1);
    expect(fake.snapshot().trashed[0].body).toBe("last words");
  });

  it("pins through update with the current revision", async () => {
    const { source, store } = await selected();
    await store.togglePin();
    expect(source.update.mock.calls[0][1]).toMatchObject({ pinned: true, expectedUpdatedAt: "2026-11-28T09:00:00.000Z" });
    expect(store.selected?.pinned).toBe(true);
  });
});

describe("NotesStore context and filters", () => {
  it("maps each context string and stays idempotent on replay", async () => {
    const fake = createFakeMemosSource({ now, memos: [memoFixture()] });
    const source = spySource(fake);
    const ideas = { get: vi.fn(async () => ({ title: "Ship notes", projectId: "lv24-brain" })) };
    const store = new NotesStore({ source, ideas });

    await store.applyContext("idea:idea-1");
    expect(store.context).toEqual({ kind: "idea", id: "idea-1" });
    expect(store.filter).toBe("context");
    expect(store.contextTitle).toBe("Ship notes");
    expect(store.projectId).toBe("lv24-brain");
    expect(source.list).toHaveBeenLastCalledWith(expect.objectContaining({ ideaId: "idea-1", status: "active" }));
    const calls = source.list.mock.calls.length;
    await store.applyContext("idea:idea-1");
    expect(source.list.mock.calls.length).toBe(calls);

    await store.applyContext("project:lv24-brain");
    expect(store.context).toEqual({ kind: "project", id: "lv24-brain" });
    expect(store.filter).toBe("project");
    expect(source.list).toHaveBeenLastCalledWith(expect.objectContaining({ projectId: "lv24-brain" }));

    await store.applyContext("record:decision-2026-11-28-x");
    expect(store.context).toEqual({ kind: "record", id: "decision-2026-11-28-x" });
    expect(source.list).toHaveBeenLastCalledWith(expect.objectContaining({ recordId: "decision-2026-11-28-x" }));

    await store.applyContext(`memo:${memoFixture().id}`);
    expect(store.context).toEqual({ kind: "global" });
    expect(store.filter).toBe("all");
    expect(store.selectedId).toBe(memoFixture().id);
    expect(source.create).not.toHaveBeenCalled();
  });

  it("a fresh open of the same context returns to it after a filter change", async () => {
    const fake = createFakeMemosSource({ now, memos: [memoFixture()] });
    const source = spySource(fake);
    const store = new NotesStore({ source });

    await store.applyContext("idea:idea-1");
    await store.setFilter("all");
    expect(store.filter).toBe("all");

    await store.applyContext("idea:idea-1");
    expect(store.filter).toBe("all"); // a replay changes nothing

    await store.applyContext("idea:idea-1", { fresh: true });
    expect(store.filter).toBe("context");
    expect(store.context).toEqual({ kind: "idea", id: "idea-1" });
    expect(source.list).toHaveBeenLastCalledWith(expect.objectContaining({ ideaId: "idea-1" }));
  });

  it("maps the filters to list queries", async () => {
    const fake = createFakeMemosSource({ now });
    const source = spySource(fake);
    const store = new NotesStore({ source });
    await store.setFilter("pinned");
    expect(source.list).toHaveBeenLastCalledWith(expect.objectContaining({ pinned: true, status: "active" }));
    await store.setFilter("trash");
    expect(source.list).toHaveBeenLastCalledWith(expect.objectContaining({ status: "trashed" }));
    store.setQuery("pricing");
    await vi.advanceTimersByTimeAsync(1000);
    expect(source.list).toHaveBeenLastCalledWith(expect.objectContaining({ query: "pricing", status: "trashed" }));
  });
});

describe("NotesStore fix round 1", () => {
  it("creates a pending draft in the context it was typed in, not the next one", async () => {
    const source = spySource(createFakeMemosSource({ now }));
    const store = new NotesStore({ source });
    await store.applyContext("idea:idea-A");
    store.editBody("about A");
    await store.applyContext("idea:idea-B");
    expect(source.create).toHaveBeenCalledTimes(1);
    expect(source.create.mock.calls[0][0]).toMatchObject({ ideaId: "idea-A", body: "about A" });
    expect(store.context).toEqual({ kind: "idea", id: "idea-B" });
    expect(store.draft.body).toBe("");
  });

  it("defers a context switch while the draft cannot be saved, then applies it", async () => {
    const source = spySource(createFakeMemosSource({ now, projects: [] }));
    const store = new NotesStore({ source });
    store.editBody("global thought");
    await store.saveNow();
    expect(store.personalConfirm).toBe(true);

    await store.applyContext("idea:idea-B");
    expect(store.context).toEqual({ kind: "global" });
    expect(store.draft.body).toBe("global thought");

    await store.confirmCreatePersonal();
    expect(source.create.mock.calls[1][0]).toMatchObject({ body: "global thought", createPersonal: true });
    expect(source.create.mock.calls[1][0].ideaId).toBeUndefined();
    expect(store.context).toEqual({ kind: "idea", id: "idea-B" });
  });

  it("undo after trash keeps text typed into the blank draft", async () => {
    const { source, store } = await selected();
    const id = store.selectedId!;
    await store.trashSelected();
    store.editBody("new words");
    await store.undoTrash();
    expect(source.create).toHaveBeenCalledWith(expect.objectContaining({ body: "new words" }));
    expect(store.selectedId).toBe(id);
    expect(store.dirty).toBe(false);
  });

  it("Keep mine after a pin conflict re-sends the pin and clears the state", async () => {
    const { fake, source, store } = await selected();
    const theirs = fake.touch(store.selectedId!, "theirs");
    await store.togglePin();
    expect(store.saveState).toBe("conflict");
    await store.keepMine();
    expect(source.update).toHaveBeenCalledTimes(2);
    expect(source.update.mock.calls[1][1]).toMatchObject({ pinned: true, expectedUpdatedAt: theirs.updatedAt });
    expect(store.dirty).toBe(false);
    expect(store.conflict).toBeNull();
    expect(store.saveState).toBe("saved");
    expect(store.selected?.pinned).toBe(true);
    expect(store.draft.body).toBe("theirs");
  });

  it("asks again for the personal project on the next create after a confirmed one", async () => {
    const source = spySource(createFakeMemosSource({ now, projects: [] }));
    const store = new NotesStore({ source });
    store.editBody("first");
    await store.saveNow();
    await store.confirmCreatePersonal();
    await store.newNote();
    store.editBody("second");
    await store.saveNow();
    expect(source.create.mock.calls[2][0].createPersonal).toBeUndefined();
  });

  it("explains why trash is refused while the text cannot be saved", async () => {
    const { fake, source, store } = await selected();
    fake.touch(store.selectedId!, "theirs");
    store.editBody("mine");
    await store.saveNow();
    await store.trashSelected();
    expect(source.trash).not.toHaveBeenCalled();
    expect(store.trashBlocked).toBe(true);
    store.takeTheirs();
    expect(store.trashBlocked).toBe(false);
  });
});

describe("NotesStore fix round 2", () => {
  it("save fails, retry succeeds: the deferred context is applied", async () => {
    const source = spySource(createFakeMemosSource({ now }));
    const store = new NotesStore({ source });
    await store.applyContext("idea:idea-A");
    store.editBody("about A");
    source.create.mockRejectedValueOnce(new Error("offline"));
    await store.applyContext("idea:idea-B");
    expect(store.context).toEqual({ kind: "idea", id: "idea-A" });
    expect(store.pendingContext).toEqual({ kind: "idea", id: "idea-B" });
    expect(store.trashBlocked).toBe(false);

    await store.saveNow();
    await vi.waitFor(() => expect(store.context).toEqual({ kind: "idea", id: "idea-B" }));
    expect(source.create.mock.calls[1][0]).toMatchObject({ ideaId: "idea-A", body: "about A" });
    expect(store.pendingContext).toBeNull();
  });

  it("dialog cancelled, text cleared: the deferred context is applied", async () => {
    const source = spySource(createFakeMemosSource({ now, projects: [] }));
    const store = new NotesStore({ source });
    store.editBody("global thought");
    await store.saveNow();
    await store.applyContext("idea:idea-B");
    store.cancelCreatePersonal();
    expect(store.pendingContext).toEqual({ kind: "idea", id: "idea-B" });
    store.editBody("");
    await store.saveNow();
    await vi.waitFor(() => expect(store.context).toEqual({ kind: "idea", id: "idea-B" }));
    expect(source.create).toHaveBeenCalledTimes(1);
  });

  it("a successful save clears trashBlocked; confirming the personal project too", async () => {
    const { source, store } = await selected();
    store.editBody("mine");
    source.update.mockRejectedValueOnce(new Error("offline"));
    await store.trashSelected();
    expect(store.trashBlocked).toBe(true);
    await store.saveNow();
    expect(store.trashBlocked).toBe(false);

    const personal = new NotesStore({ source: spySource(createFakeMemosSource({ now, projects: [] })) });
    personal.editBody("x");
    await personal.saveNow();
    personal.trashBlocked = true;
    await personal.confirmCreatePersonal();
    expect(personal.trashBlocked).toBe(false);
  });

  it("a pin never reports saved while text is still pending", async () => {
    const { source, store } = await selected();
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const update = source.update.getMockImplementation()!;
    source.update.mockImplementationOnce(async (id, patch) => {
      await gate;
      return update(id, patch);
    });
    const pin = store.togglePin();
    store.editBody("typed during the pin");
    release();
    await pin;
    expect(store.dirty).toBe(true);
    expect(store.saveState).not.toBe("saved");
    expect(store.draft.body).toBe("typed during the pin");
  });
});

describe("NotesStore final review", () => {
  const memoA = memoFixture({ id: "memo-2026-11-28-a-01jcs0000000000000000000", body: "A" });
  const memoB = memoFixture({ id: "memo-2026-11-28-b-01jcs0000000000000000000", body: "B" });
  const memoC = memoFixture({ id: "memo-2026-11-28-c-01jcs0000000000000000000", body: "C" });

  function gatedGet(source: ReturnType<typeof spySource>) {
    const get = source.get.getMockImplementation()!;
    const gates: Array<() => void> = [];
    source.get.mockImplementation(async (id) => {
      await new Promise<void>((resolve) => gates.push(resolve));
      return get(id);
    });
    return gates;
  }

  it("text typed while the next note loads is saved, never dropped", async () => {
    const { source, store } = await selected([memoA, memoB]);
    const gates = gatedGet(source);
    const switching = store.select(memoB.id);
    await vi.waitFor(() => expect(gates).toHaveLength(1));
    store.editBody("typed during the get");
    gates[0]();
    await switching;
    await store.settled();
    expect(source.update).toHaveBeenCalledWith(
      memoA.id,
      expect.objectContaining({ body: "typed during the get" }),
    );
    expect(store.dirty).toBe(false);
  });

  it("two quick picks resolving out of order show the latest pick", async () => {
    const { source, store } = await selected([memoA, memoB, memoC]);
    const gates = gatedGet(source);
    const first = store.select(memoB.id);
    await vi.waitFor(() => expect(gates).toHaveLength(1));
    const second = store.select(memoC.id);
    await vi.waitFor(() => expect(gates).toHaveLength(2));
    gates[1]();
    await second;
    gates[0]();
    await first;
    expect(store.selectedId).toBe(memoC.id);
    expect(store.draft.body).toBe("C");
  });

  it("select(B) then select(A) while B loads ends on A", async () => {
    const { source, store } = await selected([memoA, memoB, memoC]);
    expect(store.selectedId).toBe(memoA.id);
    const gates = gatedGet(source);
    const toB = store.select(memoB.id);
    await vi.waitFor(() => expect(gates).toHaveLength(1));
    // Back to the note that is still shown: no load, but B must not land.
    await store.select(memoA.id);
    gates[0]();
    await toB;
    expect(store.selectedId).toBe(memoA.id);
    expect(store.draft.body).toBe("A");
  });

  it("dispose starts saving pending text instead of dropping it", async () => {
    const { source, store } = await selected();
    store.editBody("typed before quit");
    store.dispose();
    await store.settled();
    expect(source.update).toHaveBeenCalledWith(
      memoFixture().id,
      expect.objectContaining({ body: "typed before quit" }),
    );
  });
});
