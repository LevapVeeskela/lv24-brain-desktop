import { makeAutoObservable, runInAction } from "mobx";
import { errorMessage } from "@/shared/lib/errors";
import {
  captureSettingsApi,
  type CaptureErrorCode,
  type CaptureSettingsApi,
  type CaptureSettingsRequest,
  type CaptureStatus,
} from "../api/captureSettingsApi";

/** Settings state of the quick-capture hotkey (K2). Rust owns registration. */
export class CaptureSettingsStore {
  status: CaptureStatus | null = null;
  draft = "";
  saving = false;
  loadError: string | null = null;
  error: CaptureErrorCode | null = null;
  /** The shortcut the current error refers to (shown in the conflict text). */
  errorShortcut = "";

  private readonly api: CaptureSettingsApi;

  constructor(api: CaptureSettingsApi = captureSettingsApi) {
    this.api = api;
    makeAutoObservable<this, "api">(this, { api: false }, { autoBind: true });
  }

  get dirty(): boolean {
    return this.status !== null && this.draft.trim() !== this.status.shortcut;
  }

  async load(): Promise<void> {
    try {
      const status = await this.api.get();
      runInAction(() => {
        this.loadError = null;
        this.accept(status, status.shortcut);
      });
    } catch (cause) {
      runInAction(() => {
        this.loadError = errorMessage(cause);
      });
    }
  }

  setDraft(value: string): void {
    this.draft = value;
    this.error = null;
  }

  /**
   * Turning on uses the field; turning off uses the stored shortcut, so a
   * rejected value in the field can never keep the hotkey on.
   */
  setEnabled(enabled: boolean): Promise<void> {
    const shortcut = enabled ? this.draft : (this.status?.shortcut ?? this.draft);
    return this.send({ enabled, shortcut });
  }

  /**
   * Saves an edited shortcut, keeping the current on/off choice. A conflict
   * means the user wants it on (the saved setting stays on after a refused
   * start), so Apply retries the registration instead of turning it off.
   */
  applyShortcut(): Promise<void> {
    const enabled = (this.status?.enabled ?? false) || this.status?.error === "conflict";
    return this.send({ enabled, shortcut: this.draft });
  }

  private async send(request: CaptureSettingsRequest): Promise<void> {
    if (this.saving) {
      return;
    }
    this.saving = true;
    try {
      const status = await this.api.set(request);
      runInAction(() => this.accept(status, request.shortcut.trim()));
    } catch (cause) {
      runInAction(() => {
        this.loadError = errorMessage(cause);
      });
    } finally {
      runInAction(() => {
        this.saving = false;
      });
    }
  }

  private accept(status: CaptureStatus, requested: string): void {
    this.status = status;
    this.error = status.error;
    this.errorShortcut = requested;
    // A rejected accelerator stays in the field so it can be fixed.
    if (status.error === null || status.error === "conflict") {
      this.draft = status.shortcut;
    }
  }
}
