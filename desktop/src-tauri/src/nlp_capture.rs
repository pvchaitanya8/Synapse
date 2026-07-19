use serde::{Deserialize, Serialize};
use chrono::{Utc, NaiveDate, Duration, Datelike, Weekday};

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ParsedQuest {
    pub title: String,
    pub priority: String,
    pub due_date: Option<String>,
    pub notes: Option<String>,
    pub confidence: f64,
    pub parse_method: String, // "tier0" or "tier2"
}

/// Tier 0: Regex/heuristic parser. Zero LLM cost.
///
/// Extracts:
/// - Priority: !important/!urgent → "high", !low → "low", !medium → "medium"
/// - Due date: "by tomorrow" → tomorrow, "by friday" → next Friday,
///             "by <YYYY-MM-DD>" → exact date
/// - Title: everything remaining after stripping tokens
///
/// Returns confidence 0.0-1.0 based on how much was successfully parsed.
pub fn parse_quest_tier0(input: &str) -> ParsedQuest {
    let mut text = input.trim().to_string();
    let mut priority = "none".to_string();
    let mut due_date: Option<String> = None;
    let mut confidence: f64 = 0.3; // Base confidence for having a title

    // --- Priority extraction ---
    let lower = text.to_lowercase();
    if lower.contains("!important") || lower.contains("!urgent") || lower.contains("!high") {
        priority = "high".to_string();
        text = remove_case_insensitive(&text, "!important");
        text = remove_case_insensitive(&text, "!urgent");
        text = remove_case_insensitive(&text, "!high");
        confidence += 0.15;
    } else if lower.contains("!medium") {
        priority = "medium".to_string();
        text = remove_case_insensitive(&text, "!medium");
        confidence += 0.15;
    } else if lower.contains("!low") {
        priority = "low".to_string();
        text = remove_case_insensitive(&text, "!low");
        confidence += 0.15;
    }

    // --- Due date extraction ---
    let today = Utc::now().date_naive();

    if let Some(rest) = extract_after_case_insensitive(&text, "by tomorrow") {
        due_date = Some(format_date(today + Duration::days(1)));
        text = rest;
        confidence += 0.25;
    } else if let Some(rest) = extract_after_case_insensitive(&text, "by today") {
        due_date = Some(format_date(today));
        text = rest;
        confidence += 0.25;
    } else if let Some((rest, day)) = extract_by_weekday(&text, today) {
        due_date = Some(format_date(day));
        text = rest;
        confidence += 0.2;
    } else if let Some((rest, date)) = extract_by_date(&text) {
        due_date = Some(format_date(date));
        text = rest;
        confidence += 0.25;
    }

    // --- Clean up title ---
    let title = text
        .trim()
        .trim_start_matches(|c: char| !c.is_alphanumeric())
        .trim_end_matches(|c: char| !c.is_alphanumeric())
        .to_string();

    // If title is empty, confidence drops to 0
    if title.is_empty() {
        confidence = 0.0;
    }

    ParsedQuest {
        title: if title.is_empty() { input.trim().to_string() } else { title },
        priority,
        due_date,
        notes: None,
        confidence: confidence.min(1.0),
        parse_method: "tier0".to_string(),
    }
}

/// Remove a substring case-insensitively.
fn remove_case_insensitive(text: &str, pattern: &str) -> String {
    let lower = text.to_lowercase();
    let pat_lower = pattern.to_lowercase();
    if let Some(pos) = lower.find(&pat_lower) {
        let mut result = text[..pos].to_string();
        result.push_str(&text[pos + pattern.len()..]);
        result
    } else {
        text.to_string()
    }
}

/// Extract remaining text after removing a case-insensitive phrase.
fn extract_after_case_insensitive(text: &str, phrase: &str) -> Option<String> {
    let lower = text.to_lowercase();
    let phrase_lower = phrase.to_lowercase();
    if lower.contains(&phrase_lower) {
        Some(remove_case_insensitive(text, phrase))
    } else {
        None
    }
}

/// Extract "by monday/tuesday/.../sunday" and compute next occurrence.
fn extract_by_weekday(text: &str, today: NaiveDate) -> Option<(String, NaiveDate)> {
    let weekdays = [
        ("monday", Weekday::Mon), ("tuesday", Weekday::Tue),
        ("wednesday", Weekday::Wed), ("thursday", Weekday::Thu),
        ("friday", Weekday::Fri), ("saturday", Weekday::Sat),
        ("sunday", Weekday::Sun),
    ];
    let lower = text.to_lowercase();
    for (name, target_day) in &weekdays {
        let pattern = format!("by {}", name);
        if lower.contains(&pattern) {
            let days_ahead = (*target_day as i64 - today.weekday() as i64 + 7) % 7;
            let days_ahead = if days_ahead == 0 { 7 } else { days_ahead };
            let target_date = today + Duration::days(days_ahead);
            let rest = remove_case_insensitive(text, &pattern);
            return Some((rest, target_date));
        }
    }
    None
}

/// Extract "by YYYY-MM-DD" date patterns.
fn extract_by_date(text: &str) -> Option<(String, NaiveDate)> {
    let lower = text.to_lowercase();
    if let Some(pos) = lower.find("by ") {
        let after_by = &text[pos + 3..];
        // Try to parse a date from the first 10 chars (YYYY-MM-DD)
        if after_by.len() >= 10 {
            let date_str = &after_by[..10];
            if let Ok(date) = NaiveDate::parse_from_str(date_str, "%Y-%m-%d") {
                let pattern = format!("by {}", date_str);
                let rest = remove_case_insensitive(text, &pattern);
                return Some((rest, date));
            }
        }
    }
    None
}

fn format_date(date: NaiveDate) -> String {
    format!("{}T17:00:00Z", date.format("%Y-%m-%d"))
}
