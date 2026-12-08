// 知识库加工设置：轮询间隔 / 加工模型 / 并发 / 总开关。

use serde::{Deserialize, Serialize};
use std::path::Path;

use crate::agent_type::AgentType;
use crate::storage;

use super::domain::SETTINGS_FILE;

fn default_interval() -> u32 {
    5
}

fn default_concurrency() -> u32 {
    3
}

fn default_engine() -> String {
    AgentType::LightrAgent.as_wire().to_string()
}

fn default_enabled() -> bool {
    false
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct KnowledgeSettings {
    #[serde(default = "default_enabled")]
    pub enabled: bool,
    /// 0 = 永不自动加工（仍可手动）。
    #[serde(default = "default_interval")]
    pub poll_interval_minutes: u32,
    /// 加工模型 key（`engine/model` 或引擎约定的模型 id）。
    #[serde(default)]
    pub processing_model_key: Option<String>,
    #[serde(default = "default_concurrency")]
    pub agent_concurrency: u32,
    #[serde(default = "default_engine")]
    pub processing_engine_id: String,
}

impl Default for KnowledgeSettings {
    fn default() -> Self {
        Self {
            enabled: false,
            poll_interval_minutes: default_interval(),
            processing_model_key: None,
            agent_concurrency: default_concurrency(),
            processing_engine_id: default_engine(),
        }
    }
}

impl KnowledgeSettings {
    /// 归一化：间隔只允许 0/3/5/10/30，并发 1..=8，引擎必须是内置 wire 名。
    pub fn normalized(mut self) -> Self {
        if !matches!(self.poll_interval_minutes, 0 | 3 | 5 | 10 | 30) {
            self.poll_interval_minutes = default_interval();
        }
        self.agent_concurrency = self.agent_concurrency.clamp(1, 8);
        if AgentType::from_wire(&self.processing_engine_id).is_none() {
            self.processing_engine_id = default_engine();
        }
        self.processing_model_key = self
            .processing_model_key
            .map(|key| key.trim().to_string())
            .filter(|key| !key.is_empty());
        self
    }

    pub fn engine(&self) -> AgentType {
        AgentType::from_wire(&self.processing_engine_id).unwrap_or(AgentType::LightrAgent)
    }

    pub fn has_model(&self) -> bool {
        self.processing_model_key
            .as_deref()
            .is_some_and(|key| !key.trim().is_empty())
    }
}

pub(crate) fn settings_path(root: &Path) -> std::path::PathBuf {
    root.join(SETTINGS_FILE)
}

/// 读取设置；文件缺失/损坏 → 默认值（不报错）。
pub(crate) fn load(root: &Path) -> KnowledgeSettings {
    storage::read_json::<KnowledgeSettings>(&settings_path(root))
        .ok()
        .flatten()
        .map(KnowledgeSettings::normalized)
        .unwrap_or_default()
}

pub(crate) fn save(root: &Path, settings: &KnowledgeSettings) -> Result<KnowledgeSettings, String> {
    let normalized = settings.clone().normalized();
    storage::write_json(&settings_path(root), &normalized)?;
    Ok(normalized)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    fn tmp_root(tag: &str) -> std::path::PathBuf {
        let nanos = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_nanos())
            .unwrap_or(0);
        let root = std::env::temp_dir().join(format!("lightr-kb-settings-{tag}-{nanos}"));
        fs::create_dir_all(&root).unwrap();
        root
    }

    #[test]
    fn defaults_are_disabled_and_safe() {
        let settings = KnowledgeSettings::default();
        assert!(!settings.enabled);
        assert_eq!(settings.poll_interval_minutes, 5);
        assert_eq!(settings.agent_concurrency, 3);
        assert_eq!(settings.engine(), AgentType::LightrAgent);
        assert!(!settings.has_model());
    }

    #[test]
    fn normalization_clamps_values() {
        let settings = KnowledgeSettings {
            enabled: true,
            poll_interval_minutes: 7,
            processing_model_key: Some("  ".into()),
            agent_concurrency: 99,
            processing_engine_id: "bogus".into(),
        }
        .normalized();
        assert_eq!(settings.poll_interval_minutes, 5);
        assert_eq!(settings.agent_concurrency, 8);
        assert_eq!(settings.processing_engine_id, "lightr_agent");
        assert!(!settings.has_model());
    }

    #[test]
    fn save_and_load_roundtrip() {
        let root = tmp_root("roundtrip");
        let settings = KnowledgeSettings {
            enabled: true,
            poll_interval_minutes: 10,
            processing_model_key: Some("lightr_agent/glm-5".into()),
            agent_concurrency: 2,
            processing_engine_id: "lightr_agent".into(),
        };
        save(&root, &settings).unwrap();
        assert_eq!(load(&root), settings);
        let _ = fs::remove_dir_all(&root);
    }
}
