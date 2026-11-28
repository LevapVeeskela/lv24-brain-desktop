//! Per-window route allowlist for the `api_request` proxy.
//!
//! The window label comes from the Tauri IPC origin (the `WebviewWindow`
//! argument of the command), never from the request payload, so a secondary
//! window cannot claim to be `main`. The check runs after
//! [`super::path::validate_path`] and [`super::path::validate_method`] and is a
//! pure function of `(label, method, path)` so it is unit-tested directly.

use crate::error::{AppError, AppResult};
use crate::windows::{CAPTURE_WINDOW, MAIN_WINDOW, NOTES_WINDOW};

const MAX_ID_LEN: usize = 128;

/// One allowed route shape. `Lit` matches the literal segment; `Id(kind)`
/// matches exactly one record id of that kind (`idea-…`, `memo-…`). The kind
/// prefix keeps sibling literal routes such as `/v1/ideas/review`,
/// `/v1/ideas/brief` or `/v1/ideas/ical` from passing as an id.
#[derive(Clone, Copy)]
enum Segment {
    Lit(&'static str),
    Id(&'static str),
}

#[derive(Clone, Copy)]
struct Rule {
    method: &'static str,
    segments: &'static [Segment],
    /// Whether filters (`?project=…`) are accepted on this route.
    query: bool,
}

use Segment::Lit;

const IDEA_ID: Segment = Segment::Id("idea-");
const MEMO_ID: Segment = Segment::Id("memo-");

const NOTES_RULES: &[Rule] = &[
    Rule {
        method: "GET",
        segments: &[Lit("memos")],
        query: true,
    },
    Rule {
        method: "POST",
        segments: &[Lit("memos")],
        query: false,
    },
    Rule {
        method: "GET",
        segments: &[Lit("memos"), MEMO_ID],
        query: false,
    },
    Rule {
        method: "PATCH",
        segments: &[Lit("memos"), MEMO_ID],
        query: false,
    },
    Rule {
        method: "DELETE",
        segments: &[Lit("memos"), MEMO_ID],
        query: false,
    },
    Rule {
        method: "POST",
        segments: &[Lit("memos"), MEMO_ID, Lit("restore")],
        query: false,
    },
    Rule {
        method: "GET",
        segments: &[Lit("ideas"), IDEA_ID],
        query: false,
    },
    Rule {
        method: "GET",
        segments: &[Lit("projects")],
        query: true,
    },
];

const CAPTURE_RULES: &[Rule] = &[Rule {
    method: "POST",
    segments: &[Lit("ideas")],
    query: false,
}];

enum Policy {
    /// The main window keeps the full `/v1/` surface the proxy validates.
    Unrestricted,
    Allow(&'static [Rule]),
}

fn policy(label: &str) -> Option<Policy> {
    match label {
        MAIN_WINDOW => Some(Policy::Unrestricted),
        NOTES_WINDOW => Some(Policy::Allow(NOTES_RULES)),
        CAPTURE_WINDOW => Some(Policy::Allow(CAPTURE_RULES)),
        _ => None,
    }
}

/// Decides whether the window `label` may send `method path` to the engine.
/// Unknown labels are refused (fail closed). `method` must be the normalized
/// value from `validate_method`; `path` the value from `validate_path`.
pub fn authorize(label: &str, method: &str, path: &str) -> AppResult<()> {
    let denied = || {
        AppError::Message(format!(
            "window {label:?} is not allowed to call {method} on this local API route"
        ))
    };
    match policy(label).ok_or_else(denied)? {
        Policy::Unrestricted => Ok(()),
        Policy::Allow(rules) => {
            if rules.iter().any(|rule| matches_rule(rule, method, path)) {
                Ok(())
            } else {
                Err(denied())
            }
        }
    }
}

fn matches_rule(rule: &Rule, method: &str, path: &str) -> bool {
    if rule.method != method {
        return false;
    }
    let (route, query) = match path.split_once('?') {
        Some((route, query)) => (route, Some(query)),
        None => (path, None),
    };
    if let Some(query) = query {
        if !rule.query || !safe_query(query) {
            return false;
        }
    }
    let Some(rest) = route.strip_prefix("/v1/") else {
        return false;
    };
    let parts: Vec<&str> = rest.split('/').collect();
    parts.len() == rule.segments.len()
        && parts
            .iter()
            .zip(rule.segments)
            .all(|(part, segment)| match segment {
                Lit(literal) => part == literal,
                Segment::Id(prefix) => safe_id(part, prefix),
            })
}

/// A restricted window's id segment is a plain record id of one kind: the
/// kind prefix and a non-empty rest, no dots (so no `.`/`..`), no percent
/// escapes (so no encoded `/`, `?` or `.`).
fn safe_id(segment: &str, prefix: &str) -> bool {
    segment.len() > prefix.len()
        && segment.starts_with(prefix)
        && segment.len() <= MAX_ID_LEN
        && segment
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'_'))
}

/// Filters are `key=value` pairs. A restricted window may not put a path or a
/// second query into them (`/`, `?`, `%2f`, `%3f`), so nothing downstream can
/// read a smuggled route out of the query string.
fn safe_query(query: &str) -> bool {
    let lower = query.to_ascii_lowercase();
    !query.is_empty()
        && !query.contains('/')
        && !query.contains('?')
        && !lower.contains("%2f")
        && !lower.contains("%3f")
        && !lower.contains("%5c")
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::api::path::{validate_method, validate_path};

    /// The full proxy pipeline: path and method validation, then the window
    /// guard. A request must pass all three to leave the process.
    fn allowed(label: &str, method: &str, path: &str) -> bool {
        let Ok(method) = validate_method(method) else {
            return false;
        };
        let Ok(path) = validate_path(path) else {
            return false;
        };
        authorize(label, method, &path).is_ok()
    }

    #[test]
    fn api_request_from_notes_rejects_other_routes() {
        for (method, path) in [
            ("GET", "/v1/memos"),
            ("GET", "/v1/memos?project=lv24&pinned=true&q=draft"),
            ("POST", "/v1/memos"),
            ("GET", "/v1/memos/memo-2026-11-28-draft-01J8ZQ"),
            ("PATCH", "/v1/memos/memo-2026-11-28-draft-01J8ZQ"),
            ("DELETE", "/v1/memos/memo-2026-11-28-draft-01J8ZQ"),
            ("POST", "/v1/memos/memo-2026-11-28-draft-01J8ZQ/restore"),
            ("GET", "/v1/ideas/idea-2026-11-28-plan-01J8ZQ"),
            ("GET", "/v1/projects"),
            ("get", "/v1/projects"),
        ] {
            assert!(allowed("notes", method, path), "{method} {path}");
        }

        for (method, path) in [
            // Other resources.
            ("GET", "/v1/connections"),
            ("GET", "/v1/health"),
            ("POST", "/v1/connections/github-main/run"),
            ("GET", "/v1/runs?limit=50"),
            // Wrong method on an allowed shape.
            ("POST", "/v1/ideas/idea-2026-11-28-plan-01J8ZQ"),
            ("PATCH", "/v1/ideas/idea-2026-11-28-plan-01J8ZQ"),
            ("DELETE", "/v1/ideas/idea-2026-11-28-plan-01J8ZQ"),
            ("POST", "/v1/projects"),
            ("PUT", "/v1/memos/memo-2026-11-28-draft-01J8ZQ"),
            ("GET", "/v1/memos/memo-2026-11-28-draft-01J8ZQ/restore"),
            // The idea list and sub-routes stay main-only.
            ("GET", "/v1/ideas"),
            ("GET", "/v1/ideas?problems=false"),
            ("POST", "/v1/ideas"),
            ("POST", "/v1/ideas/idea-2026-11-28-plan-01J8ZQ/snooze"),
            ("GET", "/v1/ideas/review"),
            ("GET", "/v1/ideas/brief"),
            ("GET", "/v1/ideas/ical"),
            ("GET", "/v1/ideas/idea-"),
            ("GET", "/v1/ideas/memo-2026-11-28-draft-01J8ZQ"),
            ("GET", "/v1/memos/idea-2026-11-28-plan-01J8ZQ"),
            ("GET", "/v1/memos/trash"),
            // Trailing or extra segments.
            ("GET", "/v1/projects/lv24"),
            ("GET", "/v1/ideas/idea-2026-11-28-plan-01J8ZQ/extra"),
            ("GET", "/v1/memos/memo-2026-11-28-draft-01J8ZQ/restore/x"),
            ("GET", "/v1/memos/"),
            ("GET", "/v1/projects/"),
            // Prefix lookalikes: "memos*" is a route family, not a string prefix.
            ("GET", "/v1/memosx"),
            ("GET", "/v1/memos-admin"),
            ("GET", "/v1/projectsx"),
            ("GET", "/V1/memos"),
            ("GET", "/v1/MEMOS"),
            // Traversal and encoded separators.
            ("GET", "/v1/memos/../connections"),
            ("GET", "/v1/memos/%2e%2e/connections"),
            ("GET", "/v1/memos%2f..%2fconnections"),
            ("GET", "/v1/memos/memo%2Fx"),
            ("GET", "/v1/memos/memo%3fx"),
            ("GET", "/v1/memos/memo.1"),
            ("GET", "/v1/memos/."),
            ("GET", "/v1/memos//x"),
            ("GET", "/v1/memos\\..\\connections"),
            ("GET", "/v1/ideas/idea-a%20b"),
            // A query that smuggles another path.
            ("GET", "/v1/memos?next=/v1/connections"),
            ("GET", "/v1/memos?x=%2fv1%2fconnections"),
            ("GET", "/v1/memos?a=1?/v1/connections"),
            ("GET", "/v1/projects?redirect=%2Fv1%2Fhealth"),
            // A query on a route that takes none.
            ("GET", "/v1/ideas/idea-2026-11-28-plan-01J8ZQ?x=1"),
            ("POST", "/v1/memos?project=lv24"),
            ("GET", "/v1/memos?"),
            // Fragments, absolute URLs, control characters.
            ("GET", "/v1/memos#x"),
            ("GET", "http://127.0.0.1:1/v1/memos"),
            ("GET", "/v1/memos\n/v1/connections"),
            // Unknown method.
            ("OPTIONS", "/v1/memos"),
        ] {
            assert!(!allowed("notes", method, path), "{method} {path}");
        }
    }

    #[test]
    fn api_request_from_capture_allows_only_idea_create() {
        assert!(allowed("capture", "POST", "/v1/ideas"));
        for (method, path) in [
            ("GET", "/v1/ideas"),
            ("POST", "/v1/ideas?parse_due=true"),
            ("POST", "/v1/ideas/idea-2026-11-28-plan-01J8ZQ"),
            ("POST", "/v1/ideas/idea-2026-11-28-plan-01J8ZQ/snooze"),
            ("POST", "/v1/memos"),
            ("GET", "/v1/projects"),
            ("POST", "/v1/ideasx"),
            ("POST", "/v1/ideas/"),
            ("POST", "/v1/ideas/../connections"),
        ] {
            assert!(!allowed("capture", method, path), "{method} {path}");
        }
    }

    #[test]
    fn main_window_keeps_the_full_proxy_surface() {
        for (method, path) in [
            ("GET", "/v1/health"),
            ("GET", "/v1/connections"),
            ("POST", "/v1/connections/github-main/run"),
            (
                "GET",
                "/v1/ideas?status=open,doing&limit=1000&problems=false",
            ),
            ("GET", "/v1/memos"),
        ] {
            assert!(allowed("main", method, path), "{method} {path}");
        }
        // The shared path validation still applies to main.
        assert!(!allowed("main", "GET", "/v1/../secrets"));
    }

    #[test]
    fn unknown_windows_are_refused() {
        for label in ["", "Main", "main ", "notes2", "settings", "capture-1"] {
            assert!(!allowed(label, "GET", "/v1/memos"), "{label:?}");
            assert!(!allowed(label, "GET", "/v1/health"), "{label:?}");
        }
    }
}
