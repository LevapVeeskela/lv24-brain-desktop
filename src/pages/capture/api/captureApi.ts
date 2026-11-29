import { ideaCreateBody, type IdeaCreateInput } from "@/entities/ideas";
import type { Client } from "openapi-fetch";
import { apiClient, toApiError } from "@/shared/api/client";
import type { components, paths } from "@/shared/api/generated/schema";
import { tauriInvoke } from "@/shared/api/tauri";

type IdeaCreateBody = components["schemas"]["IdeaCreate"];

/** One `POST /v1/ideas`; the shape openapi-fetch returns. */
type IdeaPoster = (
  body: IdeaCreateBody,
) => Promise<{ error?: unknown; response: Response }>;

/**
 * The only poster: `POST /v1/ideas` with the success body read as text and
 * never parsed (`parseAs: "text"`). openapi-fetch would otherwise call
 * `response.json()` and reject on an empty or malformed 2xx body, which the UI
 * would show as "Not saved" and a retry would duplicate. Error bodies are
 * still JSON-parsed by openapi-fetch, so `toApiError` keeps the message.
 * Module-private on purpose: no caller can pass a poster without it.
 */
function createIdeaPoster(client: Client<paths>): IdeaPoster {
  return (body) => client.POST("/v1/ideas", { body, parseAs: "text" });
}

/**
 * Creates the idea and treats any 2xx as saved without parsing the body: the
 * window only needs "it was stored", and a parse failure reported as "Not
 * saved" would invite a retry that duplicates the idea.
 */
async function postCapturedIdea(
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
    postCapturedIdea(input, createIdeaPoster(apiClient)),
  invoke: (command) => tauriInvoke<void>(command),
});
