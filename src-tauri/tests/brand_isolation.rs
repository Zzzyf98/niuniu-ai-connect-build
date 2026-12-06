//! A branded fork must never reuse another connector's private restore state.
use niuniu_ai_connect_lib::{
    adapter,
    desktop_config::PROFILE_ID,
    models::{Client, ValidatedInput},
    storage::{self, FileKind, Paths},
};
use serde_json::json;
use std::fs;

fn input(client: Client) -> ValidatedInput {
    let model = if client.is_codex() {
        "gpt-6.1-sol"
    } else {
        "claude-fable-5-2"
    };
    ValidatedInput {
        client,
        api_key: "sk-isolated-fixture-only".into(),
        root: "https://api.niuniuai3.cn".into(),
        model: model.into(),
        selected_models: vec![model.into()],
        catalog: client.is_codex().then(|| "{\"models\":[]}".into()),
        capabilities: Default::default(),
        tool_search: Default::default(),
        options: Default::default(),
    }
}

#[test]
fn codex_import_preserves_supergpt_provider_catalog_and_private_backup() {
    let home = tempfile::tempdir().unwrap();
    let paths = Paths::for_home(home.path());
    assert_eq!(paths.state, home.path().join(".niuniu-ai-connect"));
    assert_eq!(
        paths.target(FileKind::CodexCatalog),
        paths.codex.join("niuniu-models.json")
    );
    let old_backup = home.path().join(".supergpt-connect/codex.backup.json");
    let old_catalog = paths.codex.join("supergpt-models.json");
    let original = "model_provider = \"supergpt-connect\"\nmodel = \"old-model\"\n[model_providers.supergpt-connect]\nname = \"Existing connector\"\nbase_url = \"https://old.example.test/v1\"\nexperimental_bearer_token = \"old-fixture-only\"\n";
    storage::atomic_write(&old_backup, b"original private backup").unwrap();
    storage::atomic_write(&old_catalog, b"original catalog").unwrap();
    storage::atomic_write(&paths.target(FileKind::CodexConfig), original.as_bytes()).unwrap();
    adapter::apply(&paths, input(Client::Codex)).unwrap();
    let config = fs::read_to_string(paths.target(FileKind::CodexConfig))
        .unwrap()
        .parse::<toml_edit::DocumentMut>()
        .unwrap();
    assert_eq!(config["model_provider"].as_str(), Some("niuniu-ai-connect"));
    assert_eq!(
        config["model_providers"]["supergpt-connect"]["experimental_bearer_token"].as_str(),
        Some("old-fixture-only")
    );
    assert_eq!(fs::read(&old_catalog).unwrap(), b"original catalog");
    assert_eq!(fs::read(&old_backup).unwrap(), b"original private backup");
    storage::restore(&paths, Client::Codex).unwrap();
    assert_eq!(
        fs::read_to_string(paths.target(FileKind::CodexConfig)).unwrap(),
        original
    );
    assert!(!paths.target(FileKind::CodexCatalog).exists());
    assert_eq!(fs::read(&old_catalog).unwrap(), b"original catalog");
    assert_eq!(fs::read(&old_backup).unwrap(), b"original private backup");
}

#[test]
fn claude_desktop_uses_its_own_profile_and_restores_previous_selection() {
    const ORIGINAL_PROFILE: &str = "761c488f-5a98-4c98-bac9-8b667c5be40a";
    assert_ne!(PROFILE_ID, ORIGINAL_PROFILE);
    let home = tempfile::tempdir().unwrap();
    let paths = Paths::for_home(home.path());
    let old_profile = paths
        .claude_threep
        .join(format!("configLibrary/{ORIGINAL_PROFILE}.json"));
    let old_content = b"{\"inferenceGatewayApiKey\":\"old-fixture-only\"}";
    let meta = json!({"entries":[{"id":ORIGINAL_PROFILE,"name":"Existing connector"}],"appliedId":ORIGINAL_PROFILE}).to_string();
    storage::atomic_write(&old_profile, old_content).unwrap();
    storage::atomic_write(&paths.target(FileKind::ClaudeDesktopMeta), meta.as_bytes()).unwrap();
    adapter::apply(&paths, input(Client::ClaudeDesktop)).unwrap();
    let installed: serde_json::Value = serde_json::from_str(
        &fs::read_to_string(paths.target(FileKind::ClaudeDesktopMeta)).unwrap(),
    )
    .unwrap();
    assert_eq!(installed["appliedId"], PROFILE_ID);
    assert_eq!(installed["entries"][0]["id"], ORIGINAL_PROFILE);
    assert_eq!(installed["entries"][1]["name"], "牛牛 AI 连接器");
    assert_eq!(fs::read(&old_profile).unwrap(), old_content);
    storage::restore(&paths, Client::ClaudeDesktop).unwrap();
    assert_eq!(
        fs::read_to_string(paths.target(FileKind::ClaudeDesktopMeta)).unwrap(),
        meta
    );
    assert_eq!(fs::read(&old_profile).unwrap(), old_content);
    assert!(!paths.target(FileKind::ClaudeDesktopProfile).exists());
}
