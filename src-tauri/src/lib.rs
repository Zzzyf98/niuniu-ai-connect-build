#[cfg(any(feature = "desktop", test))]
mod account;
pub mod adapter;
pub mod capabilities;
pub mod claude_config;
mod codex_context;
pub mod compatibility;
pub mod desktop_config;
#[cfg(any(feature = "desktop", test))]
mod login_store;
#[cfg(all(target_os = "macos", any(feature = "desktop", test)))]
mod macos_terminal;
pub mod models;
#[allow(dead_code)]
mod patch;
#[allow(dead_code)]
mod provider_fields;
pub mod restore;
pub mod setup_options;
pub mod storage;
pub mod vscode_config;
#[cfg(all(windows, feature = "desktop"))]
mod windows_terminal;

#[cfg(feature = "desktop")]
mod desktop {
    use super::*;
    use serde::Serialize;
    use std::sync::Mutex;

    struct AppState {
        paths: storage::Paths,
        busy: Mutex<bool>,
        account: tokio::sync::Mutex<account::Account>,
        discovery: Mutex<Option<ChannelDiscovery>>,
    }
    struct ChannelDiscovery {
        channel_id: u64,
        key_id: u64,
        session: models::DiscoverySession,
    }
    impl AppState {
        fn clear_discovery(&self) -> Result<(), account::AccountError> {
            *self
                .discovery
                .lock()
                .map_err(|_| account::AccountError::message("模型列表状态异常。"))? = None;
            Ok(())
        }
    }
    struct BusyGuard<'a>(&'a Mutex<bool>);
    impl<'a> BusyGuard<'a> {
        fn begin(lock: &'a Mutex<bool>) -> Result<Self, String> {
            let mut busy = lock.lock().map_err(|_| "配置器状态异常，请重新打开。")?;
            if *busy {
                return Err("正在处理另一个操作，请稍候。".into());
            }
            *busy = true;
            Ok(Self(lock))
        }
    }
    impl Drop for BusyGuard<'_> {
        fn drop(&mut self) {
            if let Ok(mut busy) = self.0.lock() {
                *busy = false;
            }
        }
    }
    #[derive(Serialize)]
    #[serde(rename_all = "camelCase")]
    struct ClientStatus {
        client: models::Client,
        has_backup: bool,
        pending: bool,
        config_exists: bool,
        config_path: String,
        compatibility: compatibility::Compatibility,
    }
    #[derive(Serialize)]
    #[serde(rename_all = "camelCase")]
    struct Status {
        sandbox: bool,
        bundled_codex: bool,
        clients: Vec<ClientStatus>,
    }

    #[tauri::command]
    async fn app_status(state: tauri::State<'_, AppState>) -> Result<Status, String> {
        let paths = state.paths.clone();
        tauri::async_runtime::spawn_blocking(move || Status {
            sandbox: paths.sandbox,
            bundled_codex: compatibility::bundled_codex().is_some(),
            clients: models::Client::ALL
                .into_iter()
                .map(|client| {
                    let resolved = paths.for_client(client);
                    let mut compatibility =
                        compatibility::inspect(resolved.as_ref().unwrap_or(&paths), client);
                    if let Err(error) = &resolved {
                        compatibility.blocked = Some(error.clone());
                    }
                    let path = resolved
                        .as_ref()
                        .unwrap_or(&paths)
                        .target(storage::FileKind::primary(client));
                    ClientStatus {
                        client,
                        has_backup: paths.has_backup(client),
                        pending: paths.pending(client),
                        config_exists: path.is_file(),
                        config_path: path.to_string_lossy().into_owned(),
                        compatibility,
                    }
                })
                .collect(),
        })
        .await
        .map_err(|_| "无法检查客户端状态。".into())
    }

    #[tauri::command]
    async fn open_codex_terminal(
        window: tauri::WebviewWindow,
        state: tauri::State<'_, AppState>,
    ) -> Result<(), String> {
        #[cfg(any(windows, target_os = "macos"))]
        {
            let _busy = BusyGuard::begin(&state.busy)?;
            if state.paths.pending(models::Client::Codex) {
                return Err("请先恢复上次中断的 Codex 配置，再打开终端。".into());
            }
            let binary = compatibility::bundled_codex()
                .ok_or("找不到随包附带的 Codex，请重新完整解压连接器下载包。")?;
            let codex_home = state.paths.codex.clone();
            #[cfg(windows)]
            {
                let owner = window.hwnd().map_err(|_| "无法定位连接器窗口。")?.0 as isize;
                tauri::async_runtime::spawn_blocking(move || {
                    windows_terminal::open(owner, &binary, &codex_home)
                })
                .await
                .map_err(|_| "无法打开 Codex 终端。".to_string())?
            }
            #[cfg(target_os = "macos")]
            {
                let Some(project) = macos_terminal::choose_project(&window).await? else {
                    return Ok(());
                };
                let dir = state.paths.state.join("terminal");
                tauri::async_runtime::spawn_blocking(move || {
                    macos_terminal::open(&dir, &binary, &project, &codex_home)
                })
                .await
                .map_err(|_| "无法打开 Codex 终端。".to_string())?
            }
        }
        #[cfg(not(any(windows, target_os = "macos")))]
        {
            let _ = (window, state);
            Err("当前平台不支持随包 Codex 终端。".into())
        }
    }
    #[tauri::command]
    async fn account_user(
        state: tauri::State<'_, AppState>,
    ) -> Result<Option<account::User>, String> {
        Ok(state.account.lock().await.user())
    }
    #[tauri::command]
    async fn account_login(
        state: tauri::State<'_, AppState>,
        email: String,
        password: Option<String>,
        options: Option<account::LoginOptions>,
    ) -> Result<account::LoginResult, account::AccountError> {
        let _busy = BusyGuard::begin(&state.busy).map_err(account::AccountError::message)?;
        state.clear_discovery()?;
        state
            .account
            .lock()
            .await
            .manual_login(email, password, options.unwrap_or_default())
            .await
    }
    #[tauri::command]
    async fn login_info(
        state: tauri::State<'_, AppState>,
    ) -> Result<login_store::LoginInfo, String> {
        state.account.lock().await.store.info()
    }
    #[tauri::command]
    async fn auto_login(
        state: tauri::State<'_, AppState>,
    ) -> Result<Option<account::LoginResult>, account::AccountError> {
        let _busy = BusyGuard::begin(&state.busy).map_err(account::AccountError::message)?;
        state.account.lock().await.auto_login().await
    }
    #[tauri::command]
    async fn forget_login(state: tauri::State<'_, AppState>) -> Result<(), String> {
        let _busy = BusyGuard::begin(&state.busy)?;
        state.account.lock().await.store.forget()
    }
    #[tauri::command]
    async fn account_verify(
        state: tauri::State<'_, AppState>,
        code: String,
    ) -> Result<account::LoginResult, account::AccountError> {
        let _busy = BusyGuard::begin(&state.busy).map_err(account::AccountError::message)?;
        state.account.lock().await.verify(code).await
    }
    #[tauri::command]
    async fn account_logout(
        state: tauri::State<'_, AppState>,
    ) -> Result<(), account::AccountError> {
        let _busy = BusyGuard::begin(&state.busy).map_err(account::AccountError::message)?;
        state.clear_discovery()?;
        state.account.lock().await.logout().await
    }
    #[tauri::command]
    async fn account_channels(
        state: tauri::State<'_, AppState>,
    ) -> Result<Vec<account::Channel>, account::AccountError> {
        let _busy = BusyGuard::begin(&state.busy).map_err(account::AccountError::message)?;
        state.clear_discovery()?;
        state.account.lock().await.channels().await
    }
    #[tauri::command]
    async fn discover_models(
        state: tauri::State<'_, AppState>,
        client: models::Client,
        channel_id: u64,
    ) -> Result<models::DiscoveryResponse, account::AccountError> {
        let _busy = BusyGuard::begin(&state.busy).map_err(account::AccountError::message)?;
        state.clear_discovery()?;
        let (key_id, api_key) = state
            .account
            .lock()
            .await
            .key_for_channel(channel_id, client)
            .await?;
        let input = models::DiscoveryInput {
            client,
            api_key,
            base_url: account::ORIGIN.to_owned(),
        };
        let session = models::DiscoverySession::new(
            models::discover(input)
                .await
                .map_err(account::AccountError::message)?,
        );
        let response = session.response();
        *state
            .discovery
            .lock()
            .map_err(|_| account::AccountError::message("模型列表状态异常。"))? =
            Some(ChannelDiscovery {
                channel_id,
                key_id,
                session,
            });
        Ok(response)
    }
    #[tauri::command]
    async fn preview_config(
        state: tauri::State<'_, AppState>,
        input: models::SelectionInput,
    ) -> Result<capabilities::SetupPreview, String> {
        let validated = state
            .discovery
            .lock()
            .map_err(|_| "模型列表状态异常。")?
            .as_ref()
            .ok_or("请先获取可用模型。")?
            .session
            .prepare(&input)?;
        let paths = state.paths.clone();
        tauri::async_runtime::spawn_blocking(move || capabilities::preview(&paths, &validated))
            .await
            .map_err(|_| "无法检查导入设置。".to_string())?
    }
    #[tauri::command]
    async fn import_config(
        state: tauri::State<'_, AppState>,
        input: models::SelectionInput,
    ) -> Result<adapter::ImportResult, account::AccountError> {
        let _busy = BusyGuard::begin(&state.busy).map_err(account::AccountError::message)?;
        let (channel_id, key_id, validated) = {
            let guard = state
                .discovery
                .lock()
                .map_err(|_| account::AccountError::message("模型列表状态异常。"))?;
            let discovery = guard
                .as_ref()
                .ok_or_else(|| account::AccountError::message("请先获取可用模型。"))?;
            (
                discovery.channel_id,
                discovery.key_id,
                discovery
                    .session
                    .prepare(&input)
                    .map_err(account::AccountError::message)?,
            )
        };
        let mut account = state.account.lock().await;
        account.check_channel(channel_id, validated.client).await?;
        if account.read_key(channel_id, key_id).await? != validated.api_key {
            return Err(account::AccountError::message(
                "渠道密钥已变更，请重新获取模型。",
            ));
        }
        drop(account);
        let paths = state.paths.clone();
        let result =
            tauri::async_runtime::spawn_blocking(move || adapter::apply(&paths, validated))
                .await
                .map_err(|_| account::AccountError::message("导入失败，请检查客户端配置。"))?
                .map_err(account::AccountError::message)?;
        state.clear_discovery()?;
        Ok(result)
    }
    #[tauri::command]
    fn restore_config(
        state: tauri::State<'_, AppState>,
        client: models::Client,
        review_id: String,
        overwrite_modified: bool,
    ) -> Result<restore::RestoreResult, String> {
        let _busy = BusyGuard::begin(&state.busy)?;
        let result = restore::apply(&state.paths, client, &review_id, overwrite_modified)?;
        *state.discovery.lock().map_err(|_| "模型列表状态异常。")? = None;
        Ok(result)
    }
    #[tauri::command]
    fn restore_points(state: tauri::State<'_, AppState>) -> Vec<restore::RestorePoint> {
        restore::list(&state.paths)
    }
    fn startup_error(message: &str) -> ! {
        #[cfg(windows)]
        {
            use windows_sys::Win32::UI::WindowsAndMessaging::{MessageBoxW, MB_ICONERROR, MB_OK};
            let title: Vec<u16> = "牛牛 AI 连接器\0".encode_utf16().collect();
            let body: Vec<u16> = message.encode_utf16().chain(std::iter::once(0)).collect();
            // Both buffers are NUL-terminated and remain alive during the synchronous dialog.
            unsafe {
                MessageBoxW(
                    std::ptr::null_mut(),
                    body.as_ptr(),
                    title.as_ptr(),
                    MB_OK | MB_ICONERROR,
                );
            }
        }
        eprintln!("{message}");
        std::process::exit(1)
    }

    pub fn run() {
        #[cfg(windows)]
        if tauri::webview_version().is_err() {
            startup_error("此电脑缺少 Microsoft Edge WebView2 Runtime，暂时无法打开窗口。\n\n请按压缩包内《使用说明》的链接安装 WebView2，然后重新打开 牛牛 AI 连接器。连接器本身无需安装。");
        }
        let paths = storage::Paths::discover().unwrap_or_else(|error| startup_error(&error));
        let mut account =
            account::Account::new().unwrap_or_else(|_| startup_error("无法初始化官网连接。"));
        account.store = login_store::LoginStore::for_paths(&paths);
        if let Err(error) = tauri::Builder::default()
            .manage(AppState {
                paths,
                busy: Mutex::new(false),
                account: tokio::sync::Mutex::new(account),
                discovery: Mutex::new(None),
            })
            .invoke_handler(tauri::generate_handler![
                app_status,
                account_user,
                login_info,
                auto_login,
                forget_login,
                account_login,
                account_verify,
                account_logout,
                account_channels,
                discover_models,
                import_config,
                preview_config,
                open_codex_terminal,
                restore_config,
                restore_points
            ])
            .run(tauri::generate_context!())
        {
            startup_error(&format!("无法启动 牛牛 AI 连接器：{error}"));
        }
    }
}
#[cfg(feature = "desktop")]
pub use desktop::run;
