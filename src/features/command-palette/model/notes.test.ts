import { describe, expect, it } from "vitest";
import { notesCommands, type NotesCommandInput } from "./notes";

const t = (key: string): string => key;
const base: NotesCommandInput = {
  t,
  pathname: "/",
  ideaDrawerId: null,
  selectedProjectId: null,
};

function contexts(input: Partial<NotesCommandInput>) {
  return notesCommands({ ...base, ...input }).map((c) => [c.id, c.notes.context]);
}

describe("notesCommands", () => {
  it("offers only Open notes without context on a plain page", () => {
    expect(contexts({})).toEqual([["notes-open", undefined]]);
  });

  it("uses the open idea on the Ideas page and adds the idea command", () => {
    expect(contexts({ pathname: "/ideas", ideaDrawerId: "idea-1" })).toEqual([
      ["notes-open", "idea:idea-1"],
      ["notes-idea", "idea:idea-1"],
    ]);
  });

  it("ignores a stale drawer id outside the Ideas page", () => {
    expect(contexts({ pathname: "/memory", ideaDrawerId: "idea-1" })).toEqual([
      ["notes-open", undefined],
    ]);
  });

  it("falls back to the project of the route", () => {
    expect(contexts({ pathname: "/projects/lv24%20x" })).toEqual([["notes-open", undefined]]);
    expect(contexts({ pathname: "/projects/lv24" })).toEqual([
      ["notes-open", "project:lv24"],
    ]);
  });

  it("falls back to the selected project", () => {
    expect(contexts({ selectedProjectId: "lv24-brain" })).toEqual([
      ["notes-open", "project:lv24-brain"],
    ]);
  });

  it("prefers the idea over the project and skips an invalid idea id", () => {
    expect(
      contexts({ pathname: "/ideas", ideaDrawerId: "idea-1", selectedProjectId: "p" }),
    ).toEqual([
      ["notes-open", "idea:idea-1"],
      ["notes-idea", "idea:idea-1"],
    ]);
    expect(
      contexts({ pathname: "/ideas", ideaDrawerId: "bad id", selectedProjectId: "p" }),
    ).toEqual([["notes-open", "project:p"]]);
  });
});
