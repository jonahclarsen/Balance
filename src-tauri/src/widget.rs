use chrono::{DateTime, SecondsFormat, Utc};
use serde::Serialize;
use serde_json::Value;

const MAX_VISIBLE_ITEMS: usize = 10;
const MAX_ACTIVE_PROJECTS: usize = 3;
const DEFAULT_THEME_ID: &str = "iridescent";

// Historical day records can reference these IDs forever. Never delete or
// rename an ID or its web/macOS/Android renderer. Retire it from current
// selection instead; see the balance-themes skill.
const ACTIVE_RANDOM_THEME_IDS: [&str; 15] = [
    "iridescent",
    "graphite",
    "crimson",
    "pink",
    "orange",
    "earth",
    "banana",
    "forest",
    "ocean",
    "midnight",
    "violet",
    "system1",
    "windowsxp",
    "windowsvista",
    "wiisports",
];
const FNV_OFFSET_64: u64 = 0xcbf2_9ce4_8422_2325;
const FNV_PRIME_64: u64 = 0x0000_0100_0000_01b3;
const MIX_MULTIPLIER_1: u64 = 0xff51_afd7_ed55_8ccd;
const MIX_MULTIPLIER_2: u64 = 0xc4ce_b9fe_1a85_ec53;
const RANDOM_THEME_HASH_NAMESPACE: &str = "balance-random-v1\0";

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct WidgetSnapshot {
    pub(crate) date: String,
    pub(crate) has_plan: bool,
    pub(crate) unavailable: bool,
    pub(crate) title: String,
    pub(crate) reminder: String,
    pub(crate) done: usize,
    pub(crate) total: usize,
    pub(crate) items: Vec<String>,
    pub(crate) item_depths: Vec<usize>,
    pub(crate) item_times: Vec<String>,
    pub(crate) theme_id: String,
    pub(crate) situate_modes: Vec<serde_json::Value>,
    pub(crate) active_projects: Vec<WidgetProject>,
}

/// A project the user marked active. Old timed picks can still carry an expiry.
#[derive(Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct WidgetProject {
    pub(crate) id: String,
    pub(crate) name: String,
    pub(crate) color: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(crate) active_until: Option<String>,
}

impl WidgetSnapshot {
    #[cfg(target_os = "android")]
    pub(crate) fn empty(date: &str) -> Self {
        Self::empty_for_theme(date, DEFAULT_THEME_ID)
    }

    fn empty_for_theme(date: &str, theme_id: &str) -> Self {
        Self {
            date: date.to_string(),
            has_plan: false,
            unavailable: false,
            title: String::new(),
            reminder: String::new(),
            done: 0,
            total: 0,
            items: Vec::new(),
            item_depths: Vec::new(),
            item_times: Vec::new(),
            theme_id: normalize_theme_id(theme_id).to_string(),
            situate_modes: Vec::new(),
            active_projects: Vec::new(),
        }
    }

    #[cfg(target_os = "android")]
    pub(crate) fn unavailable(date: &str) -> Self {
        Self {
            unavailable: true,
            ..Self::empty(date)
        }
    }
}

pub(crate) fn snapshot_from_plan(
    date: &str,
    plan: Option<&Value>,
    theme_id: &str,
) -> WidgetSnapshot {
    let Some(plan) = plan else {
        return WidgetSnapshot::empty_for_theme(date, theme_id);
    };

    let mut all_items = Vec::new();
    if let Some(items) = plan.get("items").and_then(Value::as_array) {
        flatten_items(items, 0, &mut all_items);
    }

    let (mut done, mut total) = (0, 0);
    if let Some(items) = plan.get("items").and_then(Value::as_array) {
        count_items(items, &mut done, &mut total);
    }
    let pending = all_items
        .into_iter()
        .filter(|(_, done, _, _)| !done)
        .take(MAX_VISIBLE_ITEMS)
        .collect::<Vec<_>>();
    let items = pending.iter().map(|(text, _, _, _)| text.clone()).collect();
    let item_depths = pending.iter().map(|(_, _, depth, _)| *depth).collect();
    let item_times = pending.into_iter().map(|(_, _, _, time)| time).collect();

    WidgetSnapshot {
        date: date.to_string(),
        has_plan: true,
        unavailable: false,
        title: plan
            .get("title")
            .and_then(Value::as_str)
            .map(str::trim)
            .unwrap_or_default()
            .to_string(),
        reminder: plan
            .get("dailyReminder")
            .and_then(Value::as_str)
            .map(str::trim)
            .unwrap_or_default()
            .to_string(),
        done,
        total,
        items,
        item_depths,
        item_times,
        theme_id: normalize_theme_id(theme_id).to_string(),
        situate_modes: Vec::new(),
        active_projects: Vec::new(),
    }
}

/// Active projects in stored collection order: not archived, not completed,
/// with a current selection, or a still-live legacy pick.
pub(crate) fn active_projects(projects: &Value, now: DateTime<Utc>) -> Vec<WidgetProject> {
    let Some(projects) = projects.as_array() else {
        return Vec::new();
    };
    projects
        .iter()
        .filter_map(|project| {
            if project.get("archived").and_then(Value::as_bool) == Some(true)
                || project
                    .get("completedAt")
                    .and_then(Value::as_str)
                    .is_some_and(|value| !value.is_empty())
            {
                return None;
            }
            // Matches the app's balance://projects/<id> link grammar, so the
            // widget never builds a link the app would reject.
            let id = project.get("id").and_then(Value::as_str)?;
            if id.is_empty()
                || !id
                    .bytes()
                    .all(|byte| byte.is_ascii_alphanumeric() || byte == b'_' || byte == b'-')
            {
                return None;
            }
            let active_until = if project["activeSelection"].is_object() {
                None
            } else {
                let end = project["activeUntil"]
                    .as_str()
                    .and_then(|value| DateTime::parse_from_rfc3339(value).ok())?
                    .with_timezone(&Utc);
                if end <= now {
                    return None;
                }
                Some(end.to_rfc3339_opts(SecondsFormat::Secs, true))
            };
            let name = project
                .get("name")
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|name| !name.is_empty())
                .unwrap_or("Untitled project");
            let color = project
                .get("color")
                .and_then(Value::as_str)
                .filter(|color| {
                    color.len() == 7
                        && color.starts_with('#')
                        && color[1..].bytes().all(|byte| byte.is_ascii_hexdigit())
                })
                .unwrap_or_default();
            Some(WidgetProject {
                id: id.to_string(),
                name: name.to_string(),
                color: color.to_string(),
                active_until,
            })
        })
        .take(MAX_ACTIVE_PROJECTS)
        .collect()
}

fn normalize_theme_id(theme_id: &str) -> &str {
    match theme_id {
        "iridescent" | "graphite" | "forest" | "ocean" | "violet" | "orange" | "earth"
        | "crimson" | "banana" | "pink" | "midnight" | "windows98" | "system1" | "windowsxp"
        | "windowsvista" | "wiisports" => theme_id,
        "berry" => "banana",
        _ => DEFAULT_THEME_ID,
    }
}

pub(crate) fn is_known_theme_selection(theme_id: &str) -> bool {
    theme_id == "random" || normalize_theme_id(theme_id) == theme_id || theme_id == "berry"
}

fn stable_theme_hash_64(value: &str) -> u64 {
    let mut hash = FNV_OFFSET_64;
    for byte in value.as_bytes() {
        hash ^= u64::from(*byte);
        hash = hash.wrapping_mul(FNV_PRIME_64);
    }
    hash ^= hash >> 33;
    hash = hash.wrapping_mul(MIX_MULTIPLIER_1);
    hash ^= hash >> 33;
    hash = hash.wrapping_mul(MIX_MULTIPLIER_2);
    hash ^ (hash >> 33)
}

fn random_theme_for_date_from<'a>(date: &str, theme_ids: &'a [&'a str]) -> &'a str {
    let mut winner = theme_ids.first().copied().unwrap_or(DEFAULT_THEME_ID);
    let mut winning_score = 0;
    for theme_id in theme_ids.iter().copied() {
        let score =
            stable_theme_hash_64(&format!("{RANDOM_THEME_HASH_NAMESPACE}{date}\0{theme_id}"));
        if score > winning_score || (score == winning_score && theme_id > winner) {
            winner = theme_id;
            winning_score = score;
        }
    }
    winner
}

pub(crate) fn random_theme_for_date(date: &str) -> &'static str {
    random_theme_for_date_from(date, &ACTIVE_RANDOM_THEME_IDS)
}

pub(crate) fn theme_id_from_device_appearance(appearance: &Value, date: &str) -> String {
    let selected = appearance
        .get("themeId")
        .and_then(Value::as_str)
        .unwrap_or(DEFAULT_THEME_ID);
    let scheduled = appearance
        .get("randomThemeStartDate")
        .and_then(Value::as_str)
        .is_some_and(|start| !start.is_empty() && start <= date);
    if selected == "random" || scheduled {
        random_theme_for_date(date).to_string()
    } else {
        normalize_theme_id(selected).to_string()
    }
}

pub(crate) fn theme_id_from_preferences(preferences: &Value) -> &str {
    let selected_theme_id = preferences
        .get("themeId")
        .and_then(Value::as_str)
        .unwrap_or(DEFAULT_THEME_ID);
    let effective_theme_id = if selected_theme_id == "random" {
        preferences
            .get("randomThemeId")
            .and_then(Value::as_str)
            .unwrap_or(DEFAULT_THEME_ID)
    } else {
        selected_theme_id
    };
    normalize_theme_id(effective_theme_id)
}

fn flatten_items(items: &[Value], depth: usize, output: &mut Vec<(String, bool, usize, String)>) {
    for item in items {
        let text = item
            .get("text")
            .and_then(Value::as_str)
            .map(str::trim)
            .unwrap_or_default();
        if !text.is_empty() {
            output.push((
                text.to_string(),
                item.get("done").and_then(Value::as_bool).unwrap_or(false),
                depth,
                item_time_label(item),
            ));
        }
        if let Some(children) = item.get("children").and_then(Value::as_array) {
            flatten_items(children, depth + 1, output);
        }
    }
}

// A "plan tomorrow" task counts as one item; its subtasks are part of that
// planning and don't inflate the day's progress.
fn count_items(items: &[Value], done: &mut usize, total: &mut usize) {
    for item in items {
        let text = item
            .get("text")
            .and_then(Value::as_str)
            .map(str::trim)
            .unwrap_or_default();
        if !text.is_empty() {
            *total += 1;
            if item.get("done").and_then(Value::as_bool).unwrap_or(false) {
                *done += 1;
            }
        }
        if is_plan_tomorrow_item(text) {
            continue;
        }
        if let Some(children) = item.get("children").and_then(Value::as_array) {
            count_items(children, done, total);
        }
    }
}

fn is_plan_tomorrow_item(text: &str) -> bool {
    let text = text.to_lowercase();
    text.contains("plan tmw") || text.contains("plan tomorrow")
}

fn item_time_label(item: &Value) -> String {
    if item
        .get("timeHidden")
        .and_then(Value::as_bool)
        .unwrap_or(false)
    {
        return String::new();
    }

    let Some(start) = item.get("startMinutes").and_then(Value::as_i64) else {
        return String::new();
    };
    let Some(end) = item.get("endMinutes").and_then(Value::as_i64) else {
        return String::new();
    };
    format!("{}–{}", format_minutes(start), format_minutes(end))
}

fn format_minutes(minutes: i64) -> String {
    let normalized = minutes.rem_euclid(24 * 60);
    let hours = normalized / 60;
    let minutes = normalized % 60;
    let suffix = if hours >= 12 { "pm" } else { "am" };
    let hour = match hours % 12 {
        0 => 12,
        hour => hour,
    };
    if minutes == 0 {
        format!("{hour}{suffix}")
    } else {
        format!("{hour}:{minutes:02}{suffix}")
    }
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use chrono::{TimeZone, Utc};

    use super::{
        active_projects, random_theme_for_date, random_theme_for_date_from, snapshot_from_plan,
        stable_theme_hash_64, theme_id_from_device_appearance, theme_id_from_preferences,
        ACTIVE_RANDOM_THEME_IDS,
    };

    #[test]
    fn widget_snapshot_flattens_pending_items_and_counts_progress() {
        let plan = json!({
            "title": "  Launch day  ",
            "dailyReminder": "  Ship calmly  ",
            "items": [
                {
                    "text": "Done first",
                    "done": true,
                    "children": [
                        {
                            "text": "Nested pending",
                            "done": false,
                            "startMinutes": 540,
                            "endMinutes": 615,
                            "children": []
                        }
                    ]
                },
                {
                    "text": "Second",
                    "done": false,
                    "startMinutes": 660,
                    "endMinutes": 720,
                    "timeHidden": true,
                    "children": []
                },
                { "text": "", "done": false, "children": [] },
                { "text": "Third", "done": false, "children": [] },
                { "text": "Fourth", "done": false, "children": [] },
                { "text": "Fifth", "done": false, "children": [] },
                { "text": "Sixth", "done": false, "children": [] },
                { "text": "Seventh", "done": false, "children": [] },
                { "text": "Eighth", "done": false, "children": [] },
                { "text": "Ninth", "done": false, "children": [] },
                { "text": "Tenth", "done": false, "children": [] },
                { "text": "Eleventh hidden", "done": false, "children": [] }
            ]
        });

        let snapshot = snapshot_from_plan("2026-08-01", Some(&plan), "ocean");

        assert!(snapshot.has_plan);
        assert_eq!(snapshot.title, "Launch day");
        assert_eq!(snapshot.reminder, "Ship calmly");
        assert_eq!(snapshot.done, 1);
        assert_eq!(snapshot.total, 12);
        assert_eq!(
            snapshot.items,
            [
                "Nested pending",
                "Second",
                "Third",
                "Fourth",
                "Fifth",
                "Sixth",
                "Seventh",
                "Eighth",
                "Ninth",
                "Tenth",
            ]
        );
        assert_eq!(snapshot.item_depths, [1, 0, 0, 0, 0, 0, 0, 0, 0, 0]);
        assert_eq!(snapshot.theme_id, "ocean");
        assert_eq!(serde_json::to_value(&snapshot).unwrap()["themeId"], "ocean");
        assert_eq!(
            snapshot.item_times,
            ["9am–10:15am", "", "", "", "", "", "", "", "", ""]
        );
    }

    #[test]
    fn widget_snapshot_counts_plan_tomorrow_items_once() {
        let plan = json!({
            "items": [
                { "text": "Workout", "done": true, "children": [] },
                {
                    "text": "Plan TMW",
                    "done": false,
                    "children": [
                        {
                            "text": "Pick outfit",
                            "done": true,
                            "children": [{ "text": "Iron shirt", "done": false, "children": [] }]
                        }
                    ]
                },
                {
                    "text": "Evening",
                    "done": false,
                    "children": [
                        {
                            "text": "Plan tomorrow's meals",
                            "done": true,
                            "children": [{ "text": "Groceries", "done": true, "children": [] }]
                        }
                    ]
                }
            ]
        });

        let snapshot = snapshot_from_plan("2026-08-01", Some(&plan), "ocean");

        assert_eq!(snapshot.done, 2);
        assert_eq!(snapshot.total, 4);
    }

    #[test]
    fn widget_snapshot_handles_a_missing_plan() {
        let snapshot = snapshot_from_plan("2026-08-01", None, "unknown");

        assert!(!snapshot.has_plan);
        assert!(!snapshot.unavailable);
        assert_eq!(snapshot.title, "");
        assert!(snapshot.items.is_empty());
        assert!(snapshot.item_depths.is_empty());
        assert!(snapshot.item_times.is_empty());
        assert_eq!(snapshot.theme_id, "iridescent");
    }

    #[test]
    fn widget_lists_only_active_projects_in_collection_order() {
        let now = Utc.with_ymd_and_hms(2026, 10, 20, 12, 0, 0).unwrap();
        let projects = json!([
            { "id": "project_late", "name": "  Garden  ", "color": "#4a9b6f", "archived": false, "activeUntil": "2026-10-21T08:30:00.250Z" },
            { "id": "project_expired", "name": "Old", "color": "#aabbcc", "archived": false, "activeUntil": "2026-10-20T12:00:00.000Z" },
            { "id": "project_archived", "name": "Shelved", "color": "#aabbcc", "archived": true, "activeUntil": "2026-10-22T00:00:00Z" },
            { "id": "project_done", "name": "Done", "color": "#aabbcc", "archived": false, "completedAt": "2026-10-19T00:00:00Z", "activeUntil": "2026-10-22T00:00:00Z" },
            { "id": "project_idle", "name": "Idle", "color": "#aabbcc", "archived": false },
            { "id": "project_bad_date", "name": "Bad", "archived": false, "activeUntil": "tomorrow" },
            { "id": "project bad/id", "name": "Bad id", "archived": false, "activeUntil": "2026-10-22T00:00:00Z" },
            { "id": "project_offset", "name": "", "color": "blue", "archived": false, "activeUntil": "2026-10-20T14:00:00+01:00", "completedAt": "" }
        ]);

        let active = active_projects(&projects, now);

        let ids = active
            .iter()
            .map(|project| project.id.as_str())
            .collect::<Vec<_>>();
        assert_eq!(ids, ["project_late", "project_offset"]);
        assert_eq!(active[0].name, "Garden");
        assert_eq!(active[0].color, "#4a9b6f");
        assert_eq!(
            active[0].active_until.as_deref(),
            Some("2026-10-21T08:30:00Z")
        );
        assert_eq!(active[1].name, "Untitled project");
        assert_eq!(active[1].color, "");
        assert_eq!(
            active[1].active_until.as_deref(),
            Some("2026-10-20T13:00:00Z")
        );
        assert_eq!(
            serde_json::to_value(&active[0]).unwrap(),
            json!({ "id": "project_late", "name": "Garden", "color": "#4a9b6f", "activeUntil": "2026-10-21T08:30:00Z" })
        );
    }

    #[test]
    fn widget_caps_active_projects_and_tolerates_missing_collections() {
        let now = Utc.with_ymd_and_hms(2026, 10, 20, 12, 0, 0).unwrap();
        let projects = (0..5)
            .map(|index| json!({ "id": format!("project_{index}"), "name": "P", "activeSelection": { "id": "selection", "start": "2026-10-20T00:00:00Z" } }))
            .collect::<Vec<_>>();

        assert_eq!(active_projects(&json!(projects), now).len(), 3);
        assert!(active_projects(&json!(null), now).is_empty());
        let snapshot =
            serde_json::to_value(snapshot_from_plan("2026-10-20", None, "ocean")).unwrap();
        assert_eq!(snapshot["activeProjects"], json!([]));
    }

    #[test]
    fn widget_uses_the_concrete_theme_selected_by_random_mode() {
        let preferences = serde_json::json!({
            "themeId": "random",
            "randomThemeId": "banana",
        });

        assert_eq!(theme_id_from_preferences(&preferences), "banana");
    }

    #[test]
    fn widget_migrates_the_replaced_berry_theme_to_banana() {
        let preferences = serde_json::json!({ "themeId": "berry" });

        assert_eq!(theme_id_from_preferences(&preferences), "banana");
    }

    #[test]
    fn widget_preserves_the_crimson_theme() {
        let preferences = serde_json::json!({ "themeId": "crimson" });

        assert_eq!(theme_id_from_preferences(&preferences), "crimson");
    }

    #[test]
    fn widget_preserves_the_earth_theme() {
        let preferences = serde_json::json!({ "themeId": "earth" });

        assert_eq!(theme_id_from_preferences(&preferences), "earth");
    }

    #[test]
    fn widget_snapshot_preserves_the_iridescent_theme() {
        let snapshot = snapshot_from_plan("2026-08-01", None, "iridescent");

        assert_eq!(snapshot.theme_id, "iridescent");
        assert_eq!(
            serde_json::to_value(&snapshot).unwrap()["themeId"],
            "iridescent"
        );
    }

    #[test]
    fn widget_snapshot_preserves_the_graphite_theme() {
        let snapshot = snapshot_from_plan("2026-08-01", None, "graphite");

        assert_eq!(snapshot.theme_id, "graphite");
        assert_eq!(
            serde_json::to_value(&snapshot).unwrap()["themeId"],
            "graphite"
        );
    }

    #[test]
    fn retro_widget_snapshots_keep_the_selected_theme() {
        for theme in [
            "windows98",
            "system1",
            "windowsxp",
            "windowsvista",
            "wiisports",
        ] {
            let snapshot = snapshot_from_plan("2026-10-14", None, theme);
            assert_eq!(snapshot.theme_id, theme);
        }
    }

    #[test]
    fn deterministic_random_theme_vectors_are_stable() {
        assert_eq!(
            stable_theme_hash_64("balance-random-v1\02026-08-24\0pink"),
            6_228_563_125_600_655_469
        );
        // Freeze the original catalog: a newly added theme may win these dates.
        assert_eq!(
            random_theme_for_date_from("2026-08-24", &ACTIVE_RANDOM_THEME_IDS[..11]),
            "midnight"
        );
        assert_eq!(
            random_theme_for_date_from("2026-08-25", &ACTIVE_RANDOM_THEME_IDS[..11]),
            "graphite"
        );
    }

    #[test]
    fn device_random_theme_depends_only_on_the_balance_date() {
        let appearance = serde_json::json!({
            "themeId": "random",
            "randomThemeStartDate": ""
        });
        assert_eq!(
            theme_id_from_device_appearance(&appearance, "2026-08-24"),
            random_theme_for_date("2026-08-24")
        );
    }

    #[test]
    fn rendezvous_selection_is_order_independent_and_minimally_remapped() {
        let original = ["graphite", "pink", "ocean", "violet"];
        let reversed = ["violet", "ocean", "pink", "graphite"];
        let expanded = ["graphite", "pink", "ocean", "violet", "future-theme"];
        for index in 0..3_264 {
            let date = format!("synthetic-day-{index}");
            let winner = random_theme_for_date_from(&date, &original);
            assert_eq!(winner, random_theme_for_date_from(&date, &reversed));
            let expanded_winner = random_theme_for_date_from(&date, &expanded);
            assert!(expanded_winner == winner || expanded_winner == "future-theme");
        }
    }

    #[test]
    fn rendezvous_selection_is_balanced_across_the_active_catalog() {
        let mut counts = std::collections::HashMap::new();
        for index in 0..3_264 {
            let winner = random_theme_for_date(&format!("synthetic-day-{index}"));
            *counts.entry(winner).or_insert(0usize) += 1;
        }
        // A broad proportional bound survives additions and retirements while
        // still detecting a biased hash/catalog over this deterministic sample.
        let expected = 3_264 / ACTIVE_RANDOM_THEME_IDS.len();
        for theme_id in ACTIVE_RANDOM_THEME_IDS {
            let count = *counts.get(theme_id).unwrap();
            assert!((expected * 7 / 10..=expected * 13 / 10).contains(&count));
        }
    }
}
