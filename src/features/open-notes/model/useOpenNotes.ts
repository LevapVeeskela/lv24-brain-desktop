import { useCallback } from "react";
import { useI18n } from "@/shared/i18n";
import { useFeedback } from "@/shared/ui/Feedback";
import { openNotes } from "./openNotes";

/** Opens the Notes window and reports a failure through the feedback channel. */
export function useOpenNotes(): (context?: string) => void {
  const { t } = useI18n();
  const { notify } = useFeedback();
  return useCallback(
    (context?: string) => {
      void openNotes(context).then((result) => {
        if (!result.ok) {
          notify(t("notes.openFailed"), "error");
        }
      });
    },
    [notify, t],
  );
}
