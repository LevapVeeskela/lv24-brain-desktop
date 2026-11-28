import { formatIdeaDue, IDEA_PRIORITY_LABEL_KEYS } from "@/entities/ideas";
import { useI18n } from "@/shared/i18n";
import { Badge } from "@/shared/ui/Badge";
import { MarkdownBody } from "@/shared/ui/markdown";
import { parseIdeaProposalBody } from "../model/ideaProposal";

/** Renders an agent idea proposal's fields; raw text when it does not parse. */
export function IdeaProposalPreview({ text }: { text: string }) {
  const { t, locale } = useI18n();
  const fields = parseIdeaProposalBody(text);
  if (!fields) {
    return <p className="proposal-body">{text}</p>;
  }
  const due = formatIdeaDue(
    { dueAt: fields.dueAt, dueDate: fields.dueDate },
    locale,
  );
  return (
    <div
      className="idea-proposal"
      data-testid="inbox-idea-proposal"
      aria-label={t("inbox.ideaDetails")}
    >
      <div className="badge-row">
        {due ? (
          <Badge tone="info">
            <span data-testid="inbox-idea-due">
              {t("inbox.ideaDue")}: {due}
            </span>
          </Badge>
        ) : null}
        {fields.priority ? (
          <Badge tone={fields.priority === "high" ? "warning" : "neutral"}>
            <span data-testid="inbox-idea-priority">
              {t("inbox.ideaPriority")}: {t(IDEA_PRIORITY_LABEL_KEYS[fields.priority])}
            </span>
          </Badge>
        ) : null}
      </div>
      {fields.body ? (
        <div data-testid="inbox-idea-body">
          <MarkdownBody body={fields.body} />
        </div>
      ) : null}
    </div>
  );
}
