use crate::login_store::{LoginStore, SavedLogin};
use crate::models::Client;
use chrono::{DateTime, Utc};
use reqwest::{RequestBuilder, StatusCode};
use serde::{de::DeserializeOwned, Deserialize, Serialize};
use serde_json::{json, Value};
use std::time::Duration;

pub const ORIGIN: &str = "https://api.niuniuai3.cn";

#[derive(Debug, Serialize)]
pub struct AccountError {
    kind: &'static str,
    message: String,
    #[serde(skip)]
    status: Option<StatusCode>,
}

impl AccountError {
    pub fn message(text: impl Into<String>) -> Self {
        Self {
            kind: "error",
            message: text.into(),
            status: None,
        }
    }
    fn signed_out() -> Self {
        Self {
            kind: "signedOut",
            ..Self::message("登录已失效，请重新登录牛牛账号。")
        }
    }
    fn invalid_response() -> Self {
        Self::message("官网返回的数据不完整，请重试。")
    }
    fn channel_changed() -> Self {
        Self {
            kind: "channelChanged",
            ..Self::message("渠道权限或客户端支持已变更，请刷新并重新选择渠道。")
        }
    }
    fn from_response(status: StatusCode, body: &Value) -> Self {
        let reason = body["reason"].as_str().unwrap_or_default();
        let mut error = Self::message(match reason {
            "INVALID_CREDENTIALS" => "官网邮箱或密码不正确，请重新输入。".into(),
            "USER_NOT_ACTIVE" => "这个牛牛账号已停用，请联系官网客服。".into(),
            "TOTP_INVALID_CODE" => "验证码不正确，请输入验证器中当前的六位数字。".into(),
            s if s.contains("CAPTCHA") || s.contains("TURNSTILE") => {
                "官网目前要求完成人机验证。请通过官网登录并查看手动接入说明。".into()
            }
            s if s.starts_with("IDEMPOTENCY_") && status == StatusCode::CONFLICT => {
                "渠道密钥正在创建，请稍后重新获取模型。".into()
            }
            _ => match status.as_u16() {
                401 => "身份验证失败，请检查登录信息。".into(),
                403 => "官网拒绝了此操作，请检查账号或渠道权限。".into(),
                429 => "操作过于频繁，请稍后再试。".into(),
                400 | 422 => "官网未接受这次请求，请检查输入后重试。".into(),
                code => format!("暂时无法完成官网请求（HTTP {code}），请稍后重试。"),
            },
        });
        if body["message"].as_str() == Some("Invalid or expired 2FA session") {
            error.kind = "challengeExpired";
            error.message = "两步验证已过期，请重新输入邮箱和密码。".into();
        }
        if reason == "INVALID_CREDENTIALS" {
            error.kind = "invalidCredentials";
        }
        error.status = Some(status);
        error
    }
}

#[derive(Clone, Deserialize, Serialize)]
pub struct User {
    pub id: u64,
    pub email: String,
}

#[derive(Serialize)]
#[serde(tag = "state", rename_all = "camelCase")]
pub enum LoginResult {
    Verify {
        email: String,
    },
    SignedIn {
        user: User,
        #[serde(skip_serializing_if = "Option::is_none")]
        warning: Option<String>,
    },
}

#[derive(Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LoginOptions {
    pub remember_password: bool,
    pub auto_login: bool,
}

enum AfterLogin {
    Keep,
    Forget,
    Save(SavedLogin),
}

#[derive(Deserialize)]
struct Tokens {
    access_token: String,
    #[serde(default)]
    refresh_token: String,
}
#[derive(Deserialize)]
#[serde(untagged)]
enum LoginResponse {
    Verify {
        requires_2fa: bool,
        temp_token: String,
        user_email_masked: String,
    },
    Authenticated {
        user: User,
        #[serde(flatten)]
        tokens: Tokens,
    },
}
enum LoginState {
    SignedOut,
    Challenge(String),
    SignedIn(User, Tokens),
}

#[derive(Deserialize)]
struct Group {
    id: u64,
    name: String,
    platform: String,
    status: String,
    #[serde(default)]
    claude_code_only: bool,
    #[serde(default)]
    allow_messages_dispatch: bool,
}

#[derive(Serialize)]
pub struct Channel {
    pub id: u64,
    name: String,
    platform: String,
    pub clients: Vec<Client>,
}

impl From<Group> for Channel {
    fn from(group: Group) -> Self {
        // Connect offers only CLI and the local Desktop Code entry for Claude channels.
        let clients = Client::ALL
            .into_iter()
            .filter(|client| {
                if group.platform == "anthropic" || group.claude_code_only {
                    return matches!(client, Client::Claude | Client::ClaudeDesktop);
                }
                match group.platform.as_str() {
                    "typesafe" => false,
                    "openai" => client.is_codex() || group.allow_messages_dispatch,
                    "gemini" => client.is_codex(),
                    _ => true,
                }
            })
            .collect();
        Self {
            id: group.id,
            name: group.name,
            platform: group.platform,
            clients,
        }
    }
}

#[derive(Deserialize)]
struct KeyInfo {
    id: u64,
    user_id: u64,
    group_id: Option<u64>,
    name: String,
    status: String,
    quota: f64,
    quota_used: f64,
    expires_at: Option<DateTime<Utc>>,
}
impl KeyInfo {
    fn belongs_to(&self, owner: u64, group: u64) -> bool {
        self.id > 0 && self.user_id == owner && self.group_id == Some(group)
    }
    fn check(&self) -> Result<(), AccountError> {
        let problem =
            if self.status == "expired" || self.expires_at.is_some_and(|date| date <= Utc::now()) {
                "已过期"
            } else if self.status == "quota_exhausted"
                || (self.quota > 0.0 && self.quota_used >= self.quota)
            {
                "额度已用完"
            } else if self.status != "active" {
                "已停用"
            } else {
                return Ok(());
            };
        Err(AccountError::message(format!(
            "渠道密钥{problem}，请在官网「API 密钥」中调整后重试。"
        )))
    }
}

#[derive(Deserialize)]
struct KeyDetail {
    #[serde(flatten)]
    info: KeyInfo,
    key: String,
}
#[derive(Deserialize)]
struct KeyPage {
    items: Vec<KeyInfo>,
    page: u32,
    pages: u32,
}
#[derive(Deserialize)]
struct CreatedKey {
    id: u64,
    user_id: u64,
    group_id: Option<u64>,
}

struct Reply<T> {
    data: T,
    replayed: bool,
}

// Only this process holds the website session. IPC accepts channel IDs, never
// an origin, access token or model API key from the webview.
pub struct Account {
    http: reqwest::Client,
    origin: String,
    login: LoginState,
    pub store: LoginStore,
    after_login: AfterLogin,
}

impl Account {
    pub fn new() -> Result<Self, AccountError> {
        Self::with_origin(ORIGIN)
    }
    pub fn user(&self) -> Option<User> {
        self.session().ok().map(|(user, _)| user.clone())
    }
    fn with_origin(origin: &str) -> Result<Self, AccountError> {
        let http = reqwest::Client::builder()
            .timeout(Duration::from_secs(18))
            .redirect(reqwest::redirect::Policy::none())
            .user_agent(concat!("Niuniu-AI-Connect/", env!("CARGO_PKG_VERSION")))
            .build()
            .map_err(|_| AccountError::message("无法初始化官网连接。"))?;
        Ok(Self {
            http,
            origin: origin.into(),
            login: LoginState::SignedOut,
            store: LoginStore::default(),
            after_login: AfterLogin::Keep,
        })
    }
    fn url(&self, route: &str) -> String {
        format!("{}/api/v1/{route}", self.origin)
    }

    async fn send<T: DeserializeOwned>(request: RequestBuilder) -> Result<T, AccountError> {
        Ok(Self::send_reply(request).await?.data)
    }
    async fn send_reply<T: DeserializeOwned>(
        request: RequestBuilder,
    ) -> Result<Reply<T>, AccountError> {
        let network_error = || AccountError::message("无法连接牛牛官网，请检查网络后重试。");
        let mut response = request
            .header("Accept-Language", "zh-CN")
            .header("Accept", "application/json")
            .send()
            .await
            .map_err(|_| network_error())?;
        let status = response.status();
        let replayed = response
            .headers()
            .get("x-idempotency-replayed")
            .is_some_and(|v| v == "true");
        let mut bytes = Vec::new();
        while let Some(chunk) = response.chunk().await.map_err(|_| network_error())? {
            if bytes.len() + chunk.len() > 4 * 1024 * 1024 {
                return Err(AccountError::invalid_response());
            }
            bytes.extend_from_slice(&chunk);
        }
        let mut body: Value = serde_json::from_slice(&bytes).unwrap_or(Value::Null);
        if !status.is_success() || body["code"].as_i64().is_some_and(|code| code != 0) {
            return Err(AccountError::from_response(status, &body));
        }
        if body["code"].as_i64() != Some(0) {
            return Err(AccountError::invalid_response());
        }
        let data = serde_json::from_value(body["data"].take())
            .map_err(|_| AccountError::invalid_response())?;
        Ok(Reply { data, replayed })
    }

    pub async fn manual_login(
        &mut self,
        email: String,
        password: Option<String>,
        options: LoginOptions,
    ) -> Result<LoginResult, AccountError> {
        let email = email.trim().to_owned();
        let password = match password.filter(|p| !p.is_empty()) {
            Some(p) => p,
            None => {
                let mut saved = self
                    .store
                    .load()
                    .map_err(AccountError::message)?
                    .filter(|s| s.email.eq_ignore_ascii_case(&email))
                    .ok_or_else(|| AccountError::message("请输入这个账号的官网密码。"))?;
                std::mem::take(&mut saved.password)
            }
        };
        let saved = SavedLogin {
            email,
            password,
            auto_login: options.auto_login,
        };
        self.password_login(saved, Some(options.remember_password || options.auto_login))
            .await
    }

    pub async fn auto_login(&mut self) -> Result<Option<LoginResult>, AccountError> {
        if let Some(user) = self.user() {
            return Ok(Some(LoginResult::SignedIn {
                user,
                warning: None,
            }));
        }
        let Some(saved) = self
            .store
            .load()
            .map_err(AccountError::message)?
            .filter(|s| s.auto_login)
        else {
            return Ok(None);
        };
        let email = saved.email.clone();
        let response = self.password_login(saved, None).await;
        if response
            .as_ref()
            .is_err_and(|e| e.kind == "invalidCredentials")
        {
            self.store
                .disable_auto_for(&email)
                .map_err(AccountError::message)?;
        }
        response.map(Some)
    }

    #[cfg(test)]
    async fn login(
        &mut self,
        email: String,
        password: String,
    ) -> Result<LoginResult, AccountError> {
        self.manual_login(email, Some(password), LoginOptions::default())
            .await
    }

    async fn password_login(
        &mut self,
        saved: SavedLogin,
        remember: Option<bool>,
    ) -> Result<LoginResult, AccountError> {
        if matches!(self.login, LoginState::SignedIn(..)) {
            return Err(AccountError::message("请先退出当前账号。"));
        }
        self.login = LoginState::SignedOut;
        self.after_login = AfterLogin::Keep;
        let response = Self::send(
            self.http
                .post(self.url("auth/login"))
                .json(&json!({"email": &saved.email, "password": &saved.password})),
        )
        .await?;
        self.after_login = match remember {
            Some(true) => AfterLogin::Save(saved),
            Some(false) => AfterLogin::Forget,
            None => AfterLogin::Keep,
        };
        self.finish_login(response)
    }
    pub async fn verify(&mut self, code: String) -> Result<LoginResult, AccountError> {
        let LoginState::Challenge(token) = &self.login else {
            return Err(AccountError::signed_out());
        };
        if code.len() != 6 || !code.bytes().all(|b| b.is_ascii_digit()) {
            return Err(AccountError::message("请输入验证器中的六位数字。"));
        }
        let response = Self::send(
            self.http
                .post(self.url("auth/login/2fa"))
                .json(&json!({"temp_token": token, "totp_code": code})),
        )
        .await;
        if response
            .as_ref()
            .is_err_and(|err| err.kind == "challengeExpired")
        {
            self.login = LoginState::SignedOut;
            self.after_login = AfterLogin::Keep;
        }
        self.finish_login(response?)
    }
    fn finish_login(&mut self, response: LoginResponse) -> Result<LoginResult, AccountError> {
        match response {
            LoginResponse::Verify {
                requires_2fa: true,
                temp_token,
                user_email_masked,
            } if !temp_token.is_empty() => {
                self.login = LoginState::Challenge(temp_token);
                Ok(LoginResult::Verify {
                    email: user_email_masked,
                })
            }
            LoginResponse::Authenticated { user, tokens }
                if user.id > 0 && !tokens.access_token.is_empty() =>
            {
                self.login = LoginState::SignedIn(user.clone(), tokens);
                let saved = match std::mem::replace(&mut self.after_login, AfterLogin::Keep) {
                    AfterLogin::Save(mut login) => {
                        login.email = user.email.clone();
                        self.store.save(&login)
                    }
                    AfterLogin::Forget => self.store.forget(),
                    AfterLogin::Keep => Ok(()),
                };
                Ok(LoginResult::SignedIn {
                    user,
                    warning: saved.err().map(|e| format!("已登录。登录偏好未保存：{e}")),
                })
            }
            _ => {
                self.after_login = AfterLogin::Keep;
                self.login = LoginState::SignedOut;
                Err(AccountError::invalid_response())
            }
        }
    }
    pub async fn logout(&mut self) -> Result<(), AccountError> {
        self.after_login = AfterLogin::Keep;
        let disable = match self.user() {
            Some(user) => self.store.disable_auto_for(&user.email),
            None => self.store.disable_auto(),
        };
        if let LoginState::SignedIn(_, tokens) =
            std::mem::replace(&mut self.login, LoginState::SignedOut)
        {
            if !tokens.refresh_token.is_empty() {
                Self::send::<Value>(
                    self.http
                        .post(self.url("auth/logout"))
                        .json(&json!({"refresh_token": tokens.refresh_token})),
                )
                .await
                .map_err(|_| AccountError::message("本机已退出，官网暂时无法确认会话注销。"))?;
            }
        }
        disable.map_err(AccountError::message)
    }
    fn session(&self) -> Result<(&User, &Tokens), AccountError> {
        match &self.login {
            LoginState::SignedIn(user, tokens) => Ok((user, tokens)),
            _ => Err(AccountError::signed_out()),
        }
    }
    async fn authorized<T: DeserializeOwned>(
        &mut self,
        request: RequestBuilder,
    ) -> Result<T, AccountError> {
        Ok(self.authorized_reply(request).await?.data)
    }
    async fn authorized_reply<T: DeserializeOwned>(
        &mut self,
        request: RequestBuilder,
    ) -> Result<Reply<T>, AccountError> {
        let (_, tokens) = self.session()?;
        let first = request
            .try_clone()
            .ok_or_else(AccountError::invalid_response)?;
        let result = Self::send_reply(first.bearer_auth(&tokens.access_token)).await;
        if !result
            .as_ref()
            .is_err_and(|err| err.status == Some(StatusCode::UNAUTHORIZED))
        {
            return result;
        }
        if tokens.refresh_token.is_empty() {
            self.login = LoginState::SignedOut;
            return Err(AccountError::signed_out());
        }
        let refresh = Self::send::<Tokens>(
            self.http
                .post(self.url("auth/refresh"))
                .json(&json!({"refresh_token": tokens.refresh_token})),
        )
        .await;
        let refreshed = match refresh {
            Ok(tokens) if !tokens.access_token.is_empty() && !tokens.refresh_token.is_empty() => {
                tokens
            }
            Ok(_) => return Err(AccountError::invalid_response()),
            Err(err)
                if !matches!(
                    err.status,
                    Some(StatusCode::UNAUTHORIZED | StatusCode::FORBIDDEN)
                ) =>
            {
                return Err(err)
            }
            Err(_) => {
                self.login = LoginState::SignedOut;
                return Err(AccountError::signed_out());
            }
        };
        let retry = request.bearer_auth(&refreshed.access_token);
        let user = self.session()?.0.clone();
        self.login = LoginState::SignedIn(user, refreshed);
        let result = Self::send_reply(retry).await;
        if result
            .as_ref()
            .is_err_and(|err| err.status == Some(StatusCode::UNAUTHORIZED))
        {
            self.login = LoginState::SignedOut;
            return Err(AccountError::signed_out());
        }
        result
    }
    pub async fn channels(&mut self) -> Result<Vec<Channel>, AccountError> {
        let groups: Vec<Group> = self
            .authorized(self.http.get(self.url("groups/available")))
            .await?;
        Ok(groups
            .into_iter()
            .filter(|g| g.status == "active" && g.id > 0)
            .map(Channel::from)
            .collect())
    }
    pub async fn check_channel(&mut self, group: u64, client: Client) -> Result<(), AccountError> {
        if !self
            .channels()
            .await?
            .iter()
            .any(|g| g.id == group && g.clients.contains(&client))
        {
            return Err(AccountError::channel_changed());
        }
        Ok(())
    }
    pub async fn key_for_channel(
        &mut self,
        group: u64,
        client: Client,
    ) -> Result<(u64, String), AccountError> {
        let owner = self.session()?.0.id;
        let name = format!("牛牛 AI Connect · 渠道 #{group}");
        let first_operation = format!("niuniu-connect-{owner}-{group}");
        let mut operation = first_operation.clone();
        let mut deleted = std::collections::HashSet::new();
        loop {
            self.check_channel(group, client).await?;
            if let Some(id) = self.existing_key_id(owner, group, &name).await? {
                return Ok((id, self.read_key(group, id).await?));
            }
            let create = self
                .http
                .post(self.url("keys"))
                .header("Idempotency-Key", &operation)
                .json(&json!({"name": name, "group_id": group}));
            let reply: Reply<CreatedKey> = self.authorized_reply(create).await?;
            let key = reply.data;
            if key.id == 0 || key.user_id != owner || key.group_id != Some(group) {
                return Err(AccountError::invalid_response());
            }
            match self.read_key(group, key.id).await {
                Ok(secret) => return Ok((key.id, secret)),
                // A prior creation receipt can outlive a key deleted via the site.
                // Only a confirmed stale replay starts a new operation. Re-list
                // first so we respect intervening creations and disabled keys.
                Err(err)
                    if reply.replayed
                        && err.status == Some(StatusCode::NOT_FOUND)
                        && deleted.insert(key.id) =>
                {
                    operation = format!("{first_operation}-after-{}", key.id);
                }
                Err(err) => return Err(err),
            }
        }
    }
    async fn existing_key_id(
        &mut self,
        owner: u64,
        group: u64,
        name: &str,
    ) -> Result<Option<u64>, AccountError> {
        let mut keys = Vec::new();
        let mut page = 1;
        loop {
            let request = self.http.get(self.url("keys")).query(&[
                ("group_id", group),
                ("page_size", 100),
                ("page", u64::from(page)),
            ]);
            let result: KeyPage = self.authorized(request).await?;
            if result.page != page
                || result.pages < page
                || (page < result.pages && result.items.is_empty())
                || result.items.iter().any(|k| !k.belongs_to(owner, group))
            {
                return Err(AccountError::invalid_response());
            }
            keys.extend(result.items);
            if page == result.pages {
                break;
            }
            page += 1;
        }
        keys.sort_by_key(|k| k.id);
        if let Some(existing) = keys
            .iter()
            .find(|k| k.name == name)
            .or_else(|| keys.iter().find(|k| k.check().is_ok()))
            .or_else(|| keys.first())
        {
            existing.check()?;
            return Ok(Some(existing.id));
        }
        Ok(None)
    }
    pub async fn read_key(&mut self, group: u64, key_id: u64) -> Result<String, AccountError> {
        let owner = self.session()?.0.id;
        let detail: KeyDetail = self
            .authorized(self.http.get(self.url(&format!("keys/{key_id}"))))
            .await
            .map_err(|err| {
                if err.status == Some(StatusCode::NOT_FOUND) {
                    AccountError {
                        message: "渠道密钥已删除，请重新获取模型。".into(),
                        ..err
                    }
                } else {
                    err
                }
            })?;
        if detail.info.id != key_id
            || !detail.info.belongs_to(owner, group)
            || detail.key.trim().is_empty()
        {
            return Err(AccountError::invalid_response());
        }
        detail.info.check()?;
        Ok(detail.key)
    }
}

#[cfg(test)]
#[path = "account_tests.rs"]
mod tests;
