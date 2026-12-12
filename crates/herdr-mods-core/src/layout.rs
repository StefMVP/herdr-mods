use crate::config::LayoutConfig;
use crate::state::{AgentsPanelMode, LayoutPatchState, LonePaneHeaderMode, ToastMode};
use serde_json::{Map, Value, json};

fn patch_agents_node(node: &mut Value, mode: AgentsPanelMode) {
    let Some(obj) = node.as_object_mut() else {
        return;
    };
    if obj.get("id").and_then(Value::as_str) == Some("agents") {
        match mode {
            AgentsPanelMode::Hidden => {
                obj.insert("hidden".to_string(), Value::Bool(true));
            }
            AgentsPanelMode::Collapsible => {
                obj.remove("hidden");
            }
        }
    }
    if let Some(children) = obj.get_mut("children").and_then(Value::as_array_mut) {
        for child in children {
            patch_agents_node(child, mode);
        }
    }
}

fn patch_lone_pane_node(node: &mut Value, mode: LonePaneHeaderMode) {
    let Some(obj) = node.as_object_mut() else {
        return;
    };
    let show = match mode {
        LonePaneHeaderMode::Hide => false,
        LonePaneHeaderMode::Show => true,
    };
    match obj.get("id").and_then(Value::as_str) {
        Some("content") => {
            let pane = obj
                .entry("pane".to_string())
                .or_insert_with(|| Value::Object(Map::new()));
            if let Some(pane_obj) = pane.as_object_mut() {
                pane_obj.insert("lone".to_string(), Value::Bool(show));
            }
        }
        Some("main") => {
            if let Some(content) = obj.get_mut("content").and_then(Value::as_object_mut) {
                let pane = content
                    .entry("pane".to_string())
                    .or_insert_with(|| Value::Object(Map::new()));
                if let Some(pane_obj) = pane.as_object_mut() {
                    pane_obj.insert("lone".to_string(), Value::Bool(show));
                }
            }
        }
        _ => {}
    }
    if let Some(children) = obj.get_mut("children").and_then(Value::as_array_mut) {
        for child in children {
            patch_lone_pane_node(child, mode);
        }
    }
}

fn patch_link_handlers(root_mut: &mut Map<String, Value>, configured: &[String]) {
    let existing: Vec<String> = root_mut
        .get("link_handlers")
        .and_then(Value::as_array)
        .map(|arr| {
            arr.iter()
                .filter_map(|v| v.as_str().map(ToString::to_string))
                .collect()
        })
        .unwrap_or_default();

    let mut next = Vec::new();
    for handler in configured {
        if !next.contains(handler) {
            next.push(handler.clone());
        }
    }
    for handler in existing {
        if handler != "folio-links" && !next.contains(&handler) {
            next.push(handler);
        }
    }

    if next.is_empty() {
        root_mut.remove("link_handlers");
    } else {
        root_mut.insert(
            "link_handlers".to_string(),
            Value::Array(next.into_iter().map(Value::String).collect()),
        );
    }
}

#[must_use]
pub fn patch_layout_json(value: &Value, cfg: &LayoutConfig) -> (Value, LayoutPatchState) {
    let mut patched = value.clone();
    let Some(root) = patched.as_object_mut() else {
        return (patched, LayoutPatchState::AlreadyMatches);
    };

    // 1. Toast mode
    match cfg.toast_mode {
        ToastMode::Muted => {
            root.insert(
                "toast".to_string(),
                Value::String("toast-muted".to_string()),
            );
        }
        ToastMode::Default => {
            if root.get("toast").and_then(Value::as_str) == Some("toast-muted") {
                root.remove("toast");
            }
        }
    }

    // 2. Agents panel option (only when an "agents" node exists; Herdr 0.1.20
    // rejects unknown node ids in options.*.set) and strip any invalid
    // options.lone_pane_header (Herdr 0.1.20 rejects non-look pane.lone in set).
    let has_agents_node = has_node_id(&patched, "agents");
    if let Some(root_mut) = patched.as_object_mut() {
        if has_agents_node {
            let agents_default = match cfg.agents_panel {
                AgentsPanelMode::Hidden => false,
                AgentsPanelMode::Collapsible => true,
            };
            let agents_option = json!({
                "kind": "switch",
                "label": "Agents panel",
                "description": "Show the agents list in the sidebar.",
                "default": agents_default,
                "set": {
                    "off": {
                        "agents": {
                            "hidden": true
                        }
                    }
                }
            });
            let options = root_mut
                .entry("options".to_string())
                .or_insert_with(|| Value::Object(Map::new()));
            if let Some(opt_obj) = options.as_object_mut() {
                opt_obj.insert("agents_panel".to_string(), agents_option);
                opt_obj.remove("lone_pane_header");
            }
        } else if let Some(opt_obj) = root_mut.get_mut("options").and_then(Value::as_object_mut) {
            opt_obj.remove("agents_panel");
            opt_obj.remove("lone_pane_header");
            if opt_obj.is_empty() {
                root_mut.remove("options");
            }
        }
    }
    patch_agents_node(&mut patched, cfg.agents_panel);
    patch_lone_pane_node(&mut patched, cfg.lone_pane_header);

    // 3. Link handlers
    if let Some(root_mut) = patched.as_object_mut() {
        patch_link_handlers(root_mut, &cfg.link_handlers);
    }

    let state = if patched == *value {
        LayoutPatchState::AlreadyMatches
    } else {
        LayoutPatchState::NeedsPatch
    };
    (patched, state)
}

fn has_node_id(node: &Value, target_id: &str) -> bool {
    let Some(obj) = node.as_object() else {
        return false;
    };
    if obj.get("id").and_then(Value::as_str) == Some(target_id) {
        return true;
    }
    if let Some(children) = obj.get("children").and_then(Value::as_array) {
        for child in children {
            if has_node_id(child, target_id) {
                return true;
            }
        }
    }
    false
}
