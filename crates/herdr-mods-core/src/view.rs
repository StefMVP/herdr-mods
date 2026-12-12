use serde_json::Value;
use std::collections::BTreeSet;

/// Prunes stale `attention` keys from Herdr's `view.json` whose terminal address is not in `live_terminals`.
/// Returns the updated JSON value and the number of removed entries.
#[must_use]
pub fn prune_view_json(view: &Value, live_terminals: &BTreeSet<String>) -> (Value, usize) {
    let mut updated = view.clone();
    let Some(root) = updated.as_object_mut() else {
        return (updated, 0);
    };
    let Some(attention) = root.get_mut("attention").and_then(Value::as_object_mut) else {
        return (updated, 0);
    };
    let before = attention.len();
    attention.retain(|k, _| live_terminals.contains(k));
    let removed = before.saturating_sub(attention.len());
    (updated, removed)
}
