import {
  useEffect,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
} from "react";
import { observer } from "mobx-react-lite";
import { useLocation, useNavigate } from "react-router-dom";
import type { EngineStore } from "@/entities/engine/model/EngineStore";
import type { SearchStore } from "@/entities/memory/model/SearchStore";
import { SEARCH_MIN_LENGTH, type SearchHit } from "@/entities/memory/model/types";
import type { ProjectsStore } from "@/entities/project/model/ProjectsStore";
import { useI18n } from "@/shared/i18n";
import { Badge } from "@/shared/ui/Badge";
import {
  PALETTE_FOCUSABLE_SELECTOR,
  activeDescendantId,
  paletteOptionId,
  wrappedFocusIndex,
} from "../lib/focusTrap";
import {
  filterActions,
  navigationActions,
  type PaletteAction,
} from "../model/navigation";
import { notesCommands, type PaletteNotesCommand } from "../model/notes";

type PaletteItem =
  | { type: "hit"; hit: SearchHit }
  | { type: "action"; action: PaletteAction | PaletteNotesCommand };

export const CommandPalette = observer(function CommandPalette({
  search,
  projects,
  engine,
  ideaDrawerId = null,
  onOpenNotes,
}: {
  search: SearchStore;
  projects: ProjectsStore;
  engine: EngineStore;
  /** Id of the idea open in the Ideas drawer; scopes the notes commands. */
  ideaDrawerId?: string | null;
  /** Opens the Notes window; the app composes it (no feature-to-feature import). */
  onOpenNotes: (context?: string) => void;
}) {
  const { t } = useI18n();
  const navigate = useNavigate();
  const { pathname } = useLocation();
  const [open, setOpen] = useState(false);
  const [activeIndex, setActiveIndex] = useState(0);
  const paletteRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const restoreFocus = useRef<HTMLElement | null>(null);
  const query = search.query;
  const actions = filterActions(
    [
      ...navigationActions(t, projects.selectedId),
      ...notesCommands({
        t,
        pathname,
        ideaDrawerId,
        selectedProjectId: projects.selectedId,
      }),
    ],
    query,
  );
  const hits = search.hits.slice(0, 6);
  const items: PaletteItem[] = [
    ...hits.map((hit): PaletteItem => ({ type: "hit", hit })),
    ...actions.map((action): PaletteItem => ({ type: "action", action })),
  ];
  const activeIndexSafe = Math.min(activeIndex, Math.max(0, items.length - 1));
  const active = items[activeIndexSafe];
  const activeOptionId = activeDescendantId(activeIndexSafe, items.length);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent): void => {
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "k") {
        event.preventDefault();
        setOpen((current) => !current);
        return;
      }
      if (event.key === "Escape" && open) {
        event.preventDefault();
        setOpen(false);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [open]);

  useEffect(() => {
    if (!open) {
      return;
    }
    restoreFocus.current = document.activeElement as HTMLElement | null;
    if (projects.selectedId) {
      search.setProject(projects.selectedId);
    }
    const timer = window.setTimeout(() => inputRef.current?.focus(), 0);
    return () => {
      window.clearTimeout(timer);
      search.setQuery("");
      search.resetResults();
      const target = restoreFocus.current;
      if (target?.isConnected) {
        target.focus();
      }
      restoreFocus.current = null;
    };
  }, [open, projects, search]);

  useEffect(() => {
    setActiveIndex((current) =>
      Math.min(current, Math.max(0, items.length - 1)),
    );
  }, [items.length]);

  const close = (): void => setOpen(false);

  /** Keep Tab and Shift+Tab cycling inside the dialog. */
  const trapTab = (event: ReactKeyboardEvent<HTMLDivElement>): void => {
    if (event.key !== "Tab") {
      return;
    }
    const container = paletteRef.current;
    if (!container) {
      return;
    }
    const focusable = [
      ...container.querySelectorAll<HTMLElement>(PALETTE_FOCUSABLE_SELECTOR),
    ];
    const current = focusable.indexOf(document.activeElement as HTMLElement);
    const next = wrappedFocusIndex(focusable.length, current, event.shiftKey);
    if (next === null) {
      return;
    }
    event.preventDefault();
    focusable[next]?.focus();
  };

  const choose = (item: PaletteItem | undefined): void => {
    if (!item) {
      return;
    }
    close();
    if (item.type === "hit") {
      if (item.hit.kind === "state" && projects.selectedId) {
        navigate(`/projects/${encodeURIComponent(projects.selectedId)}`);
      } else {
        navigate(`/memory/${item.hit.kind}/${encodeURIComponent(item.hit.id)}`);
      }
      return;
    }
    if ("notes" in item.action) {
      onOpenNotes(item.action.notes.context);
      return;
    }
    navigate(item.action.to);
  };

  if (!open) {
    return null;
  }

  return (
    <div
      className="palette-backdrop"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) {
          close();
        }
      }}
    >
      <div
        ref={paletteRef}
        className="palette"
        role="dialog"
        aria-modal="true"
        aria-label={t("palette.placeholder")}
        onKeyDown={trapTab}
      >
        <div className="palette-input-row">
          <input
            ref={inputRef}
            className="input"
            type="text"
            maxLength={256}
            role="combobox"
            aria-expanded={true}
            aria-controls="palette-results"
            aria-autocomplete="list"
            aria-activedescendant={activeOptionId}
            aria-label={t("palette.placeholder")}
            placeholder={t("palette.placeholder")}
            value={query}
            onChange={(event) => {
              if (engine.isRunning) {
                search.setQuery(event.target.value);
              }
              setActiveIndex(0);
            }}
            onKeyDown={(event) => {
              if (event.key === "ArrowDown") {
                event.preventDefault();
                setActiveIndex((current) =>
                  Math.max(0, Math.min(items.length - 1, current + 1)),
                );
              } else if (event.key === "ArrowUp") {
                event.preventDefault();
                setActiveIndex((current) => Math.max(0, current - 1));
              } else if (event.key === "Enter") {
                event.preventDefault();
                choose(active);
              }
            }}
          />
          <kbd className="palette-kbd">{t("palette.shortcut")}</kbd>
        </div>

        {!engine.isRunning ? (
          <p className="palette-status" role="status">
            {t("errors.engineUnavailable")}
          </p>
        ) : search.error ? (
          <p className="palette-status" role="alert">
            {search.error}
          </p>
        ) : search.loading && query.trim().length >= SEARCH_MIN_LENGTH ? (
          <p className="palette-status" role="status">
            {t("search.loading")}
          </p>
        ) : null}

        <div
          id="palette-results"
          className="palette-results"
          role="listbox"
          aria-label={t("palette.placeholder")}
        >
          {hits.length > 0 ? (
            <section role="group" aria-label={t("palette.records")}>
              <h2 className="palette-group">{t("palette.records")}</h2>
              <ul className="palette-list" role="presentation">
                {hits.map((hit, index) => (
                  <li key={`${hit.projectId}-${hit.id}`} role="presentation">
                    <button
                      type="button"
                      id={paletteOptionId(index)}
                      role="option"
                      aria-selected={activeIndexSafe === index}
                      className={`palette-item ${activeIndexSafe === index ? "is-active" : ""}`}
                      onClick={() => choose({ type: "hit", hit })}
                      onMouseEnter={() => setActiveIndex(index)}
                    >
                      <Badge>{hit.kind}</Badge>
                      <span className="palette-item-title">{hit.title}</span>
                      <span className="muted small">{hit.score.toFixed(2)}</span>
                    </button>
                  </li>
                ))}
              </ul>
            </section>
          ) : null}

          {actions.length > 0 ? (
            <section role="group" aria-label={t("palette.navigation")}>
              <h2 className="palette-group">{t("palette.navigation")}</h2>
              <ul className="palette-list" role="presentation">
                {actions.map((action, index) => {
                  const itemIndex = hits.length + index;
                  return (
                    <li key={action.id} role="presentation">
                      <button
                        type="button"
                        id={paletteOptionId(itemIndex)}
                        role="option"
                        aria-selected={activeIndexSafe === itemIndex}
                        data-testid={`palette-action-${action.id}`}
                        className={`palette-item ${activeIndexSafe === itemIndex ? "is-active" : ""}`}
                        onClick={() => choose({ type: "action", action })}
                        onMouseEnter={() => setActiveIndex(itemIndex)}
                      >
                        <span className="palette-item-title">{action.label}</span>
                      </button>
                    </li>
                  );
                })}
              </ul>
            </section>
          ) : null}

          {query.trim().length >= SEARCH_MIN_LENGTH ? (
            <button
              type="button"
              role="option"
              aria-selected={false}
              className="palette-item palette-all"
              onClick={() => {
                close();
                navigate(`/search?q=${encodeURIComponent(query.trim())}`);
              }}
            >
              {t("palette.searchAll", { query: query.trim() })}
            </button>
          ) : null}

          {items.length === 0 && query.trim().length >= SEARCH_MIN_LENGTH ? (
            <p className="palette-status">{t("palette.noResults")}</p>
          ) : null}
        </div>

        <p className="palette-hint muted small">{t("palette.hint")}</p>
      </div>
    </div>
  );
});
