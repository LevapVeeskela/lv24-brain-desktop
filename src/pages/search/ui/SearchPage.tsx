import { useEffect, useRef } from "react";
import { observer } from "mobx-react-lite";
import { useLocation, useSearchParams } from "react-router-dom";
import type { EngineStore } from "@/entities/engine/model/EngineStore";
import type { SearchStore } from "@/entities/memory/model/SearchStore";
import {
  SEARCH_KINDS,
  SEARCH_MIN_LENGTH,
  type SearchKind,
} from "@/entities/memory/model/types";
import type { ProjectsStore } from "@/entities/project/model/ProjectsStore";
import { useI18n, type MessageKey } from "@/shared/i18n";
import { Button } from "@/shared/ui/Button";
import { Card } from "@/shared/ui/Card";
import { EmptyState } from "@/shared/ui/EmptyState";
import { Loading } from "@/shared/ui/Loading";
import { Notice } from "@/shared/ui/Notice";
import { Select } from "@/shared/ui/Select";
import { editSearch, openSearch } from "../model/searchLocation";
import { SearchResult } from "./SearchResult";

const searchKindKeys: Record<SearchKind, MessageKey> = {
  note: "record.kind.note",
  decision: "record.kind.decision",
  attempt: "record.kind.attempt",
  handoff: "record.kind.handoff",
  state: "record.kind.state",
};

export const SearchPage = observer(function SearchPage({
  search,
  projects,
  engine,
}: {
  search: SearchStore;
  projects: ProjectsStore;
  engine: EngineStore;
}) {
  const { t } = useI18n();
  const [params, setParams] = useSearchParams();
  const { key } = useLocation();
  const opened = useRef(false);
  const inputRef = useRef<HTMLInputElement>(null);
  const projectId = projects.selectedId;
  const subtitle = t(search.allProjects ? "search.allSubtitle" : "search.subtitle");
  const queryParam = params.get("q");

  useEffect(() => {
    void projects.load();
  }, [projects]);

  useEffect(() => {
    opened.current = false;
    return search.resetResults;
  }, [engine.isRunning, projectId, search]);

  useEffect(() => {
    if (!projectId || !engine.isRunning) return;
    // Removing q on edit must not interrupt the debounce. A fresh palette
    // navigation gets a new key even when it repeats the same query.
    if (opened.current && queryParam === null) return;
    opened.current = true;
    openSearch(search, projectId, queryParam);
  }, [engine.isRunning, projectId, queryParam, key, search]);

  const edit = (value: string): void => {
    const updated = editSearch(search, value, params);
    if (updated) setParams(updated, { replace: true });
  };

  const toggleKind = (kind: SearchKind): void => {
    const next = search.filters.kinds.includes(kind)
      ? search.filters.kinds.filter((item) => item !== kind)
      : [...search.filters.kinds, kind];
    search.setFilters({ kinds: next });
  };

  return (
    <div className="page search-page" data-testid="search-page">
      <div className="page-header">
        <div>
          <h2>{t("search.title")}</h2>
          <p className="muted">{subtitle}</p>
        </div>
      </div>

      {!engine.isRunning ? (
        <Notice variant="info">
          <span>{t("errors.engineUnavailable")}</span>
        </Notice>
      ) : null}

      <Card>
        <form
          className="search-form"
          role="search"
          onSubmit={(event) => {
            event.preventDefault();
            search.submit();
          }}
        >
          <div className="inline-field search-controls">
            <input
              className="input"
              type="search"
              ref={inputRef}
              data-testid="search-input"
              onKeyDown={(event) => {
                if (event.key === "Escape" && search.query && !event.nativeEvent.isComposing) {
                  event.preventDefault();
                  edit("");
                }
              }}
              maxLength={256}
              disabled={!engine.isRunning}
              aria-label={t("search.placeholder")}
              placeholder={t("search.placeholder")}
              value={search.query}
              onChange={(event) => edit(event.target.value)}
            />
            {search.query && (
              <Button
                variant="ghost"
                data-testid="search-clear"
                onClick={() => {
                  edit("");
                  inputRef.current?.focus();
                }}
              >
                {t("search.clear")}
              </Button>
            )}
            <Button variant="primary" data-testid="search-submit" type="submit" disabled={!projectId || !engine.isRunning || search.tooShort}>
              {t("search.submit")}
            </Button>
          </div>

          <fieldset data-testid="search-filters" className="search-filters" disabled={!engine.isRunning || !projectId}>
            <legend>{t("search.filters")}</legend>
            <div className="checkbox-grid">
              {SEARCH_KINDS.map((kind) => (
                <label className="checkbox" key={kind}>
                  <input
                    type="checkbox"
                    checked={search.filters.kinds.includes(kind)}
                    onChange={() => toggleKind(kind)}
                  />
                  {t(searchKindKeys[kind])}
                </label>
              ))}
            </div>
            <div className="filter-grid">
              <label className="field">
                <span>{t("search.mode")}</span>
                <Select
                  value={search.filters.mode}
                  onChange={(event) =>
                    search.setFilters({
                      mode: event.target.value as "all" | "any" | "",
                    })
                  }
                >
                  <option value="">{t("search.modeDefault")}</option>
                  <option value="all">{t("search.modeAll")}</option>
                  <option value="any">{t("search.modeAny")}</option>
                </Select>
              </label>
              <label className="field">
                <span>{t("search.minScore")}</span>
                <input
                  className="input"
                  type="number"
                  min="0"
                  max="1"
                  step="0.05"
                  value={search.filters.minScore ?? ""}
                  onChange={(event) => {
                    const value = event.target.value;
                    const parsed = Number.parseFloat(value);
                    search.setFilters({
                      minScore:
                        value === "" || Number.isNaN(parsed)
                          ? null
                          : Math.min(1, Math.max(0, parsed)),
                    });
                  }}
                />
              </label>
              <label className="checkbox">
                <input
                  type="checkbox"
                  checked={search.filters.explain}
                  onChange={(event) =>
                    search.setFilters({ explain: event.target.checked })
                  }
                />
                {t("search.explain")}
              </label>
              <label className="checkbox">
                <input
                  type="checkbox"
                  checked={search.allProjects}
                  onChange={(event) =>
                    search.setAllProjects(event.target.checked)
                  }
                />
                {t("search.allProjects")}
              </label>
            </div>
          </fieldset>
        </form>
      </Card>

      {search.notice || search.relaxed ? (
        <Notice variant="info">
          <span>{search.relaxed ? t("search.relaxed") : search.notice}</span>
        </Notice>
      ) : null}

      {search.error ? (
        <Notice
          variant="error"
          action={
            <Button variant="link" onClick={search.retry}>
              {t("actions.retry")}
            </Button>
          }
        >
          <span>{search.error}</span>
          {search.allProjects && search.errorCode === "validation" ? (
            <span className="muted small"> {t("errors.allProjectsScope")}</span>
          ) : null}
        </Notice>
      ) : null}

      <div className="search-content" aria-busy={search.loading || search.loadingMore}>
        {!projectId ? (
          <EmptyState title={t("memory.noProject")} />
        ) : search.tooShort && !search.searched ? (
          <EmptyState
            title={t("search.tooShort", { count: SEARCH_MIN_LENGTH })}
            hint={subtitle}
          />
        ) : search.loading && search.hits.length === 0 ? (
          <Loading label={t("search.loading")} />
        ) : search.isEmpty ? (
          <EmptyState
            title={t("search.empty", { query: search.appliedQuery })}
            hint={t("search.emptyHint")}
            action={
              <Button variant="link" onClick={search.clearFilters}>
                {t("memory.clearFilters")}
              </Button>
            }
          />
        ) : search.hits.length > 0 ? (
          <Card>
            <div className="card-header">
              <div>
                <h3 aria-live="polite">{t("search.resultsCount", { count: search.hits.length })}</h3>
                <p className="muted small">{search.appliedQuery}</p>
              </div>
            </div>
            <ul className="search-results">
              {search.hits.map((hit) => (
                <SearchResult
                  key={JSON.stringify([hit.projectId, hit.kind, hit.id])}
                  hit={hit}
                  fallbackProject={search.allProjects ? undefined : projectId}
                />
              ))}
            </ul>
            {search.hasMore ? (
              <div className="form-actions">
                <Button
                  data-testid="search-more"
                  loading={search.loadingMore}
                  onClick={() => void search.loadMore()}
                >
                  {t("common.loadMore")}
                </Button>
              </div>
            ) : null}
          </Card>
        ) : null}
      </div>
    </div>
  );
});
