import { createMemoryRouter } from "react-router-dom";
import { expect, it, vi } from "vitest";
import { SearchStore } from "@/entities/memory/model/SearchStore";
import { memorySource } from "@/test/api";
import { searchPage } from "@/test/fixtures";
import { editSearch, openSearch } from "./searchLocation";

it.each([
  ["/projects/studio", "second"],
  ["/memory/note/n1?project=studio", ""],
])("Back from %s never replays the edited palette query", async (destination, text) => {
  const router = createMemoryRouter([{ path: "*" }], {
    initialEntries: ["/home", "/search?q=first&keep=yes"],
  });
  const current = () => new URLSearchParams(router.state.location.search);
  const queries: string[] = [];
  const store = new SearchStore(memorySource({
    search: async ({ query }) => {
      queries.push(query);
      return searchPage([], { query });
    },
  }));
  vi.useFakeTimers();
  try {
    openSearch(store, "studio", current().get("q"));
    const updated = editSearch(store, text, current());
    expect(updated?.toString()).toBe("keep=yes");
    await router.navigate({ search: updated?.toString() }, { replace: true });
    await vi.advanceTimersByTimeAsync(219);
    expect(queries).toEqual(["first"]);
    await vi.advanceTimersByTimeAsync(1);
    await router.navigate(destination);
    store.resetResults();
    await router.navigate(-1);
    expect(router.state.location.search).toBe("?keep=yes");
    openSearch(store, "studio", current().get("q"));
    expect(store.query).toBe(text);
    expect(queries).toEqual(text ? ["first", text, text] : ["first"]);
    await router.navigate(-1);
    expect(router.state.location.pathname).toBe("/home");
  } finally {
    store.dispose();
    router.dispose();
    vi.useRealTimers();
  }
});
