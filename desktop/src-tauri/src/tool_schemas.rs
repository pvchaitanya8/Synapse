use serde::{Deserialize, Serialize};

pub const TOOL_CREATE_QUEST: &str = "create_quest";
pub const TOOL_CREATE_TIME_BLOCK: &str = "create_time_block";
pub const TOOL_CREATE_CALENDAR_EVENT: &str = "create_calendar_event";
pub const TOOL_SEARCH_PAGES: &str = "search_pages";
pub const TOOL_SEARCH_QUESTS: &str = "search_quests";
pub const TOOL_SEARCH_CAPTURES: &str = "search_captures";
pub const TOOL_SEARCH_CALENDAR: &str = "search_calendar";
pub const TOOL_SEARCH_KNOWLEDGE_GRAPH: &str = "search_knowledge_graph";
pub const TOOL_ADD_TAG: &str = "add_tag";
pub const TOOL_CREATE_CAPTURE: &str = "create_capture";
pub const TOOL_CREATE_KNOWLEDGE_GRAPH_LINK: &str = "create_knowledge_graph_link";

pub const LLD8_CATEGORY_SEARCH_ALLOWED_CONTENT: &str = "Search allowed content";
pub const LLD8_CATEGORY_SEARCH_QUESTS: &str = "Search AI-eligible quests";
pub const LLD8_CATEGORY_SEARCH_CAPTURES: &str = "Search synced Q Cards";
pub const LLD8_CATEGORY_SEARCH_CALENDAR: &str = "Search AI-eligible calendar context";
pub const LLD8_CATEGORY_SEARCH_KNOWLEDGE_GRAPH: &str = "Search vault graph links";
pub const LLD8_CATEGORY_REVIEWED_QUEST_DRAFT: &str = "Create reviewed Quest draft";
pub const LLD8_CATEGORY_REVIEWED_TIME_BLOCK_DRAFT: &str = "Create reviewed Time Block draft";
pub const LLD8_CATEGORY_REVIEWED_CALENDAR_EVENT_DRAFT: &str =
    "Create reviewed Calendar event draft";
pub const LLD8_CATEGORY_REVIEWED_TAGS: &str = "Add reviewed tags where the target module allows it";
pub const LLD8_CATEGORY_REVIEWED_CAPTURE_DRAFT: &str = "Create reviewed Q Card draft";
pub const LLD8_CATEGORY_REVIEWED_KNOWLEDGE_GRAPH_LINK_DRAFT: &str =
    "Create reviewed Knowledge Graph link draft";

/// A single tool definition in the portable JSON schema format.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ToolDef {
    pub name: String,
    pub description: String,
    /// JSON Schema object describing the parameters.
    /// Example: {"type":"object","properties":{"title":{"type":"string"},...},"required":["title"]}
    pub parameters: serde_json::Value,
}

/// The shape of a tool call returned by the LLM.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ToolCall {
    pub tool: String,
    pub args: serde_json::Value,
}

/// The result of executing a tool.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ToolResult {
    pub success: bool,
    pub message: String,
    pub created_entity_id: Option<String>,
    pub review_draft: Option<ToolReviewDraft>,
}

/// A pending write that Synix proposed but must not commit until approved.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ToolReviewDraft {
    pub request_id: String,
    pub tool_name: String,
    pub source: String,
    pub vault_id: String,
    pub arguments: serde_json::Value,
    pub requires_review: bool,
    pub side_effect: ToolSideEffect,
    pub lld8_category: String,
    pub created_at: String,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub enum ToolSideEffect {
    Read,
    DurableWrite,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct ToolContract {
    pub name: &'static str,
    pub side_effect: ToolSideEffect,
    pub lld8_category: &'static str,
    pub requires_review: bool,
}

pub const ALLOWED_TOOL_CONTRACTS: &[ToolContract] = &[
    ToolContract {
        name: TOOL_CREATE_QUEST,
        side_effect: ToolSideEffect::DurableWrite,
        lld8_category: LLD8_CATEGORY_REVIEWED_QUEST_DRAFT,
        requires_review: true,
    },
    ToolContract {
        name: TOOL_CREATE_TIME_BLOCK,
        side_effect: ToolSideEffect::DurableWrite,
        lld8_category: LLD8_CATEGORY_REVIEWED_TIME_BLOCK_DRAFT,
        requires_review: true,
    },
    ToolContract {
        name: TOOL_CREATE_CALENDAR_EVENT,
        side_effect: ToolSideEffect::DurableWrite,
        lld8_category: LLD8_CATEGORY_REVIEWED_CALENDAR_EVENT_DRAFT,
        requires_review: true,
    },
    ToolContract {
        name: TOOL_SEARCH_PAGES,
        side_effect: ToolSideEffect::Read,
        lld8_category: LLD8_CATEGORY_SEARCH_ALLOWED_CONTENT,
        requires_review: false,
    },
    ToolContract {
        name: TOOL_SEARCH_QUESTS,
        side_effect: ToolSideEffect::Read,
        lld8_category: LLD8_CATEGORY_SEARCH_QUESTS,
        requires_review: false,
    },
    ToolContract {
        name: TOOL_SEARCH_CAPTURES,
        side_effect: ToolSideEffect::Read,
        lld8_category: LLD8_CATEGORY_SEARCH_CAPTURES,
        requires_review: false,
    },
    ToolContract {
        name: TOOL_SEARCH_CALENDAR,
        side_effect: ToolSideEffect::Read,
        lld8_category: LLD8_CATEGORY_SEARCH_CALENDAR,
        requires_review: false,
    },
    ToolContract {
        name: TOOL_SEARCH_KNOWLEDGE_GRAPH,
        side_effect: ToolSideEffect::Read,
        lld8_category: LLD8_CATEGORY_SEARCH_KNOWLEDGE_GRAPH,
        requires_review: false,
    },
    ToolContract {
        name: TOOL_ADD_TAG,
        side_effect: ToolSideEffect::DurableWrite,
        lld8_category: LLD8_CATEGORY_REVIEWED_TAGS,
        requires_review: true,
    },
    ToolContract {
        name: TOOL_CREATE_CAPTURE,
        side_effect: ToolSideEffect::DurableWrite,
        lld8_category: LLD8_CATEGORY_REVIEWED_CAPTURE_DRAFT,
        requires_review: true,
    },
    ToolContract {
        name: TOOL_CREATE_KNOWLEDGE_GRAPH_LINK,
        side_effect: ToolSideEffect::DurableWrite,
        lld8_category: LLD8_CATEGORY_REVIEWED_KNOWLEDGE_GRAPH_LINK_DRAFT,
        requires_review: true,
    },
];

pub fn get_tool_contract(name: &str) -> Option<&'static ToolContract> {
    ALLOWED_TOOL_CONTRACTS
        .iter()
        .find(|contract| contract.name == name)
}

pub fn is_allowed_tool_name(name: &str) -> bool {
    get_tool_contract(name).is_some()
}

/// Returns all tool definitions available to Synix.
pub fn get_all_tools() -> Vec<ToolDef> {
    vec![
        create_quest_tool(),
        create_time_block_tool(),
        create_calendar_event_tool(),
        search_pages_tool(),
        search_quests_tool(),
        search_captures_tool(),
        search_calendar_tool(),
        search_knowledge_graph_tool(),
        add_tag_tool(),
        create_capture_tool(),
        create_knowledge_graph_link_tool(),
    ]
}

/// Returns MCP tool definitions derived from the Synix registry.
///
/// MCP calls come from outside the active desktop context, so every tool schema
/// gets an explicit vault_id parameter while keeping the same allowed tool list.
pub fn get_mcp_tools() -> Vec<serde_json::Value> {
    get_all_tools()
        .into_iter()
        .map(|tool| {
            serde_json::json!({
                "name": tool.name,
                "description": tool.description,
                "inputSchema": with_mcp_vault_id(tool.parameters),
            })
        })
        .collect()
}

fn with_mcp_vault_id(mut parameters: serde_json::Value) -> serde_json::Value {
    if let Some(properties) = parameters
        .get_mut("properties")
        .and_then(|properties| properties.as_object_mut())
    {
        properties.insert(
            "vault_id".to_string(),
            serde_json::json!({
                "type": "string",
                "description": "Vault ID to execute the tool against"
            }),
        );
    }

    if let Some(required) = parameters
        .get_mut("required")
        .and_then(|required| required.as_array_mut())
    {
        if !required
            .iter()
            .any(|field| field.as_str() == Some("vault_id"))
        {
            required.push(serde_json::json!("vault_id"));
        }
    }

    parameters
}

fn create_quest_tool() -> ToolDef {
    ToolDef {
        name: TOOL_CREATE_QUEST.to_string(),
        description: "Creates a new task/quest for the user. Use when the user asks to create a task, reminder, or todo item.".to_string(),
        parameters: serde_json::json!({
            "type": "object",
            "properties": {
                "title": { "type": "string", "description": "The quest title" },
                "priority": {
                    "type": "string",
                    "enum": ["none", "low", "medium", "high", "urgent"],
                    "description": "Priority level. Default: none"
                },
                "due_date": {
                    "type": ["string", "null"],
                    "description": "Due date in ISO 8601 format (e.g. 2026-04-15T17:00:00Z). null if not specified."
                },
                "notes": {
                    "type": ["string", "null"],
                    "description": "Additional notes or description. null if not specified."
                }
            },
            "required": ["title"]
        }),
    }
}

fn create_time_block_tool() -> ToolDef {
    ToolDef {
        name: TOOL_CREATE_TIME_BLOCK.to_string(),
        description: "Creates a time block on the user's Sectograph. Use when the user wants to block time for focused work.".to_string(),
        parameters: serde_json::json!({
            "type": "object",
            "properties": {
                "title": { "type": "string", "description": "The time block title" },
                "start_time": { "type": "string", "description": "Start time in ISO 8601 format" },
                "end_time": { "type": "string", "description": "End time in ISO 8601 format" },
                "color": {
                    "type": ["string", "null"],
                    "description": "Optional hex color for the block (e.g. '#4A90D9')"
                }
            },
            "required": ["title", "start_time", "end_time"]
        }),
    }
}

fn create_calendar_event_tool() -> ToolDef {
    ToolDef {
        name: TOOL_CREATE_CALENDAR_EVENT.to_string(),
        description:
            "Creates a calendar event. Use when the user wants to schedule a meeting or event."
                .to_string(),
        parameters: serde_json::json!({
            "type": "object",
            "properties": {
                "title": { "type": "string", "description": "Event title" },
                "start_time": { "type": "string", "description": "Start time in ISO 8601 format" },
                "end_time": { "type": "string", "description": "End time in ISO 8601 format" },
                "location": {
                    "type": ["string", "null"],
                    "description": "Location of the event. null if not specified."
                },
                "description": {
                    "type": ["string", "null"],
                    "description": "Event description. null if not specified."
                }
            },
            "required": ["title", "start_time", "end_time"]
        }),
    }
}

fn search_pages_tool() -> ToolDef {
    ToolDef {
        name: TOOL_SEARCH_PAGES.to_string(),
        description: "Searches the user's pages and notes using semantic similarity. Use when the user asks about their notes or wants to find something.".to_string(),
        parameters: serde_json::json!({
            "type": "object",
            "properties": {
                "query": { "type": "string", "description": "The search query" }
            },
            "required": ["query"]
        }),
    }
}

fn search_quests_tool() -> ToolDef {
    ToolDef {
        name: TOOL_SEARCH_QUESTS.to_string(),
        description: "Searches AI-eligible quests by title, description, category, status, and priority.".to_string(),
        parameters: serde_json::json!({
            "type": "object",
            "properties": {
                "query": { "type": "string", "description": "The quest search query" }
            },
            "required": ["query"]
        }),
    }
}

fn search_captures_tool() -> ToolDef {
    ToolDef {
        name: TOOL_SEARCH_CAPTURES.to_string(),
        description: "Searches synced Q Cards by title, body, and transcription text.".to_string(),
        parameters: serde_json::json!({
            "type": "object",
            "properties": {
                "query": { "type": "string", "description": "The Q Card search query" }
            },
            "required": ["query"]
        }),
    }
}

fn search_calendar_tool() -> ToolDef {
    ToolDef {
        name: TOOL_SEARCH_CALENDAR.to_string(),
        description: "Searches AI-eligible calendar events by title, description, and location.".to_string(),
        parameters: serde_json::json!({
            "type": "object",
            "properties": {
                "query": { "type": "string", "description": "The calendar search query" }
            },
            "required": ["query"]
        }),
    }
}

fn search_knowledge_graph_tool() -> ToolDef {
    ToolDef {
        name: TOOL_SEARCH_KNOWLEDGE_GRAPH.to_string(),
        description: "Searches Knowledge Graph links by linked entity IDs, entity types, edge type, and notes.".to_string(),
        parameters: serde_json::json!({
            "type": "object",
            "properties": {
                "query": { "type": "string", "description": "The graph-link search query" }
            },
            "required": ["query"]
        }),
    }
}

fn create_capture_tool() -> ToolDef {
    ToolDef {
        name: TOOL_CREATE_CAPTURE.to_string(),
        description: "Creates a reviewed Q Card draft. Use for quick capture notes that the user can approve before saving.".to_string(),
        parameters: serde_json::json!({
            "type": "object",
            "properties": {
                "title": { "type": "string", "description": "Q Card title" },
                "body": {
                    "type": ["string", "null"],
                    "description": "Optional Q Card body"
                },
                "reminder_at": {
                    "type": ["string", "null"],
                    "description": "Optional reminder time in ISO 8601 format"
                },
                "color": {
                    "type": ["string", "null"],
                    "description": "Optional Q Card color token"
                }
            },
            "required": ["title"]
        }),
    }
}

fn create_knowledge_graph_link_tool() -> ToolDef {
    ToolDef {
        name: TOOL_CREATE_KNOWLEDGE_GRAPH_LINK.to_string(),
        description: "Creates a reviewed Knowledge Graph link draft between two existing entities.".to_string(),
        parameters: serde_json::json!({
            "type": "object",
            "properties": {
                "source_entity_type": {
                    "type": "string",
                    "enum": ["page", "canvas", "quest", "calendar_event", "q_card"]
                },
                "source_entity_id": { "type": "string" },
                "target_entity_type": {
                    "type": "string",
                    "enum": ["page", "canvas", "quest", "calendar_event", "q_card"]
                },
                "target_entity_id": { "type": "string" },
                "edge_type": {
                    "type": "string",
                    "enum": ["related_to", "references", "depends_on", "derived_from", "contradicts"]
                },
                "notes": {
                    "type": ["string", "null"],
                    "description": "Optional evidence or explanation for the link"
                }
            },
            "required": ["source_entity_type", "source_entity_id", "target_entity_type", "target_entity_id"]
        }),
    }
}

/// Builds the tool-aware system prompt block.
/// This is APPENDED to the existing conversation system prompt.
pub fn build_tool_system_prompt(tools: &[ToolDef]) -> String {
    let tools_json = serde_json::to_string_pretty(tools).unwrap_or_default();

    format!(
        r#"You are Synix, the AI assistant for Synapse, an intelligent productivity workspace.

You have access to the following tools:

{tools_json}

INSTRUCTIONS:
- When the user asks you to DO something (create a task, schedule an event, block time, search notes), you MUST respond with ONLY a JSON object in this exact format:
  {{"tool": "<tool_name>", "args": {{<parameters>}}}}
- Do NOT wrap the JSON in markdown code fences.
- Do NOT include any other text before or after the JSON.
- If the user is just chatting or asking a question that doesn't require a tool, respond normally with natural language.
- Today's date and time is: {now}
"#,
        tools_json = tools_json,
        now = chrono::Utc::now().to_rfc3339()
    )
}

fn add_tag_tool() -> ToolDef {
    ToolDef {
        name: TOOL_ADD_TAG.to_string(),
        description: "Adds a tag to an existing page or Q Card. Quest tags are intentionally not part of the Quest UI.".to_string(),
        parameters: serde_json::json!({
            "type": "object",
            "properties": {
                "entity_id": {
                    "type": "string",
                    "description": "UUID of the entity to tag"
                },
                "entity_type": {
                    "type": "string",
                    "enum": ["page", "q_card"],
                    "description": "Type of entity being tagged"
                },
                "tag_name": {
                    "type": "string",
                    "description": "Name of the tag to apply. The tag is created if it does not already exist in the vault."
                }
            },
            "required": ["entity_id", "entity_type", "tag_name"]
        }),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn synix_registry_matches_lld8_v1_allowed_subset() {
        let tool_names: Vec<_> = get_all_tools().into_iter().map(|tool| tool.name).collect();
        let contract_names: Vec<_> = ALLOWED_TOOL_CONTRACTS
            .iter()
            .map(|contract| contract.name.to_string())
            .collect();

        assert_eq!(tool_names, contract_names);
        assert!(ALLOWED_TOOL_CONTRACTS
            .iter()
            .filter(|contract| contract.side_effect == ToolSideEffect::DurableWrite)
            .all(|contract| contract.requires_review));
        assert!(ALLOWED_TOOL_CONTRACTS
            .iter()
            .all(|contract| !contract.lld8_category.is_empty()));
    }

    #[test]
    fn mcp_registry_uses_same_tool_names_as_synix_registry() {
        let synix_names: Vec<_> = get_all_tools().into_iter().map(|tool| tool.name).collect();
        let mcp_names: Vec<_> = get_mcp_tools()
            .into_iter()
            .map(|tool| tool["name"].as_str().unwrap_or_default().to_string())
            .collect();

        assert_eq!(synix_names, mcp_names);
    }

    #[test]
    fn mcp_registry_requires_explicit_vault_id_for_each_tool() {
        for tool in get_mcp_tools() {
            let schema = &tool["inputSchema"];
            assert!(schema["properties"].get("vault_id").is_some());
            assert!(schema["required"]
                .as_array()
                .expect("required array")
                .iter()
                .any(|field| field.as_str() == Some("vault_id")));
        }
    }
}
