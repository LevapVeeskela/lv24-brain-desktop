import { observer } from "mobx-react-lite";
import { Link } from "react-router-dom";
import { ideaDueLabel, type IdeasTodaySource } from "@/entities/ideas";
import { useI18n } from "@/shared/i18n";
import { Card } from "@/shared/ui/Card";

/**
 * Compact dashboard card: overdue and today, at most three rows. Each row
 * matches the Ideas list: body-font title, a muted `project · due` line and a
 * pill only when the idea is overdue.
 */
export const IdeasTodayCard = observer(function IdeasTodayCard({
  ideas,
  projectName,
}: {
  ideas: IdeasTodaySource;
  /** Registry name lookup; the raw project id is the fallback. */
  projectName?: (projectId: string) => string | undefined;
}) {
  const { t, locale } = useI18n();
  const now = ideas.nowDate();
  const preview = ideas.todayPreview;

  return (
    <Card className="dashboard-ideas">
      <div className="card-header">
        <div>
          <h3>{t("ideas.todayCard.title")}</h3>
          <p className="muted small">
            {t("ideas.todayCard.open", { count: ideas.openCount })}
          </p>
        </div>
        <Link className="text-link" to="/ideas" data-testid="ideas-today-all-link">
          {t("ideas.todayCard.all")} →
        </Link>
      </div>
      {preview.length > 0 ? (
        <ul className="idea-preview-list" data-testid="ideas-today-list">
          {preview.map((idea) => {
            const due = ideaDueLabel(idea, now, locale, t);
            const meta = [projectName?.(idea.projectId) || idea.projectId];
            if (due && !due.overdue) {
              meta.push(due.text);
            }
            return (
              <li
                className={`idea-preview-row${idea.priority === "high" ? " idea-row--high" : ""}`}
                key={idea.id}
                data-testid="ideas-today-row"
              >
                <span className="idea-preview-main">
                  <Link
                    className="idea-preview-title"
                    to={`/ideas?focus=${encodeURIComponent(idea.id)}`}
                  >
                    {idea.title}
                  </Link>
                  <span className="idea-meta-line">
                    {idea.priority === "high" ? (
                      <span className="sr-only">{t("ideas.highPriority")}. </span>
                    ) : null}
                    {meta.join(" · ")}
                  </span>
                </span>
                {due?.overdue ? (
                  <span className="idea-chip idea-due is-overdue">{due.text}</span>
                ) : null}
              </li>
            );
          })}
        </ul>
      ) : (
        <p className="muted" data-testid="ideas-today-empty">
          {t("ideas.todayCard.empty")}
        </p>
      )}
    </Card>
  );
});
