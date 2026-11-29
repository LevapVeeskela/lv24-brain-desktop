import { useEffect, useId, useRef, useState, type FormEvent } from "react";
import { useI18n } from "@/shared/i18n";
import { Button } from "@/shared/ui/Button";
import { Input } from "@/shared/ui/Input";
import type { IdeaSnoozeChoice } from "../model/snooze";

export interface IdeaSnoozeMenuProps {
  /** From `snoozeChoices` / `bulkSnoozeChoices`; "in 1h" is already filtered. */
  choices: readonly IdeaSnoozeChoice[];
  /** Prefix for every test id: `<prefix>-btn`, `<prefix>-menu`, `<prefix>-<slug>`. */
  testIdPrefix: string;
  busy?: boolean;
  disabled?: boolean;
  /** Accessible name of the trigger when the visible "Snooze" is ambiguous. */
  ariaLabel?: string;
  /** Row triggers are quiet (`ghost`); a toolbar keeps `secondary`. */
  variant?: "secondary" | "ghost";
  /** Edge the menu is pinned to; `start` for triggers near the start edge. */
  align?: "start" | "end";
  /** List surfaces open `below`, inside the scroll area; the drawer footer opens `above`. */
  placement?: "above" | "below";
  /**
   * `true` (lists): close and clear right away. `false` (drawer): keep the
   * menu and the typed text until `onPick` resolves `true`, so a failed
   * snooze can be retried from the same menu.
   */
  closeOnPick?: boolean;
  onPick: (until: string) => void | Promise<boolean>;
}

/**
 * The drawer's snooze presets (Task 16 model and styles) as a standalone menu
 * for list surfaces. It opens below its trigger, closes on Escape or a press
 * outside, and also takes a typed phrase in the engine grammar.
 */
export function IdeaSnoozeMenu({
  choices,
  testIdPrefix,
  busy = false,
  disabled = false,
  ariaLabel,
  variant = "secondary",
  align = "end",
  placement = "below",
  closeOnPick = true,
  onPick,
}: IdeaSnoozeMenuProps) {
  const { t } = useI18n();
  const menuId = useId();
  const rootRef = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  const [text, setText] = useState("");

  useEffect(() => {
    if (!open) {
      return;
    }
    const onPointerDown = (event: PointerEvent): void => {
      if (!rootRef.current?.contains(event.target as Node | null)) {
        setOpen(false);
      }
    };
    document.addEventListener("pointerdown", onPointerDown);
    return () => document.removeEventListener("pointerdown", onPointerDown);
  }, [open]);

  if (choices.length === 0) {
    return null;
  }

  const close = (): void => {
    setOpen(false);
    rootRef.current?.querySelector<HTMLButtonElement>("button")?.focus();
  };

  const pick = async (until: string): Promise<void> => {
    const phrase = until.trim();
    if (!phrase || busy) {
      return;
    }
    if (closeOnPick) {
      setText("");
      close();
      void onPick(phrase);
      return;
    }
    if ((await onPick(phrase)) === true) {
      setText("");
      close();
    }
  };

  const onSubmit = (event: FormEvent<HTMLFormElement>): void => {
    event.preventDefault();
    void pick(text);
  };

  const menuClasses = ["idea-snooze-menu"];
  if (placement === "below") menuClasses.push("is-below");
  if (align === "start") menuClasses.push("is-start");

  return (
    <div
      className="idea-snooze"
      ref={rootRef}
      onKeyDown={(event) => {
        if (event.key === "Escape" && open) {
          event.preventDefault();
          event.stopPropagation();
          close();
        }
      }}
    >
      <Button
        variant={variant}
        aria-expanded={open}
        aria-controls={menuId}
        aria-label={ariaLabel}
        disabled={disabled}
        loading={busy}
        data-testid={`${testIdPrefix}-btn`}
        onClick={() => setOpen((value) => !value)}
      >
        {t("ideas.snooze")}
      </Button>
      <div
        id={menuId}
        className={menuClasses.join(" ")}
        role="group"
        aria-label={t("ideas.snooze.menu")}
        data-testid={`${testIdPrefix}-menu`}
        hidden={!open}
      >
        {choices.map((choice) => (
          <button
            key={choice.until}
            type="button"
            className="idea-snooze-option"
            data-until={choice.until}
            data-testid={`${testIdPrefix}-${choice.slug}`}
            disabled={busy}
            onClick={() => void pick(choice.until)}
          >
            {t(choice.labelKey)}
          </button>
        ))}
        <form className="idea-snooze-custom" onSubmit={onSubmit}>
          <label htmlFor={`${menuId}-custom`} className="small muted">
            {t("ideas.snooze.custom")}
          </label>
          <div className="idea-snooze-custom-row">
            <Input
              id={`${menuId}-custom`}
              value={text}
              placeholder={t("ideas.snooze.customPlaceholder")}
              data-testid={`${testIdPrefix}-custom-input`}
              onChange={(event) => setText(event.target.value)}
            />
            <Button
              type="submit"
              variant="primary"
              disabled={!text.trim() || busy}
              data-testid={`${testIdPrefix}-apply-btn`}
            >
              {t("ideas.snooze.apply")}
            </Button>
          </div>
        </form>
      </div>
    </div>
  );
}
