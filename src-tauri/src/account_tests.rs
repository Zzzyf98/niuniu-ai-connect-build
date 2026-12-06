use super::*;
use std::io::{BufRead, BufReader, Read, Write};
use std::net::TcpListener;
use std::thread;

#[test]
fn new_connector_starts_signed_out_at_the_official_https_origin() {
    let account = Account::new().unwrap();
    assert_eq!(
        account.url("auth/login"),
        "https://api.niuniuai3.cn/api/v1/auth/login"
    );
    assert!(account.user().is_none());
}

struct Call {
    path: String,
    method: String,
    headers: std::collections::HashMap<String, String>,
    body: Value,
}
impl Call {
    fn bearer(&self) -> &str {
        self.headers
            .get("authorization")
            .map(String::as_str)
            .unwrap_or("")
    }
}
fn fixture(
    count: usize,
    replies: impl Fn(usize, Call) -> (u16, Value) + Send + 'static,
) -> (Account, thread::JoinHandle<()>) {
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let account =
        Account::with_origin(&format!("http://{}", listener.local_addr().unwrap())).unwrap();
    let server = thread::spawn(move || {
        for index in 0..count {
            let (mut stream, _) = listener.accept().unwrap();
            let mut reader = BufReader::new(&stream);
            let mut first = String::new();
            reader.read_line(&mut first).unwrap();
            let mut fields = first.split_whitespace();
            let method = fields.next().unwrap().to_owned();
            let path = fields
                .next()
                .unwrap()
                .strip_prefix("/api/v1/")
                .unwrap()
                .to_owned();
            let mut headers = std::collections::HashMap::new();
            loop {
                let mut line = String::new();
                reader.read_line(&mut line).unwrap();
                if line == "\r\n" {
                    break;
                }
                let (name, value) = line.trim_end().split_once(':').unwrap();
                headers.insert(name.to_ascii_lowercase(), value.trim().to_owned());
            }
            let length = headers
                .get("content-length")
                .and_then(|s| s.parse().ok())
                .unwrap_or(0);
            let mut bytes = vec![0; length];
            reader.read_exact(&mut bytes).unwrap();
            let body = if bytes.is_empty() {
                Value::Null
            } else {
                serde_json::from_slice(&bytes).unwrap()
            };
            let (status, response) = replies(
                index,
                Call {
                    path,
                    method,
                    headers,
                    body,
                },
            );
            let replay_header = if response["fixture_replayed"] == true {
                "X-Idempotency-Replayed: true\r\n"
            } else {
                ""
            };
            let response = response.to_string();
            write!(stream, "HTTP/1.1 {status} Response\r\n{replay_header}Content-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{response}", response.len()).unwrap();
        }
    });
    (account, server)
}
fn ok(data: Value) -> (u16, Value) {
    (200, json!({"code":0,"data":data}))
}
fn login_response() -> (u16, Value) {
    ok(
        json!({"access_token":"test-access","refresh_token":"test-refresh","user":{"id":41,"email":"user@example.invalid"}}),
    )
}

#[tokio::test]
async fn both_claude_channel_variants_have_only_the_two_code_entries() {
    let (mut account, server) = fixture(8, |i, call| {
        if i == 0 {
            return login_response();
        }
        assert_eq!(call.path, "groups/available");
        ok(json!([
            {"id":32,"name":"Claude Kiro","platform":"anthropic","status":"active"},
            {"id":33,"name":"Claude Max","platform":"anthropic","status":"active","claude_code_only":true}
        ]))
    });
    account
        .login("user@example.invalid".into(), "fixture".into())
        .await
        .unwrap();
    let channels = account.channels().await.unwrap();
    assert_eq!(channels.len(), 2);
    for channel in channels {
        assert_eq!(channel.clients, [Client::ClaudeDesktop, Client::Claude]);
        for client in [Client::Codex, Client::CodexDesktop, Client::ClaudeVscode] {
            assert_eq!(
                account
                    .key_for_channel(channel.id, client)
                    .await
                    .unwrap_err()
                    .kind,
                "channelChanged"
            );
        }
    }
    server.join().unwrap();
}

#[cfg(any(windows, target_os = "macos"))]
#[tokio::test]
async fn password_is_only_saved_after_2fa_and_logout_turns_off_auto_login() {
    let dir = tempfile::tempdir().unwrap();
    let secret = " fixture password with spaces ";
    let email = "user@example.invalid";
    let (mut account, server) = fixture(6, move |i, r| match i {
        0 => {
            assert_eq!(r.body["password"], secret);
            ok(json!({"requires_2fa":true,"temp_token":"fixture","user_email_masked":"u***"}))
        }
        1 => (400, json!({"code":400,"reason":"TOTP_INVALID_CODE"})),
        2 => login_response(),
        3 | 5 => {
            assert_eq!(r.path, "auth/logout");
            ok(json!({}))
        }
        4 => {
            assert_eq!(r.body["password"], secret);
            login_response()
        }
        _ => unreachable!(),
    });
    account.store = LoginStore::isolated(dir.path());
    let opts = LoginOptions {
        remember_password: true,
        auto_login: true,
    };
    assert!(matches!(
        account
            .manual_login(email.into(), Some(secret.into()), opts)
            .await
            .unwrap(),
        LoginResult::Verify { .. }
    ));
    assert!(account.store.load().unwrap().is_none());
    assert!(account.verify("123456".into()).await.is_err());
    assert!(account.store.load().unwrap().is_none());
    assert!(matches!(
        account.verify("654321".into()).await.unwrap(),
        LoginResult::SignedIn { warning: None, .. }
    ));
    #[cfg(windows)]
    {
        let bytes = std::fs::read(dir.path().join("login-v1.dpapi")).unwrap();
        assert!(!bytes.windows(secret.len()).any(|w| w == secret.as_bytes()));
    }
    assert_eq!(account.store.load().unwrap().unwrap().password, secret);
    assert_eq!(
        serde_json::to_value(account.store.info().unwrap()).unwrap(),
        json!({"supported":true,"email":email,"autoLogin":true})
    );
    account.logout().await.unwrap();
    assert!(account.auto_login().await.unwrap().is_none());
    assert!(account
        .manual_login(
            "another@example.invalid".into(),
            None,
            LoginOptions::default()
        )
        .await
        .is_err());
    account
        .manual_login(email.into(), None, LoginOptions::default())
        .await
        .unwrap();
    assert!(account.store.load().unwrap().is_none());
    account.logout().await.unwrap();
    server.join().unwrap();
}

#[cfg(any(windows, target_os = "macos"))]
#[tokio::test]
async fn automatic_login_respects_challenges_network_errors_and_changed_passwords() {
    let dir = tempfile::tempdir().unwrap();
    let (mut account, server) = fixture(3, |i, r| {
        assert_eq!(r.path, "auth/login");
        assert_eq!(r.body["password"], "fixture-secret");
        match i {
            0 => (503, json!({"code":503})),
            1 => ok(json!({"requires_2fa":true,"temp_token":"fixture","user_email_masked":"u***"})),
            2 => (401, json!({"code":401,"reason":"INVALID_CREDENTIALS"})),
            _ => unreachable!(),
        }
    });
    account.store = LoginStore::isolated(dir.path());
    let saved = SavedLogin {
        email: "user@example.invalid".into(),
        password: "fixture-secret".into(),
        auto_login: true,
    };
    account.store.save(&saved).unwrap();
    assert!(account.auto_login().await.is_err());
    assert!(account.store.info().unwrap().auto_login);
    assert!(matches!(
        account.auto_login().await.unwrap(),
        Some(LoginResult::Verify { .. })
    ));
    assert!(account.user().is_none());
    // Close the app during a challenge, then reopen with a now-stale password.
    let mut reopened = Account::with_origin(&account.origin).unwrap();
    reopened.store = account.store.clone();
    assert!(reopened.auto_login().await.is_err());
    assert!(!reopened.store.info().unwrap().auto_login);
    reopened.store.forget().unwrap();
    assert!(reopened.store.info().unwrap().email.is_none());
    server.join().unwrap();
}
fn groups() -> (u16, Value) {
    ok(json!([
        {"id":7,"name":"GPT 测试","platform":"openai","status":"active"},
        {"id":8,"name":"Claude 测试","platform":"anthropic","status":"active","claude_code_only":true},
        {"id":9,"name":"停用","platform":"openai","status":"inactive"}
    ]))
}
fn key(id: u64) -> Value {
    json!({"id":id,"name":"existing","group_id":7,"user_id":41,"status":"active","quota":10.0,"quota_used":1.0,
        "key":"test-channel-key","ip_whitelist":["192.0.2.1"],"expires_at":null})
}

#[tokio::test]
async fn website_login_2fa_refresh_and_logout_disclose_only_user_identity() {
    let (mut account, server) = fixture(8, |i, r| match i {
        0 => {
            assert_eq!(r.path, "auth/login");
            assert_eq!(
                r.body,
                json!({"email":"user@example.invalid","password":"  test pass  "})
            );
            ok(
                json!({"requires_2fa":true,"temp_token":"test-challenge","user_email_masked":"u***@example.invalid"}),
            )
        }
        1 | 2 => {
            assert_eq!(r.path, "auth/login/2fa");
            assert_eq!(r.body["temp_token"], "test-challenge");
            if i == 1 {
                (400, json!({"code":400,"reason":"TOTP_INVALID_CODE"}))
            } else {
                login_response()
            }
        }
        3 => {
            assert_eq!(r.path, "groups/available");
            assert_eq!(r.bearer(), "Bearer test-access");
            (401, json!({"code":401}))
        }
        4 => {
            assert_eq!(r.path, "auth/refresh");
            assert_eq!(r.body["refresh_token"], "test-refresh");
            ok(json!({"access_token":"rotated-access","refresh_token":"rotated-refresh"}))
        }
        5 | 6 => {
            assert_eq!(r.path, "groups/available");
            assert_eq!(r.bearer(), "Bearer rotated-access");
            groups()
        }
        7 => {
            assert_eq!(r.path, "auth/logout");
            assert_eq!(r.body["refresh_token"], "rotated-refresh");
            ok(json!({"message":"Logged out successfully"}))
        }
        _ => unreachable!(),
    });
    let first = account
        .login(" user@example.invalid ".into(), "  test pass  ".into())
        .await
        .unwrap();
    assert_eq!(
        serde_json::to_value(first).unwrap(),
        json!({"state":"verify","email":"u***@example.invalid"})
    );
    assert!(account.channels().await.is_err());
    assert!(account.verify("123456".into()).await.is_err());
    let verified = account.verify("654321".into()).await.unwrap();
    assert_eq!(
        serde_json::to_value(verified).unwrap(),
        json!({"state":"signedIn","user":{"id":41,"email":"user@example.invalid"}})
    );
    let channels = account.channels().await.unwrap();
    assert_eq!(channels.len(), 2);
    assert!(
        channels[0].clients.contains(&Client::Codex)
            && !channels[0].clients.contains(&Client::Claude)
    );
    assert_eq!(
        channels[1].clients,
        vec![Client::ClaudeDesktop, Client::Claude]
    );
    assert!(account.key_for_channel(9, Client::Codex).await.is_err());
    account.logout().await.unwrap();
    assert!(account.channels().await.is_err());
    server.join().unwrap();
}

#[tokio::test]
async fn first_use_creates_once_and_reads_current_detail_even_after_uncertain_post() {
    let (mut account, server) = fixture(11, |i, r| {
        if i == 0 {
            return login_response();
        }
        assert_eq!(r.bearer(), "Bearer test-access");
        match i {
            1 | 4 | 8 => {
                assert_eq!(r.path, "groups/available");
                groups()
            }
            2 | 5 | 9 => {
                assert!(r.path.starts_with("keys?group_id=7&"));
                ok(json!({"items":if i == 9 { vec![key(12)] } else { vec![] }, "page":1,"pages":1}))
            }
            3 | 6 => {
                assert_eq!(r.method, "POST");
                assert_eq!(r.path, "keys");
                assert_eq!(r.headers["idempotency-key"], "niuniu-connect-41-7");
                assert_eq!(
                    r.body,
                    json!({"name":"牛牛 AI Connect · 渠道 #7","group_id":7})
                );
                if i == 3 {
                    (503, json!({"code":503}))
                } else {
                    ok(json!({"id":12,"user_id":41,"group_id":7,"key":"redacted"}))
                }
            }
            7 | 10 => {
                assert_eq!(r.path, "keys/12");
                ok(key(12))
            }
            _ => unreachable!(),
        }
    });
    account
        .login("user@example.invalid".into(), "test".into())
        .await
        .unwrap();
    assert!(account.key_for_channel(7, Client::Codex).await.is_err());
    for _ in 0..2 {
        assert_eq!(
            account.key_for_channel(7, Client::Codex).await.unwrap(),
            (12, "test-channel-key".into())
        );
    }
    server.join().unwrap();
}

#[tokio::test]
async fn deleted_key_receipt_is_replaced_only_after_confirming_the_channel_is_still_empty() {
    let (mut account, server) = fixture(9, |i, r| match i {
        0 => login_response(),
        1 | 5 => groups(),
        2 | 6 => ok(json!({"items":[],"page":1,"pages":1})),
        3 => {
            assert_eq!(r.headers["idempotency-key"], "niuniu-connect-41-7");
            (
                200,
                json!({"code":0,"fixture_replayed":true,"data":{"id":12,"user_id":41,"group_id":7}}),
            )
        }
        4 => {
            assert_eq!(r.path, "keys/12");
            (404, json!({"code":404}))
        }
        7 => {
            assert_eq!(r.headers["idempotency-key"], "niuniu-connect-41-7-after-12");
            ok(json!({"id":18,"user_id":41,"group_id":7}))
        }
        8 => {
            assert_eq!(r.path, "keys/18");
            ok(key(18))
        }
        _ => unreachable!(),
    });
    account
        .login("user@example.invalid".into(), "test".into())
        .await
        .unwrap();
    assert_eq!(
        account.key_for_channel(7, Client::Codex).await.unwrap().0,
        18
    );
    server.join().unwrap();
}

#[tokio::test]
async fn pagination_preserves_a_disabled_connect_key_instead_of_replacing_it() {
    let (mut account, server) = fixture(4, |i, r| match i {
        0 => login_response(),
        1 => groups(),
        2 => ok(json!({"items":[key(10)],"page":1,"pages":2})),
        3 => {
            assert!(r.path.ends_with("page=2"));
            let mut disabled = key(15);
            disabled["name"] = json!("牛牛 AI Connect · 渠道 #7");
            disabled["status"] = json!("inactive");
            ok(json!({"items":[disabled],"page":2,"pages":2}))
        }
        _ => unreachable!(),
    });
    account
        .login("user@example.invalid".into(), "test".into())
        .await
        .unwrap();
    assert!(account
        .key_for_channel(7, Client::Codex)
        .await
        .unwrap_err()
        .message
        .contains("停用"));
    server.join().unwrap();
}

#[tokio::test]
async fn exhausted_expired_or_misbound_keys_never_trigger_creation() {
    for (field, value) in [
        ("quota_used", json!(10.0)),
        ("expires_at", json!("2020-01-01T00:00:00Z")),
        ("group_id", json!(4)),
        ("user_id", json!(12)),
    ] {
        let (mut account, server) = fixture(3, move |i, _| match i {
            0 => login_response(),
            1 => groups(),
            _ => {
                let mut record = key(1);
                record[field] = value.clone();
                ok(json!({"items":[record],"page":1,"pages":1}))
            }
        });
        account
            .login("user@example.invalid".into(), "test".into())
            .await
            .unwrap();
        assert!(account.key_for_channel(7, Client::Codex).await.is_err());
        server.join().unwrap();
    }
}

#[tokio::test]
async fn expired_refresh_clears_identity_and_transient_refresh_failure_keeps_it() {
    for (status, kind) in [(401, "signedOut"), (503, "error")] {
        let (mut account, server) = fixture(3, move |i, _| match i {
            0 => login_response(),
            1 => (401, json!({"code":401})),
            _ => (status, json!({"code":status})),
        });
        account
            .login("user@example.invalid".into(), "test".into())
            .await
            .unwrap();
        assert_eq!(account.channels().await.err().unwrap().kind, kind);
        assert_eq!(account.user().is_none(), status == 401);
        server.join().unwrap();
    }
}
