/**
 * Keeps the Ideas list current after reminder actions taken outside the
 * Ideas page (a toast or banner snooze).
 */
export interface IdeasRefresher {
  refresh(): Promise<void>;
}

export interface IdeasChangedSource {
  onIdeasChanged(listener: () => void): () => void;
}

/**
 * A reminder action (toast or banner snooze) moved an idea outside the Ideas
 * page; reload the list so it shows the new due. Returns the disposer.
 */
export function bindReminderIdeaRefresh(
  ideas: IdeasRefresher,
  reminders: IdeasChangedSource,
): () => void {
  return reminders.onIdeasChanged(() => {
    void ideas.refresh();
  });
}
