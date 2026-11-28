import { ideaCreateBody } from "@/entities/ideas/api/ideasApi";
import type { IdeaCreateInput } from "@/entities/ideas";
import { apiClient, toApiError } from "@/shared/api/client";
import type { components } from "@/shared/api/generated/schema";
import { tauriInvoke } from "@/shared/api/tauri";

type IdeaCreateBody = components["schemas"]["IdeaCreate"];

/** One `POST /v1/ideas`; the shape openapi-fetch returns. */
export type IdeaPoster = (
  body: IdeaCreateBody,
) => Promise<{ error?: unknown; response: Response }>;

/**
 * Creates the idea and treats any 2xx as saved without parsing the body: the
 * window only needs "it was stored", and a parse failure reported as "Not
 * saved" would invite a retry that duplicates the idea.
 */
export async function postCapturedIdea(
  input: IdeaCreateInput,
  post: IdeaPoster,
): Promise<void> {
  const { error, response } = await post({
    ...ideaCreateBody(input),
    parse_due: input.parseDue === true,
  });
  if (error !== undefined || !response.ok) {
    throw toApiError(response, error);
  }
}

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
  create: (input) =>
    postCapturedIdea(input, (body) => apiClient.POST("/v1/ideas", { body })),
  invoke: (command) => tauriInvoke<void>(command),
});
