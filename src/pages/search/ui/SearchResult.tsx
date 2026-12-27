import { Link } from "react-router-dom";
import { recordPath } from "@/entities/memory/model/links";
import type { SearchExplain, SearchHit, SearchKind } from "@/entities/memory/model/types";
import { RecordKindBadge } from "@/entities/memory/ui/MemoryBadges";
import { useI18n, type MessageKey } from "@/shared/i18n";
import { formatDateTime } from "@/shared/lib/format";
import { Badge } from "@/shared/ui/Badge";

const signals = ["bm25", "recency", "importance", "pin", "link"] as const satisfies readonly (keyof SearchExplain)[];
const reasonKeys = new Map<string, MessageKey>([
  ...signals.map((key) => [key, `search.signal.${key}`] as const),
  ["vector", "search.signal.vector"],
  ["title", "search.signal.title"],
]);
const scopes = new Map<string, MessageKey>([
  ["project", "record.scope.project"],
  ["personal", "record.scope.personal"],
  ["global", "record.scope.global"],
]);

export function SearchResult({ hit, fallbackProject }: {
  hit: SearchHit;
  fallbackProject?: string;
}) {
  const { t, locale } = useI18n();
  const project = hit.projectId || fallbackProject;
  const projectPath = project && project !== "." && project !== ".."
    ? `/projects/${encodeURIComponent(project)}` : undefined;
  const kind = hit.kind as SearchKind;
  const state = kind === "state";
  const title = hit.title.trim() || hit.id || t("search.untitled");
  const target = state ? projectPath : projectPath && hit.id && hit.id !== "." && hit.id !== ".."
    ? recordPath(kind, hit.id, project) : undefined;
  const scope = hit.scope && scopes.get(hit.scope);
  const signalName = (reason: string): string => {
    const key = reasonKeys.get(reason);
    return key ? t(key) : reason;
  };
  const { explain } = hit;
  return (
    <li className="search-hit" data-testid="search-result">
      <div className="search-hit-main">
        <div className="badge-row">
          {state ? <Badge tone="info">{t("record.kind.state")}</Badge> : <RecordKindBadge kind={kind} />}
          <Badge>{t("search.score", { score: hit.score.toFixed(2) })}</Badge>
          {hit.supersededBy && <Badge tone="warning">{t("record.superseded")}</Badge>}
          {scope && <span className="muted small">{t(scope)}</span>}
          {hit.subtype && <span className="muted small">{hit.subtype}</span>}
        </div>
        <h4 className="search-hit-title">
          {target ? <Link className="table-link" data-testid="search-result-title" to={target}>{title}</Link> : title}
        </h4>
        {hit.preview && <p className="search-preview">{hit.preview}</p>}
        {projectPath && project && (
          <Link className="search-project small" data-testid="search-result-project" to={projectPath}>
            {t("search.project", { project })}
          </Link>
        )}
        {hit.validFrom && <time className="muted small" dateTime={hit.validFrom}>
          {t("search.validFrom", { date: formatDateTime(hit.validFrom, locale) })}
        </time>}
        {hit.validTo && <time className="muted small" dateTime={hit.validTo}>
          {t("search.validTo", { date: formatDateTime(hit.validTo, locale) })}
        </time>}
        {hit.matchReasons.length > 0 && (
          <p className="muted small">{t("search.matchReasons", { reasons: hit.matchReasons.map(signalName).join(locale === "zh" ? "、" : ", ") })}</p>
        )}
        {explain && (
          <details className="search-explain" data-testid="search-signals">
            <summary>{t("search.explainTitle")}</summary>
            <dl className="explain-grid">
              {signals.map((key) => (
                <div key={key}>
                  <dt>{signalName(key)}</dt>
                  <dd>{explain[key].toFixed(3)}</dd>
                </div>
              ))}
            </dl>
          </details>
        )}
      </div>
    </li>
  );
}
