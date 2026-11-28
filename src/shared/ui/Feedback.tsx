import { createContext, useCallback, useContext, useMemo, useRef, useState, type PropsWithChildren } from "react";
import { useI18n } from "@/shared/i18n";
import { Button } from "./Button";

type Variant = "success" | "error";
/** Optional inline action, such as Undo; running it also dismisses the message. */
export interface FeedbackAction { label: string; run: () => void }
export interface FeedbackMessage { id: number; text: string; variant: Variant; action?: FeedbackAction; onDismiss?: () => void }
type Message = FeedbackMessage;
/** Most messages shown at once; the oldest is dropped first. */
const MAX_MESSAGES = 4;

/**
 * Adds `incoming` unless the same message is already shown. "Same" includes
 * the action and the dismiss callback by identity, so two callers that show
 * the same text keep their own Undo/Dismiss and one caller's dismiss cannot
 * remove the other's message.
 */
export function enqueueFeedback(
  current: readonly FeedbackMessage[],
  incoming: Omit<FeedbackMessage, "id">,
  nextId: number,
): { messages: FeedbackMessage[]; id: number } {
  const existing = current.find(
    (item) =>
      item.text === incoming.text &&
      item.variant === incoming.variant &&
      item.action === incoming.action &&
      item.onDismiss === incoming.onDismiss,
  );
  if (existing) return { messages: [...current], id: existing.id };
  return {
    messages: [...current.slice(-(MAX_MESSAGES - 1)), { ...incoming, id: nextId }],
    id: nextId,
  };
}
interface FeedbackChannel {
  /** Returns the message id, so a caller can dismiss a message that went stale. */
  /** `onDismiss` runs when the viewer presses Dismiss (not on a stale cleanup). */
  notify: (message: string, variant?: Variant, action?: FeedbackAction, onDismiss?: () => void) => number;
  dismiss: (id: number) => void;
}
const FeedbackContext = createContext<FeedbackChannel | null>(null);

/** In-memory only. Messages persist across routes, never across app restarts. */
export function FeedbackProvider({ children }: PropsWithChildren) {
  const { t } = useI18n();
  const [messages, setMessages] = useState<Message[]>([]);
  const messagesRef = useRef<Message[]>([]);
  const nextId = useRef(0);
  const commit = useCallback((next: Message[]) => {
    messagesRef.current = next;
    setMessages(next);
  }, []);
  const notify = useCallback((message: string, variant: Variant = "success", action?: FeedbackAction, onDismiss?: () => void) => {
    const current = messagesRef.current;
    const next = enqueueFeedback(current, { text: message, variant, action, onDismiss }, nextId.current + 1);
    if (next.id > nextId.current) {
      nextId.current = next.id;
      commit(next.messages);
    }
    return next.id;
  }, [commit]);
  const dismiss = useCallback((id: number) => {
    commit(messagesRef.current.filter((message) => message.id !== id));
  }, [commit]);
  const channel = useMemo(() => ({ notify, dismiss }), [notify, dismiss]);
  return (
    <FeedbackContext.Provider value={channel}>
      {children}
      <aside className="feedback-channel" aria-label={t("feedback.title")}>
        {messages.map((message) => (
          <div key={message.id} className={`feedback-message feedback-${message.variant}`}>
            <span role={message.variant === "error" ? "alert" : "status"}>{message.text}</span>
            {message.action ? (
              <Button
                variant="link"
                data-testid="feedback-action"
                onClick={() => {
                  dismiss(message.id);
                  message.action?.run();
                }}
              >
                {message.action.label}
              </Button>
            ) : null}
            <Button
              variant="ghost"
              onClick={() => {
                dismiss(message.id);
                message.onDismiss?.();
              }}
            >
              {t("actions.dismiss")}
            </Button>
          </div>
        ))}
      </aside>
    </FeedbackContext.Provider>
  );
}

export function useFeedback(): FeedbackChannel {
  const channel = useContext(FeedbackContext);
  if (!channel) throw new Error("FeedbackProvider is required");
  return channel;
}
