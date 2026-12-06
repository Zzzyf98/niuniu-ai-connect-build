//! Import choices are validated once and shared by preview and every writer.
use crate::models::{Client, ValidatedInput};
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;

#[derive(Clone, Copy, Default, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum ArtifactMode {
    #[default]
    Preserve,
    Disabled,
    Enabled,
}

#[derive(Clone, Copy, Default, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum WebSearchMode {
    #[default]
    Preserve,
    Disabled,
    Cached,
    Live,
}

#[derive(Clone, Default, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct SetupOptions {
    #[serde(default)]
    pub claude_models: BTreeMap<String, String>,
    #[serde(default)]
    pub artifact_mode: ArtifactMode,
    #[serde(default)]
    pub web_search: WebSearchMode,
    #[serde(default)]
    pub reasoning_effort: Option<String>,
}

// Both the selector and the writer use the normalized catalog for the default model.
pub fn reasoning_levels(input: &ValidatedInput) -> Result<Vec<String>, String> {
    let Some(catalog) = input.catalog.as_deref() else {
        return Ok(Vec::new());
    };
    let catalog: serde_json::Value = serde_json::from_str(catalog)
        .map_err(|_| "模型目录不是有效 JSON，配置尚未写入。")?;
    let row = catalog["models"].as_array().and_then(|rows|
        rows.iter().find(|row| row["slug"].as_str() == Some(input.model.as_str())));
    Ok(row.and_then(|row| row["supported_reasoning_levels"].as_array())
        .into_iter().flatten().filter_map(|level| level["effort"].as_str().map(str::to_owned))
        .collect())
}

impl SetupOptions {
    pub fn web_search_value(&self, doc: &toml_edit::DocumentMut) -> Result<&'static str, String> {
        Ok(match self.web_search {
            WebSearchMode::Disabled => "disabled",
            WebSearchMode::Cached => "cached",
            WebSearchMode::Live => "live",
            WebSearchMode::Preserve => {
                match doc.get("web_search").and_then(toml_edit::Item::as_str) {
                    None if !doc.contains_key("web_search") => "live",
                    Some("disabled") => "disabled",
                    Some("cached") => "cached",
                    Some("live") => "live",
                    _ => {
                        return Err(
                            "原 web_search 配置无效，请选择关闭、缓存或实时搜索后重新导入。".into(),
                        )
                    }
                }
            }
        })
    }
    pub fn validate(&self, input: &ValidatedInput) -> Result<(), String> {
        for (role, model) in &self.claude_models {
            if !["haiku", "sonnet", "opus", "fable", "subagent"].contains(&role.as_str())
                || !input.selected_models.contains(model)
            {
                return Err("用途模型必须来自本次已勾选的模型，请重新选择。".into());
            }
        }
        if input.client.is_codex() {
            if !self.claude_models.is_empty() || self.artifact_mode != ArtifactMode::Preserve {
                return Err("Codex 不接受 Claude 专用配置。".into());
            }
            if let Some(effort) = &self.reasoning_effort {
                if !reasoning_levels(input)?.contains(effort) {
                    return Err("所选模型不支持这个推理强度，请重新选择。".into());
                }
            }
        } else if self.web_search != WebSearchMode::Preserve || self.reasoning_effort.is_some() {
            return Err("联网搜索和推理强度设置仅适用于 Codex。".into());
        }
        if input.client == Client::ClaudeDesktop
            && (!self.claude_models.is_empty() || self.artifact_mode != ArtifactMode::Preserve)
        {
            return Err("Claude 桌面版不读取 Claude Code 的用途模型与 Artifact 开关。".into());
        }
        Ok(())
    }
}
