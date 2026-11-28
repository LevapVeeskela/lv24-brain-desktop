import { makeAutoObservable, runInAction } from "mobx";
import type { CaptureApi } from "../api/captureApi";

/** The engine `IdeaCreate.title` limit (code points). */
export const CAPTURE_TITLE_MAX = 200;
/** How long "Captured ✓" stays visible before the window hides. */
export const CAPTURE_CONFIRM_MS = 600;

export type CapturePhase = "idle" | "saving" | "captured" | "error";

export interface CaptureKey {
  key: string;
  /** True while an IME composition is open: Enter then confirms the IME. */
  composing: boolean;
}

export type CaptureSchedule = (run: () => void, ms: number) => () => void;

export interface CaptureStoreDeps {
  api: CaptureApi;
  schedule?: CaptureSchedule;
}

const defaultSchedule: CaptureSchedule = (run, ms) => {
  const timer = setTimeout(run, ms);
  return () => clearTimeout(timer);
};

/**
 * One-input quick capture. Enter creates the idea (the engine lifts a
 * trailing date phrase into the due), shows "Captured ✓" briefly and hides;
 * Esc hides and discards the draft. The title is never logged.
 */
export class CaptureStore {
  text = "";
  phase: CapturePhase = "idle";
  /** The latest async action; tests await it. */
  pending: Promise<void> = Promise.resolve();

  private readonly api: CaptureApi;
  private readonly schedule: CaptureSchedule;
  private cancelHide: (() => void) | null = null;

  constructor({ api, schedule = defaultSchedule }: CaptureStoreDeps) {
    this.api = api;
    this.schedule = schedule;
    makeAutoObservable<this, "api" | "schedule" | "cancelHide">(
      this,
      { api: false, schedule: false, cancelHide: false, pending: false },
      { autoBind: true },
    );
  }

  get title(): string {
    return this.text.trim();
  }

  get canSubmit(): boolean {
    const length = [...this.title].length;
    return this.phase !== "saving" && length > 0 && length <= CAPTURE_TITLE_MAX;
  }

  setText(value: string): void {
    this.text = value;
    if (this.phase === "error" || this.phase === "captured") {
      this.phase = "idle";
    }
  }

  /** Returns true when the key was handled (the caller prevents default). */
  handleKey({ key, composing }: CaptureKey): boolean {
    if (composing) {
      return false;
    }
    if (key === "Enter") {
      this.pending = this.submit();
      return true;
    }
    if (key === "Escape") {
      this.pending = this.dismiss();
      return true;
    }
    return false;
  }

  /** The window was shown again: drop a stale confirmation. */
  reveal(): void {
    if (this.phase === "captured") {
      this.finishHide();
    }
  }

  private async submit(): Promise<void> {
    if (!this.canSubmit) {
      return;
    }
    const title = this.title;
    this.phase = "saving";
    try {
      await this.api.create(title);
    } catch {
      runInAction(() => {
        this.phase = "error";
      });
      return;
    }
    runInAction(() => {
      this.text = "";
      this.phase = "captured";
      this.cancelHide?.();
      this.cancelHide = this.schedule(() => {
        this.finishHide();
        void this.api.hide();
      }, CAPTURE_CONFIRM_MS);
    });
  }

  private async dismiss(): Promise<void> {
    if (this.phase !== "saving") {
      this.text = "";
      this.finishHide();
    }
    await this.api.hide();
  }

  private finishHide(): void {
    this.cancelHide?.();
    this.cancelHide = null;
    if (this.phase !== "saving") {
      this.phase = "idle";
    }
  }
}
