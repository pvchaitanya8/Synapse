use std::sync::Arc;
use chrono::{DateTime, Utc};
use uuid::Uuid;
use tauri::AppHandle;
use tauri::Emitter;
use serde::Deserialize;

use crate::sync_db::{DbState, GhostArc, Quest, CalendarEvent, TimeBlock};
use crate::synix_client::SynixSidecarState;

#[derive(Debug, Clone, serde::Serialize)]
struct FreeSlot {
    start: String,  // ISO 8601
    end: String,    // ISO 8601
    duration_minutes: i64,
}

#[derive(Deserialize)]
struct GhostArcSuggestion {
    quest_id: Option<String>,
    title: String,
    suggested_start: String,
    suggested_end: String,
    confidence: f64,
    reasoning: Option<String>,
}

pub fn start_pilot_loop(
    db: Arc<DbState>,
    synix: SynixSidecarState,
    app_handle: AppHandle,
) {
    tauri::async_runtime::spawn(async move {
        let mut interval = tokio::time::interval(std::time::Duration::from_secs(30 * 60));
        // Skip the immediate first tick — let the user interact first
        interval.tick().await;

        loop {
            interval.tick().await;
            if let Err(e) = run_pilot_cycle(&db, &synix, &app_handle).await {
                eprintln!("[SectographPilot] cycle error: {}", e);
            }
        }
    });
}

pub async fn run_pilot_cycle(
    db: &DbState,
    synix: &SynixSidecarState,
    app_handle: &AppHandle,
) -> Result<(), String> {
    // Step 1: Cleanup expired/dismissed ghost arcs
    let cleaned = db.cleanup_expired_ghost_arcs()
        .unwrap_or(0);
    if cleaned > 0 {
        eprintln!("[SectographPilot] cleaned {} expired ghost arcs", cleaned);
    }

    // Step 2: Get quests due within 72 hours
    let quests = db.get_quests_due_within(72)?;
    if quests.is_empty() {
        eprintln!("[SectographPilot] no quests due within 72h, skipping");
        return Ok(());
    }

    // Step 3: Get today's schedule
    let (events, time_blocks) = db.get_todays_schedule()?;

    // Step 4: Compute free slots
    let free_slots = compute_free_slots(&events, &time_blocks)?;

    if free_slots.is_empty() {
        eprintln!("[SectographPilot] no free slots today, skipping");
        return Ok(());
    }

    // Step 5: Build prompt
    let prompt = build_pilot_prompt(&quests, &events, &time_blocks, &free_slots);

    // Step 6: Call Gemma 4 via sidecar
    let messages = vec![
        crate::synix_client::ChatMessage {
            role: "user".to_string(),
            content: prompt,
        },
    ];

    let response = synix.chat_completion(messages, 0.3, 1024)
        .await
        .map_err(|e| e.to_string())?;

    // Step 7: Parse response → Vec<GhostArc>
    let content = response.choices.first()
        .map(|c| c.message.content.as_str())
        .unwrap_or("");

    let arcs = parse_ghost_arcs(content)?;

    // Step 8: Write ghost arcs
    for arc in &arcs {
        db.upsert_ghost_arc(arc.clone())?;
    }

    // Step 9: Emit event
    let _ = app_handle.emit("synix://ghost-arcs-updated", arcs.len());

    eprintln!("[SectographPilot] generated {} ghost arcs", arcs.len());
    Ok(())
}

fn compute_free_slots(
    events: &[CalendarEvent],
    time_blocks: &[TimeBlock],
) -> Result<Vec<FreeSlot>, String> {
    // Collect all intervals and parse them into timestamps
    let mut occupied = Vec::new();
    
    for e in events {
        if let (Ok(start), Ok(end)) = (
            chrono::DateTime::parse_from_rfc3339(&e.start_time),
            chrono::DateTime::parse_from_rfc3339(&e.end_time),
        ) {
            occupied.push((start.with_timezone(&Utc), end.with_timezone(&Utc)));
        }
    }
    
    for b in time_blocks {
        if let (Ok(start), Ok(end)) = (
            chrono::DateTime::parse_from_rfc3339(&b.start_time),
            chrono::DateTime::parse_from_rfc3339(&b.end_time),
        ) {
            occupied.push((start.with_timezone(&Utc), end.with_timezone(&Utc)));
        }
    }
    
    // Sort logic
    occupied.sort_by(|a, b| a.0.cmp(&b.0));
    
    let mut merged: Vec<(DateTime<Utc>, DateTime<Utc>)> = Vec::new();
    for (start, end) in occupied {
        if let Some(last) = merged.last_mut() {
            if start <= last.1 {
                if end > last.1 {
                    last.1 = end;
                }
            } else {
                merged.push((start, end));
            }
        } else {
            merged.push((start, end));
        }
    }
    
    // Compute working hours bounds for today using UTC
    let now = Utc::now();
    let today_date = now.date_naive();
    // 08:00 to 22:00
    let work_start = today_date.and_hms_opt(8, 0, 0)
        .ok_or("invalid work_start time")?.and_utc();
    let work_end = today_date.and_hms_opt(22, 0, 0)
        .ok_or("invalid work_end time")?.and_utc();
    
    let mut free_slots = Vec::new();
    let mut current_point = work_start;

    for (start, end) in merged {
        if start > current_point && start <= work_end {
            let duration = (start - current_point).num_minutes();
            if duration >= 30 {
                free_slots.push(FreeSlot {
                    start: current_point.to_rfc3339(),
                    end: start.to_rfc3339(),
                    duration_minutes: duration,
                });
            }
        }
        
        if end > current_point {
            current_point = end;
        }
        
        if current_point >= work_end {
            break;
        }
    }

    if current_point < work_end {
        let duration = (work_end - current_point).num_minutes();
        if duration >= 30 {
            free_slots.push(FreeSlot {
                start: current_point.to_rfc3339(),
                end: work_end.to_rfc3339(),
                duration_minutes: duration,
            });
        }
    }

    Ok(free_slots)
}

fn build_pilot_prompt(
    quests: &[Quest],
    events: &[CalendarEvent],
    time_blocks: &[TimeBlock],
    free_slots: &[FreeSlot],
) -> String {
    let now = Utc::now();

    // Build quest summary
    let quest_summary: String = quests.iter().map(|q| {
        if q.exclude_from_ai {
            "".to_string()
        } else {
            format!(
                "- [{}] \"{}\" (due: {}, priority: {})",
                q.status, q.title,
                q.due_date.as_deref().unwrap_or("none"),
                q.priority
            )
        }
    }).filter(|s| !s.is_empty()).collect::<Vec<_>>().join("\n");

    // Build schedule summary
    let schedule_summary: String = events.iter().map(|e| {
        format!("- {} to {}: \"{}\"", e.start_time, e.end_time, e.title)
    }).chain(time_blocks.iter().map(|b| {
        format!("- {} to {}: \"{}\"", b.start_time, b.end_time, b.title)
    })).collect::<Vec<_>>().join("\n");

    // Build free slots summary
    let free_summary: String = free_slots.iter().map(|s| {
        format!("- {} to {} ({} min)", s.start, s.end, s.duration_minutes)
    }).collect::<Vec<_>>().join("\n");

    format!(
r#"You are the Sectograph Pilot for the Synapse productivity app.

Analyze the user's upcoming deadlines and available free time. Suggest time blocks ("Ghost Arcs") for high-priority work.

RULES:
1. Only suggest arcs within the free time slots provided.
2. Each arc must fit entirely within a single free slot.
3. Minimum arc duration: 30 minutes. Maximum: 3 hours.
4. Prioritize quests by urgency (due date) then priority level.
5. Do NOT overlap with existing events or time blocks.
6. Maximum 5 ghost arcs per cycle.

Current time: {now}

QUESTS DUE WITHIN 72 HOURS:
{quest_summary}

TODAY'S SCHEDULE (existing events + time blocks):
{schedule_summary}

FREE TIME SLOTS:
{free_summary}

Respond with ONLY a JSON array. No other text. Example:
[
  {{
    "quest_id": "uuid-of-quest",
    "title": "Deep Work: Review Chapter 3",
    "suggested_start": "2026-04-12T10:00:00Z",
    "suggested_end": "2026-04-12T11:30:00Z",
    "confidence": 0.85,
    "reasoning": "High priority quest due tomorrow, 90 min slot available"
  }}
]"#
    )
}

fn parse_ghost_arcs(content: &str) -> Result<Vec<GhostArc>, String> {
    let mut json_str = content.trim();
    if json_str.starts_with("```json") {
        json_str = json_str.trim_start_matches("```json");
        if json_str.ends_with("```") {
            json_str = json_str.trim_end_matches("```");
        }
    } else if json_str.starts_with("```") {
        json_str = json_str.trim_start_matches("```");
        if json_str.ends_with("```") {
            json_str = json_str.trim_end_matches("```");
        }
    }
    json_str = json_str.trim();

    let suggestions: Vec<GhostArcSuggestion> = match serde_json::from_str(json_str) {
        Ok(s) => s,
        Err(e) => {
            eprintln!("[SectographPilot] Failed to parse JSON: {}\nContent: {}", e, content);
            return Ok(Vec::new());
        }
    };

    let today_end = Utc::now().date_naive().and_hms_opt(23, 59, 59)
        .ok_or("invalid today_end time")?.and_utc().to_rfc3339();

    let arcs = suggestions.into_iter().map(|s| GhostArc {
        id: Uuid::new_v4().to_string(),
        user_id: "local".to_string(),
        quest_id: s.quest_id,
        title: s.title,
        suggested_start: s.suggested_start,
        suggested_end: s.suggested_end,
        confidence: s.confidence,
        status: "suggested".to_string(),
        reasoning: s.reasoning,
        created_at: Utc::now().to_rfc3339(),
        expires_at: today_end.clone(),
    }).collect();

    Ok(arcs)
}
