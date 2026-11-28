import { ideasApi } from "@/entities/ideas/api/ideasApi";
import type { IdeaCreateInput } from "@/entities/ideas";
import { tauriInvoke } from "@/shared/api/tauri";

/**
 * What the capture window may do: create one idea (the `capture` route guard
 * allows only `POST /v1/ideas`) and hide itself.
 */
export interface CaptureApi {
  create(title: string): Promise<void>;
  hide(): Promise<void>;
}

export interface CaptureApiDeps {
  create: (input: IdeaCreateInput) => Promise<unknown>;
  invoke: (command: string) => Promise<unknown>;
}

export function createCaptureApi({ create, invoke }: CaptureApiDeps): CaptureApi {
  return {
    create: async (title) => {
      // The engine parses a trailing date phrase; the desktop never does.
      await create({ title, parseDue: true, source: { type: "desktop" } });
    },
    hide: async () => {
      await invoke("capture_window_hide");
    },
  };
}

export const captureApi: CaptureApi = createCaptureApi({
  create: (input) => ideasApi.create(input),
  invoke: (command) => tauriInvoke<void>(command),
});
