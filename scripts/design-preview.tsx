/**
 * Development-only visual QA fixture. This file is never imported by src/main.
 * Use /scripts/design-preview.html?locale=ru&state=normal#/connections
 * Locales: en | ru | zh. Routes include #/ideas and #/ (Ideas today card).
 * States: normal | empty | error | loading. All records are fictional.
 * @tauri-apps/api/mocks intercepts IPC and events; no engine/network is used.
 * Notes window (1.9 task 19): add `window=notes`, optionally `ctx=idea:<id>` or
 * `ctx=memo:<id>` and `notes=conflict|personal|problem`, e.g.
 * /scripts/design-preview.html?window=notes&locale=ru&ctx=idea:idea-fixture-long-title-01jcs0000000000000000000
 * Quick capture (1.9 task 21): `window=capture`, optionally `capture=fail`
 * (the POST fails) or `capture=conflict` (Settings reports a taken shortcut).
 * Inbox idea proposal (1.9 task 23): #/inbox shows a fictional agent idea
 * proposal; add `inbox=detail` to hide the queue and show its detail.
 * Reminder actions (1.9 task 22): `reminders=fallback` shows the in-app
 * fallback banners (a timed and an all-day idea); `reminders=hidden` does the
 * same with hideTitles on. Done opens #/ideas?focus=<id>&confirm=done.
 * Weekly review (1.9 task 24): `review=normal` adds stale, undated and
 * long-parked someday ideas for the Review tab of #/ideas; `review=empty`
 * answers an empty review; `review=partial` fails every write to one stale
 * idea so a bulk apply reports "Updated n of m".
 */
import ReactDOM from "react-dom/client";
import { emit } from "@tauri-apps/api/event";
import { mockIPC, mockWindows } from "@tauri-apps/api/mocks";
import type { Connection, Run } from "../src/entities/connection/model/types";
import type { ShellStatus } from "../src/entities/engine/model/types";
import type { ProviderDescriptor } from "../src/entities/provider/model/types";
import type { Idea, IdeaFilter, IdeaStatus } from "../src/entities/ideas";
import { createFakeIdeasSource, FAKE_IDEA_PROBLEMS, fakeIdeas } from "../src/pages/ideas/api/fakeIdeas";
import { MemoConflictError, type Memo, type MemoFilter, type MemoStatus } from "../src/entities/memo";
import { LocalApiError } from "../src/shared/api/client";
import { createFakeMemosSource, memoFixture } from "../src/pages/notes/api/fakeMemos";
import { App } from "../src/app/App";
import "../src/app/styles/global.css";

if (!import.meta.env.DEV || !["localhost", "127.0.0.1", "[::1]"].includes(location.hostname)) {
  throw new Error("Design fixtures are restricted to a local development server.");
}

const query = new URLSearchParams(location.search);
const requestedLocale = query.get("locale");
const locale = requestedLocale === "ru" || requestedLocale === "zh" ? requestedLocale : "en";
const requestedWindow = query.get("window");
const windowLabel = requestedWindow === "notes" || requestedWindow === "capture" ? requestedWindow : "main";
const captureScenario = query.get("capture");
let captureStatus = { enabled: false, shortcut: "Ctrl+Alt+Space", error: captureScenario === "conflict" ? "conflict" : null };
const notesScenario = query.get("notes");
let pendingNotesContext: string | null = query.get("ctx");
let notesOnTop = false;
const requestedState = query.get("state");
const state = requestedState === "empty" || requestedState === "error" || requestedState === "loading"
  ? requestedState
  : "normal";
localStorage.setItem("lv24.locale", locale);
document.documentElement.lang = locale;
document.body.dataset.fixtureState = state;
document.body.dataset.fixtureLocale = locale;

const shell: ShellStatus = {
  engine: {
    phase: "running",
    running: true,
    owned: true,
    pid: 12024,
    port: 41234,
    version: "0.13.1",
    startedAt: "2026-11-10T08:00:00Z",
    dataDir: "C:\\Example\\Brain\\data",
    configPath: "C:\\Example\\Brain\\brain.yaml",
    engineBin: "C:\\Example\\Brain\\brain.exe",
    engineSource: "bundled",
    updateChannel: "stable",
    restarts: 0,
  },
  paused: false,
  updating: false,
  autostart: { enabled: true, supported: true },
  desktopVersion: "1.0.1",
  deepLinkScheme: "lv24brain",
  logDir: "C:\\Example\\Brain\\logs",
  machine: "EXAMPLE-PC",
  previousSessionUnclean: false,
  sessionDiagnosticsAvailable: false,
};

const seedConnections: Connection[] = [
  { id: "github-team", provider: "github", backend: "native", account: "example-team", projects: ["atlas"], schedule: "@hourly", publish: "local-only", settings: { repositories: "example-team/atlas", streams: "issues,pulls" } },
  { id: "github-design", provider: "github", backend: "native", account: "example-design", projects: ["design"], schedule: "@daily", publish: "local-only", settings: { repositories: "example-design/system" } },
  { id: "gitlab-platform", provider: "gitlab", backend: "native", account: "example-platform", projects: ["platform"], schedule: "@hourly", publish: "shared" },
  { id: "local-notes", provider: "file", backend: "native", projects: ["atlas"], schedule: "manual", publish: "local-only", settings: { path: "C:\\Example\\Notes" } },
  { id: "github-mobile", provider: "github", backend: "native", account: "example-mobile", projects: ["mobile"], schedule: "@daily", publish: "local-only" },
  { id: "gitlab-infra", provider: "gitlab", backend: "native", account: "example-infra", projects: ["platform"], schedule: "@hourly", publish: "local-only" },
  { id: "research-notes", provider: "file", backend: "native", projects: ["design"], schedule: "manual", publish: "local-only", settings: { path: "C:\\Example\\Research" } },
  { id: "github-docs", provider: "github", backend: "native", account: "example-docs", projects: ["atlas"], schedule: "@daily", publish: "shared" },
  { id: "archive", provider: "file", backend: "native", schedule: "manual", publish: "local-only", settings: { path: "C:\\Example\\Archive" } },
  { id: "github-new", provider: "github", backend: "native", account: "example-new", projects: ["mobile"], schedule: "manual", publish: "local-only" },
];
let connections = state === "empty" ? [] : structuredClone(seedConnections);

const statuses = ["success", "failed", "partial", "running", "success", "success", "partial", "success"] as const;
const runs: Run[] = state === "empty" ? [] : statuses.map((status, index) => ({
  id: `${seedConnections[index].id}-20261110-${index + 1}`,
  connectionId: seedConnections[index].id,
  source: seedConnections[index].provider,
  status,
  startedAt: `2026-11-10T09:${String(45 - index * 4).padStart(2, "0")}:00Z`,
  finishedAt: status === "running" ? undefined : `2026-11-10T09:${String(46 - index * 4).padStart(2, "0")}:08Z`,
  counts: { seen: 42 + index * 7, indexed: status === "failed" ? 0 : 12 + index },
  stats: { seen: 42 + index * 7, upserted: status === "failed" ? 0 : 12 + index, unchanged: 30, deleted: 0, skipped: status === "partial" ? 3 : 0, batches: 2 },
}));

const projects = state === "empty" ? [] : [
  { id: "personal", name: locale === "ru" ? "Личное" : locale === "zh" ? "个人" : "Personal" },
  { id: "lv24-brain", name: "LV24 Brain" },
  { id: "lv24-brain-desktop", name: "LV24 Brain Desktop" },
  { id: "atlas", name: locale === "ru" ? "Атлас — инженерная база знаний" : "Atlas — engineering knowledge" },
  { id: "design", name: locale === "ru" ? "Дизайн-система" : "Design system" },
  { id: "platform", name: locale === "ru" ? "Платформа и инфраструктура" : "Platform & infrastructure" },
  { id: "mobile", name: locale === "ru" ? "Мобильное приложение" : "Mobile application" },
];

const providers: ProviderDescriptor[] = [
  {
    provider: "github", displayName: "GitHub", defaultPublish: "local-only",
    capabilities: { backfill: true, incremental: true, deletes: true, actions: false, authModes: ["token", "oauth-device"] },
    configFields: [
      { key: "repositories", label: locale === "ru" ? "Репозитории" : "Repositories", required: true, secret: false, help: "example-team/atlas" },
      { key: "token", label: locale === "ru" ? "Токен доступа" : "Access token", required: true, secret: true },
    ], backends: ["native"], streams: ["issues", "pulls", "discussions"],
  },
  {
    provider: "gitlab", displayName: "GitLab", defaultPublish: "local-only",
    capabilities: { backfill: true, incremental: true, deletes: true, actions: false, authModes: ["token", "oauth-pkce"] },
    configFields: [{ key: "token", label: locale === "ru" ? "Токен доступа" : "Access token", required: true, secret: true }],
    backends: ["native"], streams: ["issues", "merge_requests"],
  },
  {
    provider: "file", displayName: locale === "ru" ? "Локальные файлы" : "Local files", defaultPublish: "local-only",
    capabilities: { backfill: true, incremental: true, deletes: false, actions: false, authModes: ["none"] },
    configFields: [{ key: "path", label: locale === "ru" ? "Путь к папке" : "Folder path", required: true, secret: false, help: "C:\\Example\\Notes" }],
    backends: ["native"], streams: ["files"],
  },
];

// Names only. There are deliberately no credential values in this fixture.
const secretNames = state === "empty" ? [] : ["CONN_GITHUB_TEAM_OAUTH", "CONN_GITHUB_TEAM_OAUTHMETA", "CONN_GITHUB_DESIGN_TOKEN", "CONN_GITLAB_PLATFORM_TOKEN"];
const failure = locale === "ru"
  ? "Демонстрационная ошибка: источник временно недоступен. Повторите попытку."
  : "Fixture error: the source is temporarily unavailable. Try again.";

// Ideas: the shared 1.8 fixtures plus edge cases for the 1.9 density pass
// (someday with a past date, a high-priority row, a done idea with a
// completion note and a long title).
const ideasNow = new Date();
function dayKey(offset: number): string {
  const day = new Date(ideasNow.getFullYear(), ideasNow.getMonth(), ideasNow.getDate() + offset);
  return `${day.getFullYear()}-${String(day.getMonth() + 1).padStart(2, "0")}-${String(day.getDate()).padStart(2, "0")}`;
}
const ideaStamp = new Date(ideasNow.getTime() - 3 * 86_400_000).toISOString();
const extraIdeas: Idea[] = [
  {
    id: "idea-fixture-someday-past-01jcs0000000000000000000", projectId: "personal",
    title: locale === "zh" ? "以后再整理相册" : locale === "ru" ? "Когда-нибудь разобрать фотоархив" : "Sort the photo archive some day",
    status: "someday", priority: "normal", dueDate: dayKey(-5), tags: [], body: "",
    source: { type: "manual" }, createdAt: ideaStamp, updatedAt: ideaStamp,
  },
  {
    id: "idea-fixture-long-title-01jcs0000000000000000000", projectId: "lv24-brain-desktop",
    title: locale === "zh"
      ? "检查在 200% 缩放和窄窗口下想法列表、日历和抽屉的布局是否仍然可读且不会出现横向滚动条"
      : locale === "ru"
        ? "Проверить, что список идей, календарь и карточка остаются читаемыми при масштабе 200 % и узком окне без горизонтальной прокрутки"
        : "Check that the ideas list, calendar and drawer stay readable at 200% zoom and in a narrow window without horizontal scrolling",
    status: "open", priority: "high", dueDate: dayKey(3), tags: ["a11y"], body: "",
    source: { type: "desktop" }, createdAt: ideaStamp, updatedAt: ideaStamp,
  },
  {
    // Timed earlier today (one hour ago): overdue wording, Overdue group.
    id: "idea-fixture-timed-earlier-01jcs0000000000000000000", projectId: "lv24-brain",
    title: locale === "zh" ? "回复评审意见" : locale === "ru" ? "Ответить на ревью" : "Reply to the review",
    status: "open", priority: "normal", dueAt: new Date(ideasNow.getTime() - 3_600_000).toISOString(),
    tags: [], body: "", source: { type: "manual" }, createdAt: ideaStamp, updatedAt: ideaStamp,
  },
  {
    id: "idea-fixture-done-note-01jcs0000000000000000000", projectId: "lv24-brain",
    title: locale === "zh" ? "发布 1.8 版本说明" : locale === "ru" ? "Опубликовать заметки к релизу 1.8" : "Publish the 1.8 release notes",
    status: "done", priority: "normal", tags: [], body: "",
    completionNote: locale === "ru" ? "Опубликовано на сайте документации." : "Published on the docs site.",
    completedAt: ideaStamp, source: { type: "manual" }, createdAt: ideaStamp, updatedAt: ideaStamp,
  },
];
// A crowded day for the calendar `+N` control (1.9 task 16).
const crowdedTitles = locale === "zh"
  ? ["买牛奶", "预约理发", "备份笔记本"]
  : locale === "ru"
    ? ["Купить молоко", "Записаться в барбершоп", "Сделать бэкап ноутбука"]
    : ["Buy milk", "Book a haircut", "Back up the laptop"];
crowdedTitles.forEach((title, index) => {
  extraIdeas.push({
    id: `idea-fixture-crowded-${index}-01jcs000000000000000000`, projectId: "personal",
    title, status: "open", priority: "normal", dueDate: dayKey(2), tags: [], body: "",
    source: { type: "manual" }, createdAt: ideaStamp, updatedAt: ideaStamp,
  });
});
// Weekly review (1.9 task 24): rows for the stale, undated and old-someday
// sections. Only added with `review=…` so other screenshots keep their lists.
const reviewScenario = query.get("review");
const REVIEW_FAIL_ID = "idea-fixture-review-stale-b-01jcs000000000000000000";
const daysAgo = (days: number) => new Date(ideasNow.getTime() - days * 86_400_000).toISOString();
function pick(en: string, ru: string, zh: string): string {
  return locale === "zh" ? zh : locale === "ru" ? ru : en;
}
if (reviewScenario !== null && reviewScenario !== "empty") {
  const row = (slug: string, title: string, fields: Partial<Idea>, updatedDaysAgo: number): Idea => ({
    id: `idea-fixture-review-${slug}-01jcs000000000000000000`, projectId: "lv24-brain", title,
    status: "open", priority: "normal", tags: [], body: "", source: { type: "manual" },
    createdAt: daysAgo(updatedDaysAgo + 5), updatedAt: daysAgo(updatedDaysAgo), ...fields,
  });
  extraIdeas.push(
    row("stale-a", pick("Try the new parser", "Попробовать новый парсер", "试用新的解析器"), { dueDate: dayKey(6) }, 21),
    row("stale-b", pick("Renew the TLS certificate", "Продлить TLS-сертификат", "续订 TLS 证书"),
      { status: "doing", dueAt: new Date(ideasNow.getTime() + 4 * 86_400_000).toISOString(), projectId: "lv24" }, 16),
    row("undated-a", pick("Write the onboarding checklist", "Написать чек-лист онбординга", "编写入职检查清单"), {}, 2),
    row("undated-b", pick("Ask about the shared calendar", "Спросить про общий календарь", "询问共享日历的事"), { projectId: "personal" }, 1),
    row("someday-a", pick("Learn async Rust", "Изучить async в Rust", "学习 Rust 异步"), { status: "someday", projectId: "personal" }, 45),
    row("someday-b", pick("Port the widget to the phone", "Перенести виджет на телефон", "把小组件移植到手机"),
      { status: "someday", dueDate: dayKey(20) }, 62),
  );
}
const fixtureIdeas = state === "empty" ? [] : [...fakeIdeas(ideasNow), ...extraIdeas];
const ideasSource = createFakeIdeasSource({
  now: () => new Date(),
  ideas: fixtureIdeas,
  problems: state === "empty" ? [] : FAKE_IDEA_PROBLEMS,
});

/** camelCase entity back to the snake_case wire row that `parseIdea` reads. */
function ideaWire(idea: Idea) {
  return {
    id: idea.id, project_id: idea.projectId, title: idea.title, status: idea.status,
    priority: idea.priority, due_at: idea.dueAt, due_date: idea.dueDate,
    remind_before_minutes: idea.remindBeforeMinutes, tags: idea.tags, body: idea.body,
    source: idea.source, completed_at: idea.completedAt, completion_note: idea.completionNote,
    created_at: idea.createdAt, updated_at: idea.updatedAt,
  };
}

function ideaFilter(search: URLSearchParams): IdeaFilter {
  const statuses = search.get("status")?.split(",").filter(Boolean) as IdeaStatus[] | undefined;
  return {
    projectId: search.get("project") ?? undefined,
    query: search.get("q") ?? undefined,
    ...(statuses?.length ? { statuses } : {}),
  };
}

/**
 * Mock of POST /v1/ideas/{id}/snooze for the presets ("in 1h", "tomorrow",
 * "next week" = next Monday strictly after today) and YYYY-MM-DD. It keeps the
 * engine's shape rule: all-day stays all-day, timed keeps its time of day.
 * Other phrases answer 400 like the engine does for an unknown phrase.
 */
async function snoozeFixture(id: string, until: string) {
  const idea = await ideasSource.get(id);
  if (idea.status === "done" || idea.status === "dropped") {
    return response({ error: { code: "validation", message: `cannot snooze a ${idea.status} idea; reopen it first` } }, 400);
  }
  const now = new Date();
  const phrase = until.trim().toLowerCase();
  let target: Date | null = null;
  let timedTarget = false;
  if (phrase === "in 1h") {
    target = new Date(now.getTime() + 3_600_000);
    timedTarget = true;
  } else if (phrase === "tomorrow") {
    target = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1);
  } else if (phrase === "next week") {
    const ahead = ((8 - now.getDay()) % 7) || 7;
    target = new Date(now.getFullYear(), now.getMonth(), now.getDate() + ahead);
  } else if (/^\d{4}-\d{2}-\d{2}$/.test(phrase)) {
    const [year, month, day] = phrase.split("-").map(Number);
    target = new Date(year, month - 1, day);
  }
  if (!target) {
    return response({ error: { code: "validation", message: `"${until}": want today, tomorrow, YYYY-MM-DD or a phrase` } }, 400);
  }
  const key = `${target.getFullYear()}-${String(target.getMonth() + 1).padStart(2, "0")}-${String(target.getDate()).padStart(2, "0")}`;
  let patch: { dueDate?: string | null; dueAt?: string | null };
  if (idea.dueDate) {
    patch = { dueDate: key, dueAt: null };
  } else if (idea.dueAt && !timedTarget) {
    const old = new Date(idea.dueAt);
    patch = { dueAt: new Date(target.getFullYear(), target.getMonth(), target.getDate(), old.getHours(), old.getMinutes()).toISOString(), dueDate: null };
  } else {
    patch = timedTarget ? { dueAt: target.toISOString(), dueDate: null } : { dueDate: key, dueAt: null };
  }
  return response({ idea: ideaWire(await ideasSource.update(id, patch)) });
}

/**
 * Mock of GET /v1/ideas/review (§18): first matching section wins, in the
 * order overdue, stale (`stale_days`), undated, old_someday (fixed 30 days).
 */
async function reviewFixture(search: URLSearchParams) {
  const staleDays = Number(search.get("stale_days") ?? 14);
  const empty = { stale_days: staleDays, overdue: [], stale: [], undated: [], old_someday: [], problems: [] };
  if (reviewScenario === "empty") return response(empty);
  const page = await ideasSource.list({ projectId: search.get("project") ?? undefined });
  const now = Date.now();
  const today = dayKey(0);
  const age = (idea: Idea) => (now - Date.parse(idea.updatedAt || idea.createdAt)) / 86_400_000;
  const sections: Record<"overdue" | "stale" | "undated" | "old_someday", Idea[]> = {
    overdue: [], stale: [], undated: [], old_someday: [],
  };
  for (const idea of page.ideas) {
    const live = idea.status === "open" || idea.status === "doing";
    const overdue = live && (idea.dueAt ? Date.parse(idea.dueAt) < now : idea.dueDate ? idea.dueDate < today : false);
    if (overdue) sections.overdue.push(idea);
    else if (live && age(idea) >= staleDays) sections.stale.push(idea);
    else if (live && !idea.dueAt && !idea.dueDate) sections.undated.push(idea);
    else if (idea.status === "someday" && age(idea) >= 30) sections.old_someday.push(idea);
  }
  return response({
    stale_days: staleDays,
    overdue: sections.overdue.map(ideaWire),
    stale: sections.stale.map(ideaWire),
    undated: sections.undated.map(ideaWire),
    old_someday: sections.old_someday.map(ideaWire),
    problems: page.problems,
  });
}

async function ideasApi(method: string, path: string, search: URLSearchParams, rawBody: unknown) {
  const body = (typeof rawBody === "string" && rawBody ? JSON.parse(rawBody) : {}) as Record<string, unknown>;
  if (path === "/v1/ideas/review" && method === "GET") return reviewFixture(search);
  if (reviewScenario === "partial" && path.includes(REVIEW_FAIL_ID) && method !== "GET") {
    return response({ error: { code: "unavailable", message: pick("the file is locked by another writer", "файл занят другим процессом", "文件被另一个写入者锁定") } }, 503);
  }
  if (path === "/v1/ideas" && method === "GET") {
    const page = await ideasSource.list(ideaFilter(search));
    return response({ ideas: page.ideas.map(ideaWire), problems: page.problems, total: page.ideas.length });
  }
  if (path === "/v1/ideas" && method === "POST") {
    if (captureScenario === "fail") return response({ error: { code: "unavailable", message: "Fixture: the engine is unavailable" } }, 503);
    const idea = await ideasSource.create({
      title: String(body.title ?? ""), projectId: String(body.project_id ?? "personal"),
      source: { type: "desktop" },
      ...(typeof body.due_date === "string" ? { dueDate: body.due_date } : {}),
      ...(typeof body.remind_before_minutes === "number" ? { remindBeforeMinutes: body.remind_before_minutes } : {}),
    });
    return response({ idea: ideaWire(idea), project_source: "explicit" }, 201);
  }
  if (path === "/v1/ideas/brief") return response({ overdue: [], today: [], week: [], open_count: 0 });
  if (path === "/v1/ideas/ical") return { status: 200, contentType: "text/calendar", body: "BEGIN:VCALENDAR\r\nEND:VCALENDAR\r\n" };
  const snoozeMatch = path.match(/^\/v1\/ideas\/([^/]+)\/snooze$/);
  if (snoozeMatch && method === "POST") return snoozeFixture(decodeURIComponent(snoozeMatch[1]), String(body.until ?? ""));
  const match = path.match(/^\/v1\/ideas\/([^/]+)(\/restore)?$/);
  if (!match) return null;
  const id = decodeURIComponent(match[1]);
  if (match[2]) return response({ idea: ideaWire(await ideasSource.restore(id)) });
  if (method === "GET") return response({ idea: ideaWire(await ideasSource.get(id)) });
  if (method === "DELETE") {
    await ideasSource.trash(id);
    return response({ id, trashed: true });
  }
  if (method === "PATCH") {
    const status = typeof body.status === "string" ? (body.status as IdeaStatus) : undefined;
    const idea = await ideasSource.update(id, {
      ...(status ? { status } : {}),
      ...(typeof body.title === "string" ? { title: body.title } : {}),
      ...(typeof body.completion_note === "string" ? { completionNote: body.completion_note } : {}),
      // Calendar reschedule and drawer due/reminder edits.
      ...("due_date" in body ? { dueDate: typeof body.due_date === "string" ? body.due_date : null } : {}),
      ...("due_at" in body ? { dueAt: typeof body.due_at === "string" ? body.due_at : null } : {}),
      ...("remind_before_minutes" in body
        ? { remindBeforeMinutes: typeof body.remind_before_minutes === "number" ? body.remind_before_minutes : null }
        : {}),
    });
    return response({ idea: ideaWire(idea) });
  }
  return null;
}

// Notes (1.9 task 19): fictional memos, two anchored to the long-title idea.
const NOTES_IDEA = "idea-fixture-long-title-01jcs0000000000000000000";
const memoAt = (minutesAgo: number) => new Date(ideasNow.getTime() - minutesAgo * 60_000).toISOString();
const notesText = locale === "zh"
  ? { pricing: "定价思路", pricingBody: "# 定价思路\n\n- 个人版免费\n- 团队版按席位\n\n```\n价格 = 席位 × 5\n```", release: "1.9 发布清单", releaseBody: "检查窗口缩放，然后更新文档站点。", reading: "阅读清单", readingBody: "关于本地优先软件的文章。", theirs: "另一个代理在此期间修改了这条笔记。" }
  : locale === "ru"
    ? { pricing: "Мысли о ценах", pricingBody: "# Мысли о ценах\n\n- Личный тариф бесплатно\n- Командный по местам\n\n```\nцена = места × 5\n```", release: "Чек-лист релиза 1.9", releaseBody: "Проверить масштаб окна, затем обновить сайт документации.", reading: "Что почитать", readingBody: "Статьи о local-first приложениях.", theirs: "Другой агент тем временем изменил эту заметку." }
    : { pricing: "Pricing thoughts", pricingBody: "# Pricing thoughts\n\n- Personal tier free\n- Team tier per seat\n\n```\nprice = seats × 5\n```", release: "Release checklist for 1.9", releaseBody: "Check the window zoom, then update the docs site.", reading: "Reading list", readingBody: "Articles about local-first software.", theirs: "Another agent changed this note in the meantime." };
const seedMemos: Memo[] = state === "empty" ? [] : [
  memoFixture({ id: "memo-fixture-pricing-01jcs0000000000000000000", projectId: "lv24-brain-desktop", effectiveTitle: notesText.pricing, body: notesText.pricingBody, pinned: true, links: { ideaId: NOTES_IDEA, recordId: "" }, createdAt: memoAt(600), updatedAt: memoAt(5) }),
  memoFixture({ id: "memo-fixture-release-01jcs0000000000000000000", projectId: "lv24-brain-desktop", title: notesText.release, effectiveTitle: notesText.release, body: notesText.releaseBody, author: "agent", harness: "opencode", source: "mcp", updatedBy: "agent", links: { ideaId: NOTES_IDEA, recordId: "" }, createdAt: memoAt(900), updatedAt: memoAt(90) }),
  memoFixture({ id: "memo-fixture-reading-01jcs0000000000000000000", projectId: "personal", effectiveTitle: notesText.reading, body: notesText.readingBody, source: "cli", createdAt: memoAt(4000), updatedAt: memoAt(3000) }),
];
const memosSource = createFakeMemosSource({
  now: () => new Date(),
  memos: seedMemos,
  projects: notesScenario === "personal" ? [] : ["personal", "lv24-brain", "lv24-brain-desktop"],
  problems: notesScenario === "problem" ? [{ path: "projects/personal/memos/memo-2026-11-20-broken.md", reason: "git conflict markers" }] : [],
});
let notesConflictArmed = notesScenario === "conflict";

function memoWire(memo: Memo) {
  return {
    id: memo.id, project_id: memo.projectId, title: memo.title, effective_title: memo.effectiveTitle,
    body: memo.body, author: memo.author, harness: memo.harness, source: memo.source,
    links: { idea: memo.links.ideaId, record: memo.links.recordId }, pinned: memo.pinned,
    created_at: memo.createdAt, updated_at: memo.updatedAt, updated_by: memo.updatedBy, path: memo.path,
  };
}

function memoFailure(cause: unknown) {
  if (cause instanceof MemoConflictError) {
    return response({ error: { code: "conflict", message: cause.message, current_revision: cause.currentRevision, memo: cause.current ? memoWire(cause.current) : undefined } }, 409);
  }
  if (cause instanceof LocalApiError) return response({ error: { code: cause.code, message: cause.message } }, cause.status);
  throw cause;
}

/** Mock of `/v1/memos*` over the in-memory memo source. */
async function memosApi(method: string, path: string, search: URLSearchParams, rawBody: unknown) {
  const body = (typeof rawBody === "string" && rawBody ? JSON.parse(rawBody) : {}) as Record<string, unknown>;
  try {
    if (path === "/v1/memos" && method === "GET") {
      const pinned = search.get("pinned");
      const filter: MemoFilter = {
        projectId: search.get("project") ?? undefined, ideaId: search.get("idea") ?? undefined,
        recordId: search.get("record") ?? undefined, query: search.get("q") ?? undefined,
        status: (search.get("status") as MemoStatus | null) ?? undefined,
        ...(pinned ? { pinned: pinned === "true" } : {}),
      };
      const page = await memosSource.list(filter);
      return response({ items: page.items.map(memoWire), total: page.total, problems: page.problems });
    }
    if (path === "/v1/memos" && method === "POST") {
      const memo = await memosSource.create({
        body: String(body.body ?? ""), title: typeof body.title === "string" ? body.title : undefined,
        projectId: typeof body.project_id === "string" ? body.project_id : undefined,
        ideaId: typeof body.idea_id === "string" ? body.idea_id : undefined,
        recordId: typeof body.record_id === "string" ? body.record_id : undefined,
        createPersonal: body.create_personal === true,
      });
      return response({ memo: memoWire(memo) }, 201);
    }
    const match = path.match(/^\/v1\/memos\/([^/]+)(\/restore)?$/);
    if (!match) return null;
    const id = decodeURIComponent(match[1]);
    if (match[2]) return response({ memo: memoWire(await memosSource.restore(id)) });
    if (method === "GET") return response({ memo: memoWire(await memosSource.get(id)) });
    if (method === "DELETE") {
      await memosSource.trash(id);
      return { status: 204, contentType: "application/json", body: "" };
    }
    if (method === "PATCH") {
      if (notesConflictArmed && typeof body.body === "string") {
        notesConflictArmed = false;
        memosSource.touch(id, notesText.theirs);
      }
      const memo = await memosSource.update(id, {
        expectedUpdatedAt: String(body.expected_updated_at ?? ""),
        ...(typeof body.title === "string" ? { title: body.title } : {}),
        ...(typeof body.body === "string" ? { body: body.body } : {}),
        ...(typeof body.pinned === "boolean" ? { pinned: body.pinned } : {}),
      });
      return response({ memo: memoWire(memo) });
    }
  } catch (cause) {
    return memoFailure(cause);
  }
  return null;
}

const remindersScenario = query.get("reminders");
const hideReminderTitles = remindersScenario === "hidden";
const reminderStatus = {
  settings: { remindersEnabled: true, defaultLeadMinutes: 10, quietHoursStart: "22:00", quietHoursEnd: "08:00", hideTitles: hideReminderTitles, notifySound: true },
  permission: remindersScenario ? "denied" : "granted",
  missed: null,
  deliveryError: null,
};

/** Fallback banners Rust would keep for refused toasts (task 22, audit #26). */
let reminderFallbacks = remindersScenario === "fallback" || hideReminderTitles
  ? ["calendar-dark-theme", "insurance"]
      .map((slug) => fixtureIdeas.find((idea) => idea.id.includes(`-${slug}-`)))
      .filter((idea): idea is Idea => Boolean(idea))
      .map((idea) => ({
        key: `${idea.id}|${idea.dueAt ?? idea.dueDate ?? ""}|due`,
        ideaId: idea.id,
        title: hideReminderTitles ? null : idea.title,
        trigger: "due",
        allDay: Boolean(idea.dueDate) && !idea.dueAt,
      }))
  : [];

/**
 * K5 (1.9 task 23): Inbox with a fictional agent idea proposal beside a digest
 * decision proposal. Mocks /v1/review and /v1/proposals (read-only; promote
 * and dismiss echo a receipt).
 */
const ideaProposalTitle = locale === "ru"
  ? "Разобрать подписки на рассылки"
  : locale === "zh"
    ? "整理订阅邮件"
    : "Review mailing list subscriptions";
const fixtureProposals = [
  {
    id: "prop-idea-fixture", project_id: "lv24-brain", kind: "idea", title: ideaProposalTitle,
    rule: "agent-propose", confidence: 0.5, status: "pending", connection_id: "agent",
    created_at: new Date(Date.now() - 3600_000).toISOString(), updated_at: new Date().toISOString(),
    source_stale: false, source_orphan: false, local_only: false,
    body: `Title:
${ideaProposalTitle}

Due:
${new Date(Date.now() + 3 * 86400_000).toISOString().slice(0, 10)}

Priority:
high

Body:
- Unsubscribe from unused lists
- Keep the release newsletter

Agent noticed 14 unread digests.`,
  },
  {
    id: "prop-decision-fixture", project_id: "lv24-brain", kind: "decision", title: "Use SQLite FTS5 for search",
    rule: "decision-keyword", confidence: 0.82, status: "pending", connection_id: "github-main",
    created_at: new Date(Date.now() - 86400_000).toISOString(), updated_at: new Date().toISOString(),
    source_stale: false, source_orphan: false, local_only: false,
    body: "Prefer FTS5 because it ships with SQLite.",
  },
];

function proposalsApi(method: string, path: string): ReturnType<typeof response> | null {
  if (path === "/v1/review" && method === "GET") {
    return response({
      project_id: "lv24-brain", project_ids: [], all_projects: false, findings: [], due_reviews: [],
      proposals: { items: fixtureProposals.map(({ body: _body, ...item }) => item), pending_count: fixtureProposals.length, snoozed_count: 0 },
      quarantined_count: 0,
    });
  }
  if (path === "/v1/proposals" && method === "GET") {
    return response({ page: 1, page_size: 200, has_more: false, items: fixtureProposals, total: fixtureProposals.length });
  }
  const action = path.match(/^\/v1\/proposals\/[^/]+\/([^/]+)\/(promote|dismiss)$/);
  if (action && method === "POST") {
    const dismissed = action[2] === "dismiss";
    return response({
      project_id: "lv24-brain", proposal_id: decodeURIComponent(action[1]),
      proposal_status: dismissed ? "dismissed" : "promoted", already: false, dismissed, dry_run: false,
      ...(dismissed ? {} : { record_kind: "idea", record_id: "idea-fixture-accepted", record_title: ideaProposalTitle }),
    });
  }
  return null;
}

function response(body: unknown, status = 200) {
  return { status, contentType: "application/json", body: JSON.stringify(body) };
}

async function waitForFixtureData(): Promise<void> {
  if (state === "loading") await new Promise<void>(() => undefined);
}

async function localApi(args: Record<string, unknown>) {
  await waitForFixtureData();
  if (state === "error") return response({ error: { code: "fixture_unavailable", message: failure } }, 503);
  const url = new URL(String(args.path), "http://fixture.invalid");
  const path = url.pathname;
  const method = String(args.method);
  if (path.startsWith("/v1/memos")) {
    const handled = await memosApi(method, path, url.searchParams, args.body);
    if (handled) return handled;
  }
  if (path === "/v1/review" || path.startsWith("/v1/proposals")) {
    const handled = proposalsApi(method, path);
    if (handled) return handled;
  }
  if (path.startsWith("/v1/ideas")) {
    const handled = await ideasApi(method, path, url.searchParams, args.body);
    if (handled) return handled;
  }
  if (path === "/v1/projects") return response(projects);
  if (path === "/v1/runs") return response(runs);
  if (path === "/v1/schedules") return response(connections.map((item) => ({ connectionId: item.id, schedule: item.schedule ?? "manual" })));
  if (path === "/v1/connections") {
    if (method === "GET") return response(connections);
    if (method === "POST") {
      const body: unknown = JSON.parse(String(args.body));
      if (typeof body === "object" && body !== null && "id" in body && "provider" in body) {
        const connection = body as Connection;
        connections.push(connection);
        return response(connection, 201);
      }
      return response({ error: { code: "fixture_invalid", message: "Invalid fixture payload" } }, 400);
    }
  }
  const match = path.match(/^\/v1\/connections\/([^/]+)(?:\/(.*))?$/);
  if (match) {
    const id = decodeURIComponent(match[1]);
    const connection = connections.find((item) => item.id === id);
    if (!connection) return response({ error: { code: "not_found", message: "Fixture connection not found" } }, 404);
    if (method === "GET") return response(connection);
    if (method === "DELETE") {
      connections = connections.filter((item) => item.id !== id);
      return response(null, 204);
    }
    if (match[2] === "run") return response({ jobId: `${id}-fixture-run` }, 202);
    return response({}, 200);
  }
  if (path.startsWith("/v1/schedules/")) return response({}, 200);
  throw new Error(`Unimplemented fixture API: ${method} ${path}`);
}

let logSequence = 0;
mockWindows(windowLabel);
mockIPC(async (command, payload) => {
  const args = (payload ?? {}) as Record<string, unknown>;
  switch (command) {
    case "shell_status": return structuredClone(shell);
    case "deep_link_take": return null;
    case "engine_start":
      shell.engine.phase = "running";
      shell.engine.running = true;
      shell.paused = false;
      return structuredClone(shell);
    case "engine_pause":
      shell.engine.phase = "paused";
      shell.engine.running = false;
      shell.paused = true;
      return structuredClone(shell);
    case "autostart_set":
      shell.autostart.enabled = Boolean(args.enabled);
      return structuredClone(shell);
    case "app_quit": return undefined;
    case "engine_providers":
      await waitForFixtureData();
      if (state === "error") throw new Error(failure);
      return state === "empty" ? [] : providers;
    case "engine_secrets":
      await waitForFixtureData();
      if (state === "error") throw new Error(failure);
      return secretNames;
    case "engine_connection_auth": return { exitCode: 0, output: "Fixture authorization completed locally; no provider was contacted." };
    case "update_check":
      await waitForFixtureData();
      if (state === "error") throw new Error(failure);
      return { available: false };
    case "update_install": throw new Error("Install is disabled in visual fixtures.");
    case "api_request": return localApi(args);
    case "run_log_open": {
      const streamId = `fixture-log-${++logSequence}`;
      // A bounded snapshot, not simulated ongoing tailing.
      window.setTimeout(() => {
        void emit("run-log", { streamId, event: "info", data: "2026-11-10 09:45:00 · Fixture snapshot · Reading configured source" });
        void emit("run-log", { streamId, event: "stdout", data: "42 records scanned, 12 indexed, 30 unchanged" });
        if (String(args.runId).includes("design")) {
          void emit("run-log", { streamId, event: "stderr", data: "Source unavailable (fictional fixture). Review authentication and retry." });
        }
        void emit("run-log-end", { streamId });
      }, 80);
      return streamId;
    }
    case "run_log_close": return undefined;
    case "ui_ready": return undefined;
    case "reminders_settings_get": return structuredClone(reminderStatus);
    case "reminders_settings_set":
      reminderStatus.settings = { ...reminderStatus.settings, ...(args.settings as object) };
      return structuredClone(reminderStatus);
    case "reminders_dismiss_digest": return undefined;
    case "reminders_fallbacks_get": return structuredClone(reminderFallbacks);
    case "reminders_fallback_dismiss":
      reminderFallbacks = reminderFallbacks.filter((entry) => entry.key !== args.key);
      return undefined;
    case "notes_window_take_context": {
      const context = pendingNotesContext;
      pendingNotesContext = null;
      return context;
    }
    case "notes_window_hide": return undefined;
    case "notes_window_set_always_on_top":
      notesOnTop = Boolean(args.on);
      return notesOnTop;
    case "plugin:window|is_always_on_top": return notesOnTop;
    case "capture_window_hide": return undefined;
    case "capture_settings_get": return structuredClone(captureStatus);
    case "capture_settings_set": {
      const request = args.settings as { enabled: boolean; shortcut: string };
      captureStatus = captureScenario === "conflict" && request.enabled
        ? { enabled: false, shortcut: request.shortcut.trim(), error: "conflict" }
        : { enabled: request.enabled, shortcut: request.shortcut.trim(), error: null };
      return structuredClone(captureStatus);
    }
    default: throw new Error(`Unimplemented fixture command: ${command}`);
  }
}, { shouldMockEvents: true });

const root = document.getElementById("root");
if (!root) throw new Error("Fixture root is missing");
// Match production effect semantics. Development StrictMode intentionally
// remounts effects and can duplicate pending mocked event subscriptions.
ReactDOM.createRoot(root).render(<App />);
// `inbox=detail` hides the queue so the idea proposal detail fits the screenshot.
if (query.get("inbox") === "detail") {
  const hideQueue = document.createElement("style");
  hideQueue.textContent = ".inbox-queue { display: none; }";
  document.head.appendChild(hideQueue);
}
