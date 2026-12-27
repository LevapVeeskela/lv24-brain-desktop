import type { SearchStore } from "@/entities/memory/model/SearchStore";

/** Palette links supply an initial query. Local edits live only in SearchStore. */
export function editSearch(search: SearchStore, text: string, params: URLSearchParams): URLSearchParams | null {
  search.setQuery(text);
  if (!params.has("q")) return null;
  const next = new URLSearchParams(params);
  next.delete("q");
  return next;
}

export function openSearch(search: SearchStore, projectId: string, initialQuery: string | null): void {
  search.setProject(projectId, { search: false });
  if (initialQuery !== null) search.setQuery(initialQuery);
  search.submit();
}
