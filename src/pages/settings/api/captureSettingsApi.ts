import { tauriInvoke } from "@/shared/api/tauri";
import { asBoolean, asObject, asOptionalEnum, asString } from "@/shared/api/validate";

/** Error codes of `capture_settings_set`; they must match `capture_window.rs`. */
export const CAPTURE_ERROR_CODES = ["empty", "invalid", "modifier", "conflict"] as const;
export type CaptureErrorCode = (typeof CAPTURE_ERROR_CODES)[number];

/** `enabled` is true only while the shortcut is registered system-wide. */
export interface CaptureStatus {
  enabled: boolean;
  shortcut: string;
  error: CaptureErrorCode | null;
}

export interface CaptureSettingsRequest {
  enabled: boolean;
  shortcut: string;
}

export interface CaptureSettingsApi {
  get(): Promise<CaptureStatus>;
  set(request: CaptureSettingsRequest): Promise<CaptureStatus>;
}

export function parseCaptureStatus(value: unknown): CaptureStatus {
  const row = asObject(value, "capture status");
  return {
    enabled: asBoolean(row.enabled, "capture status.enabled"),
    shortcut: asString(row.shortcut, "capture status.shortcut"),
    error: asOptionalEnum(row.error, CAPTURE_ERROR_CODES, "capture status.error") ?? null,
  };
}

export const captureSettingsApi: CaptureSettingsApi = {
  get: async () => parseCaptureStatus(await tauriInvoke<unknown>("capture_settings_get")),
  set: async (settings) =>
    parseCaptureStatus(await tauriInvoke<unknown>("capture_settings_set", { settings })),
};
