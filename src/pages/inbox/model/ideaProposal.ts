import type { ReviewStore } from "@/entities/memory/model/ReviewStore";
import type {
  Proposal,
  ProposalOutcome,
} from "@/entities/memory/model/types";
import { IDEA_PRIORITIES, type IdeaPriority } from "@/entities/ideas";

/** The idea fields an agent proposal carries in its `Title/Due/Priority/Body` text. */
export interface IdeaProposalFields {
  title: string;
  /** `YYYY-MM-DD` all-day due. */
  dueDate?: string;
  /** RFC3339 timed due. */
  dueAt?: string;
  priority?: IdeaPriority;
  body?: string;
}

const SECTION_ORDER = ["Title", "Due", "Priority", "Body"] as const;
type Section = (typeof SECTION_ORDER)[number];

const DATE_ONLY = /^\d{4}-\d{2}-\d{2}$/;

export function isIdeaProposal(proposal: Pick<Proposal, "kind">): boolean {
  return proposal.kind === "idea";
}

export function ideaFocusPath(ideaId: string): string {
  return `/ideas?focus=${encodeURIComponent(ideaId)}`;
}

/**
 * Splits the engine's proposal text (`Heading:\nbody` blocks, in the fixed
 * order Title, Due, Priority, Body). Headings are only recognised in that
 * order, so a `Due:` line inside the Markdown body stays body text.
 */
function splitSections(text: string): Partial<Record<Section, string>> {
  const found: Partial<Record<Section, string[]>> = {};
  let current: Section | null = null;
  let next = 0;
  for (const line of text.replace(/\r\n/g, "\n").split("\n")) {
    if (current !== "Body") {
      const index = SECTION_ORDER.findIndex(
        (heading, position) => position >= next && line === `${heading}:`,
      );
      if (index >= 0) {
        current = SECTION_ORDER[index];
        next = index + 1;
        found[current] = [];
        continue;
      }
    }
    if (current) {
      found[current]?.push(line);
    }
  }
  const sections: Partial<Record<Section, string>> = {};
  for (const heading of SECTION_ORDER) {
    const lines = found[heading];
    if (lines) {
      sections[heading] = lines.join("\n").trim();
    }
  }
  return sections;
}

/** Null when the text has no Title section, so callers fall back to raw text. */
export function parseIdeaProposalBody(text: string): IdeaProposalFields | null {
  const sections = splitSections(text);
  if (!sections.Title) {
    return null;
  }
  const fields: IdeaProposalFields = { title: sections.Title };
  const due = sections.Due;
  if (due) {
    if (DATE_ONLY.test(due)) {
      fields.dueDate = due;
    } else if (!Number.isNaN(new Date(due).getTime())) {
      fields.dueAt = due;
    }
  }
  const priority = sections.Priority as IdeaPriority | undefined;
  if (priority && IDEA_PRIORITIES.includes(priority)) {
    fields.priority = priority;
  }
  if (sections.Body) {
    fields.body = sections.Body;
  }
  return fields;
}

/**
 * Accept through the existing promote route. An idea proposal sends no kind
 * conversion (it can only become an idea) and no source-health flags; it has
 * no source to go stale, so the engine refuses it only when it was explicitly
 * marked `stale` (409 without force). Accepting it here is the user's call,
 * so that status sends `force`.
 */
export function acceptProposal(
  review: ReviewStore,
  projectId: string,
  proposal: Proposal,
  title: string,
): Promise<ProposalOutcome | null> {
  const trimmed = title.trim();
  const renamed =
    trimmed && trimmed !== proposal.title ? { title: trimmed } : {};
  if (proposal.kind === "idea") {
    const force = proposal.status === "stale" ? { force: true } : {};
    return review.promote(projectId, proposal.id, { ...renamed, ...force });
  }
  return review.promote(projectId, proposal.id, {
    as: proposal.kind,
    status: "proposed",
    ...renamed,
    force: proposal.sourceStale || proposal.sourceOrphan ? true : undefined,
    yes: proposal.localOnly ? true : undefined,
  });
}

export function rejectProposal(
  review: ReviewStore,
  projectId: string,
  proposal: Proposal,
): Promise<ProposalOutcome | null> {
  return review.dismiss(projectId, proposal.id, {});
}
