import { describe, expect, it } from "vitest";
import {
  LOCALE_STORAGE_KEY,
  detectLocale,
  normalizeLocale,
  persistLocale,
  translate,
} from "./index";
import { en } from "./messages/en";
import { ru } from "./messages/ru";
import { zh } from "./messages/zh";

describe("i18n", () => {
  it("keeps every locale in sync with the English keys", () => {
    const expected = Object.keys(en).sort();
    expect(Object.keys(ru).sort()).toEqual(expected);
    expect(Object.keys(zh).sort()).toEqual(expected);
  });

  it("keeps placeholders in sync across locales", () => {
    const placeholders = (template: string): string[] =>
      [...template.matchAll(/\{(\w+)\}/g)]
        .map((match) => match[1])
        .sort();

    for (const key of Object.keys(en) as Array<keyof typeof en>) {
      const expected = placeholders(en[key]);
      expect(placeholders(ru[key]), `ru ${key}`).toEqual(expected);
      expect(placeholders(zh[key]), `zh ${key}`).toEqual(expected);
    }
  });

  it("has no untranslated English values outside the technical terms", () => {
    // Values that stay identical on purpose: brand, unit-like labels, protocol
    // names and the keyboard shortcut are not translated.
    const intentional = new Set([
      "LV24 Brain",
      "PID",
      "—",
      "@every 1h",
      "Ctrl+K",
      "OAuth",
      "OAuth PKCE",
      "OAuth device flow",
    ]);
    const latinWord = /\p{Script=Latin}{3,}/u;
    const untranslated: string[] = [];

    for (const key of Object.keys(en) as Array<keyof typeof en>) {
      const source = en[key];
      // Placeholder names are not prose: "{titles}: {error}" needs no translation.
      const prose = source.replace(/\{\w+\}/g, "");
      if (!latinWord.test(prose) || intentional.has(source)) {
        continue;
      }
      for (const [locale, dictionary] of [
        ["ru", ru],
        ["zh", zh],
      ] as const) {
        if (dictionary[key] === source) {
          untranslated.push(`${locale} ${key}: ${source}`);
        }
      }
    }

    expect(untranslated).toEqual([]);
  });

  it("interpolates parameters", () => {
    expect(
      translate("en", "hero.engineOnPort", { version: "0.12.0", port: 49152 }),
    ).toBe("Engine 0.12.0 on port 49152");
    expect(translate("ru", "notices.syncQueued", { queued: 2, total: 5 })).toBe(
      "В очередь поставлено 2 из 5 подключений.",
    );
    expect(translate("zh", "connections.count", { count: 3 })).toBe(
      "已配置 3 个",
    );
  });

  it("normalizes language tags and prefers the stored locale", () => {
    expect(normalizeLocale("ru-RU")).toBe("ru");
    expect(normalizeLocale("zh-Hans-CN")).toBe("zh");
    expect(normalizeLocale("en_US")).toBe("en");
    expect(normalizeLocale("de-DE")).toBeNull();

    const storage = new Map<string, string>();
    const adapter = {
      getItem: (key: string) => storage.get(key) ?? null,
      setItem: (key: string, value: string) => {
        storage.set(key, value);
      },
    };
    persistLocale("zh", adapter);
    expect(storage.get(LOCALE_STORAGE_KEY)).toBe("zh");
    expect(detectLocale(adapter, "ru-RU")).toBe("zh");
    expect(detectLocale(null, "ru-RU")).toBe("ru");
    expect(detectLocale(null, "fr-FR")).toBe("en");
  });
});

describe("i18n final review wording", () => {
  it("uses feminine agreement for a snoozed idea and no double colon in ru", () => {
    expect(ru["ideas.snooze.done"]).toMatch(/отложена/);
    expect(ru["ideas.review.batchPartial"]).not.toMatch(/:[^:]*\{failed\}:/);
  });

  it("calls the human author 本人 in zh", () => {
    expect(zh["notes.author.human"]).toBe("本人");
  });

  it("has a toolbar label distinct from the editor label", () => {
    for (const messages of [en, ru, zh]) {
      expect(messages["notes.toolbar"]).toBeTruthy();
      expect(messages["notes.toolbar"]).not.toBe(messages["notes.editor"]);
    }
  });
});
