import { readdirSync, readFileSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

/**
 * Zero-dependency stand-in for ESLint `no-restricted-imports` (the repo has no
 * linter): widgets, features, entities and shared must never import a page.
 * Runs inside `npm run check` through vitest.
 */
const SRC = fileURLToPath(new URL("..", import.meta.url));
const LOWER_LAYERS = ["widgets", "features", "entities", "shared"] as const;
const SOURCE_FILE = /\.(ts|tsx)$/;
const PAGE_IMPORT =
  /(?:from\s+|import\s*\(\s*|import\s+)["'](?:@\/pages(?:\/|["'])|(?:\.\.\/)+pages\/)/;

/**
 * Known violations outside the owning task's scope. Each entry is a test-only
 * import and must be removed when the file is next touched; never add a
 * production file here.
 */
const KNOWN_VIOLATIONS = new Set<string>(["widgets/app-rail/ui/AppRail.test.tsx"]);

function filesUnder(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return filesUnder(path);
    return SOURCE_FILE.test(entry.name) ? [path] : [];
  });
}

function violations(): string[] {
  return LOWER_LAYERS.flatMap((layer) => filesUnder(join(SRC, layer)))
    .map((path) => ({
      file: relative(SRC, path).split(sep).join("/"),
      lines: readFileSync(path, "utf8").split(/\r?\n/),
    }))
    .flatMap(({ file, lines }) =>
      lines
        .map((line, index) => ({ line, index }))
        .filter(({ line }) => PAGE_IMPORT.test(line))
        .map(({ index }) => `${file}:${index + 1}`),
    );
}

describe("FSD import boundaries (no-restricted-imports)", () => {
  it("never imports @/pages/* from widgets, features, entities or shared", () => {
    const found = violations().filter(
      (location) => !KNOWN_VIOLATIONS.has(location.replace(/:\d+$/, "")),
    );
    expect(found).toEqual([]);
  });

  it("keeps the known-violation list honest", () => {
    const files = new Set(violations().map((location) => location.replace(/:\d+$/, "")));
    expect([...KNOWN_VIOLATIONS].filter((file) => !files.has(file))).toEqual([]);
  });
});

/** `@/entities/ideas/...` from outside the slice: the index is its public API. */
const IDEAS_DEEP_IMPORT = /["']@\/entities\/ideas\//;

describe("entities/ideas public API", () => {
  it("is imported only through its index outside the slice", () => {
    const found = filesUnder(SRC)
      .map((path) => relative(SRC, path).split(sep).join("/"))
      .filter((file) => !file.startsWith("entities/ideas/"))
      .filter((file) => IDEAS_DEEP_IMPORT.test(readFileSync(join(SRC, file), "utf8")));
    expect(found).toEqual([]);
  });
});
