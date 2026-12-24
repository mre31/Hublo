use std::{
    net::{IpAddr, Ipv4Addr, SocketAddr},
    os::unix::fs::PermissionsExt,
    time::Duration,
};

use axum::{
    Router,
    body::{Body, to_bytes},
    extract::ConnectInfo,
    http::{Method, Request, StatusCode, header},
    response::Response,
};
use futures_util::StreamExt;
use hublo::{AppState, config::Config, router};
use serde_json::{Value, json};
use tokio_tungstenite::{connect_async, tungstenite::client::IntoClientRequest};
use tower::ServiceExt;

const SETUP: &str = "/api/setup";
const LOGIN: &str = "/api/auth/login";
const ME: &str = "/api/auth/me";
const LOGOUT: &str = "/api/auth/logout";
const IP: Ipv4Addr = Ipv4Addr::new(192, 0, 2, 13);

struct Fixture {
    dir: tempfile::TempDir,
    app: Router,
}

struct Session {
    cookie: String,
    key: String,
    media: String,
}

impl Fixture {
    async fn new(configure: impl FnOnce(&mut Config)) -> Self {
        let dir = tempfile::tempdir().unwrap();
        let mut config = Config::development(dir.path().join("data"));
        configure(&mut config);
        let app = router(AppState::new(config, Default::default()).await.unwrap());
        Self { dir, app }
    }

    async fn send(&self, request: Request<Body>) -> Response {
        self.app.clone().oneshot(request).await.unwrap()
    }

    fn data(&self) -> std::path::PathBuf {
        self.dir.path().join("data")
    }

    fn setup_token(&self) -> String {
        std::fs::read_to_string(self.data().join("setup-token"))
            .unwrap()
            .trim()
            .to_owned()
    }

    async fn setup(&self) -> Session {
        let result = self
            .send(json_request(SETUP, setup_payload(Some(self.setup_token()))))
            .await;
        auth_session(result).await
    }

    async fn login(&self) -> Session {
        let result = self
            .send(json_request(
                LOGIN,
                json!({"username":"tester","password":"test-password"}),
            ))
            .await;
        auth_session(result).await
    }

    async fn db(&self) -> sqlx::SqlitePool {
        let options =
            sqlx::sqlite::SqliteConnectOptions::new().filename(self.data().join("hublo.db"));
        sqlx::sqlite::SqlitePoolOptions::new()
            .max_connections(1)
            .connect_with(options)
            .await
            .unwrap()
    }
}

fn request(method: Method, path: &str) -> axum::http::request::Builder {
    Request::builder()
        .method(method)
        .uri(path)
        .header(header::HOST, "hublo.local:8420")
        .extension(ConnectInfo(SocketAddr::from((IP, 42000))))
}

fn json_request(path: &str, body: Value) -> Request<Body> {
    request(Method::POST, path)
        .header("x-hublo", "1")
        .header(header::CONTENT_TYPE, "application/json")
        .body(Body::from(body.to_string()))
        .unwrap()
}

fn authenticated(method: Method, path: &str, session: &Session) -> axum::http::request::Builder {
    request(method, path)
        .header(header::COOKIE, &session.cookie)
        .header("x-hublo-key", &session.key)
        .header("x-hublo", "1")
}

async fn json_body(response: Response) -> Value {
    let body = to_bytes(response.into_body(), 65536).await.unwrap();
    serde_json::from_slice(&body).unwrap()
}

fn cookie(response: &Response) -> String {
    let cookie = response.headers()[header::SET_COOKIE].to_str().unwrap();
    assert!(cookie.contains("HttpOnly"));
    assert!(cookie.contains("SameSite=Lax"));
    assert!(cookie.contains("Max-Age=2592000"));
    let cookie = cookie.split(';').next().unwrap().to_owned();
    assert_eq!(cookie.strip_prefix("hublo_session=").unwrap().len(), 64);
    cookie
}

async fn auth_session(response: Response) -> Session {
    assert_eq!(response.status(), StatusCode::OK);
    assert_eq!(response.headers()[header::CACHE_CONTROL], "no-store");
    let cookie = cookie(&response);
    let body = json_body(response).await;
    assert_eq!(body["username"], "tester");
    assert_eq!(body["displayName"], "Hublo Tester");
    let key = body["sessionKey"].as_str().unwrap().to_owned();
    assert_eq!(key.len(), 64);
    assert_ne!(key, cookie.split_once('=').unwrap().1);
    let media = body["mediaKey"].as_str().unwrap().to_owned();
    assert_eq!(media.len(), 64);
    assert_ne!(media, key);
    Session { cookie, key, media }
}

fn setup_payload(code: Option<String>) -> Value {
    json!({
        "language": "en",
        "displayName": "Hublo Tester",
        "username": "tester",
        "password": "test-password",
        "deviceName": "Test Hublo",
        "setupCode": code,
    })
}

#[tokio::test]
async fn usage_history_is_authenticated_and_a_missing_file_starts_empty() {
    let fixture = Fixture::new(|_| {}).await;
    let path = "/api/system/usage/history";
    assert!(fixture.data().join("usage.db").is_file());
    let response = fixture
        .send(request(Method::GET, path).body(Body::empty()).unwrap())
        .await;
    assert_eq!(response.status(), StatusCode::UNAUTHORIZED);

    let session = fixture.setup().await;
    for (query, expected_secs) in [("", 60), ("?range=24h", 300), ("?range=7d", 3600)] {
        let response = fixture
            .send(
                authenticated(Method::GET, &format!("{path}{query}"), &session)
                    .body(Body::empty())
                    .unwrap(),
            )
            .await;
        assert_eq!(response.status(), StatusCode::OK);
        let data = json_body(response).await;
        assert_eq!(data["available"], true);
        assert_eq!(data["bucketSecs"], expected_secs);
        assert_eq!(data["points"], json!([]));
    }

    let invalid = fixture
        .send(
            authenticated(Method::GET, &format!("{path}?range=other"), &session)
                .body(Body::empty())
                .unwrap(),
        )
        .await;
    assert_eq!(invalid.status(), StatusCode::BAD_REQUEST);
    assert_eq!(json_body(invalid).await["error"]["code"], "invalid_input");
}

#[tokio::test]
async fn broken_usage_history_does_not_prevent_startup_or_live_usage() {
    for blocked_by_directory in [false, true] {
        let fixture = Fixture::new(|config| {
            std::fs::create_dir_all(&config.data_dir).unwrap();
            let path = config.data_dir.join("usage.db");
            if blocked_by_directory {
                std::fs::create_dir(path).unwrap();
            } else {
                std::fs::write(path, b"not a SQLite database").unwrap();
            }
        })
        .await;
        let health = fixture
            .send(
                request(Method::GET, "/api/health")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await;
        assert_eq!(health.status(), StatusCode::OK);

        let session = fixture.setup().await;
        for endpoint in ["/api/system/usage", "/api/system/usage/history"] {
            let response = fixture
                .send(
                    authenticated(Method::GET, endpoint, &session)
                        .body(Body::empty())
                        .unwrap(),
                )
                .await;
            assert_eq!(response.status(), StatusCode::OK);
            let data = json_body(response).await;
            if endpoint.ends_with("/history") {
                assert_eq!(data["available"], false);
                assert_eq!(data["points"], json!([]));
            } else {
                assert!(data["cpu"]["percent"].is_number());
            }
        }
    }
}

#[tokio::test]
async fn setup_requires_code_and_consumes_it() {
    let fixture = Fixture::new(|_| {}).await;
    let status = fixture
        .send(
            request(Method::GET, "/api/setup/status")
                .body(Body::empty())
                .unwrap(),
        )
        .await;
    let status = json_body(status).await;
    assert_eq!(status["needsSetup"], true);
    assert_eq!(status["setupCodeRequired"], true);
    assert_eq!(status["wallpaper"]["id"], "forest");
    let path = fixture.data().join("setup-token");
    assert_eq!(
        std::fs::metadata(&path).unwrap().permissions().mode() & 0o777,
        0o600
    );
    for code in [None, Some("wrong-code".into())] {
        let setup = fixture.send(json_request(SETUP, setup_payload(code))).await;
        assert_eq!(setup.status(), StatusCode::FORBIDDEN);
        assert!(path.exists());
    }
    let code = fixture.setup_token();
    fixture.setup().await;
    assert!(!path.exists());
    let repeat = fixture
        .send(json_request(SETUP, setup_payload(Some(code))))
        .await;
    assert_eq!(repeat.status(), StatusCode::CONFLICT);
    assert_eq!(json_body(repeat).await["error"]["code"], "already_setup");
    let status = fixture
        .send(
            request(Method::GET, "/api/setup/status")
                .body(Body::empty())
                .unwrap(),
        )
        .await;
    let status = json_body(status).await;
    assert_eq!(status["needsSetup"], false);
    assert_eq!(status["setupCodeRequired"], false);
}

#[tokio::test]
async fn account_lifecycle_and_sliding_sessions() {
    let fixture = Fixture::new(|_| {}).await;
    let initial = fixture.setup().await;
    let pool = fixture.db().await;
    let (token_hash, key_hash): (Vec<u8>, Vec<u8>) =
        sqlx::query_as("SELECT token_hash, key_hash FROM sessions")
            .fetch_one(&pool)
            .await
            .unwrap();
    assert_eq!(token_hash.len(), 32);
    assert_eq!(key_hash.len(), 32);
    assert_ne!(
        hex::encode(token_hash),
        initial.cookie.split_once('=').unwrap().1
    );
    assert_ne!(hex::encode(key_hash), initial.key);
    for key in [None, Some("incorrect")] {
        let mut me = request(Method::GET, ME).header(header::COOKIE, &initial.cookie);
        if let Some(key) = key {
            me = me.header("x-hublo-key", key);
        }
        assert_eq!(
            fixture.send(me.body(Body::empty()).unwrap()).await.status(),
            StatusCode::UNAUTHORIZED
        );
    }

    sqlx::query("UPDATE sessions SET expires_at = unixepoch() + 8")
        .execute(&pool)
        .await
        .unwrap();
    let me = fixture
        .send(
            authenticated(Method::GET, ME, &initial)
                .body(Body::empty())
                .unwrap(),
        )
        .await;
    assert_eq!(me.status(), StatusCode::OK);
    assert_eq!(cookie(&me), initial.cookie);
    assert_eq!(json_body(me).await["sessionKey"], initial.key);
    let expiry: i64 = sqlx::query_scalar("SELECT expires_at - unixepoch() FROM sessions")
        .fetch_one(&pool)
        .await
        .unwrap();
    assert!(expiry > 2_591_990);
    sqlx::query("UPDATE sessions SET expires_at = unixepoch() - 1")
        .execute(&pool)
        .await
        .unwrap();
    let expired = fixture
        .send(
            authenticated(Method::GET, ME, &initial)
                .body(Body::empty())
                .unwrap(),
        )
        .await;
    assert_eq!(expired.status(), StatusCode::UNAUTHORIZED);

    let first = fixture.login().await;
    let second = fixture.login().await;
    assert_ne!(first.cookie, second.cookie);
    assert_ne!(first.key, second.key);
    let change = fixture.send(password_change(&second)).await;
    assert_eq!(change.status(), StatusCode::NO_CONTENT);
    for (session, status) in [
        (&first, StatusCode::UNAUTHORIZED),
        (&second, StatusCode::OK),
    ] {
        let response = fixture
            .send(
                authenticated(Method::GET, ME, session)
                    .body(Body::empty())
                    .unwrap(),
            )
            .await;
        assert_eq!(response.status(), status);
    }
    let logout = fixture
        .send(
            authenticated(Method::POST, LOGOUT, &second)
                .body(Body::empty())
                .unwrap(),
        )
        .await;
    assert_eq!(logout.status(), StatusCode::NO_CONTENT);
    assert!(
        logout.headers()[header::SET_COOKIE]
            .to_str()
            .unwrap()
            .contains("Max-Age=0")
    );
    let response = fixture
        .send(
            authenticated(Method::GET, ME, &second)
                .body(Body::empty())
                .unwrap(),
        )
        .await;
    assert_eq!(response.status(), StatusCode::UNAUTHORIZED);
}

fn password_change(session: &Session) -> Request<Body> {
    authenticated(Method::POST, "/api/account/password", session)
        .header(header::CONTENT_TYPE, "application/json")
        .body(Body::from(
            json!({"current":"test-password","new":"new-test-password"}).to_string(),
        ))
        .unwrap()
}

#[tokio::test]
async fn csrf_guard_includes_public_post_routes() {
    let fixture = Fixture::new(|_| {}).await;
    let session = fixture.setup().await;
    for endpoint in [SETUP, LOGIN, LOGOUT] {
        let response = fixture
            .send(
                request(Method::POST, endpoint)
                    .header(header::COOKIE, &session.cookie)
                    .header("x-hublo-key", &session.key)
                    .body(Body::empty())
                    .unwrap(),
            )
            .await;
        assert_eq!(response.status(), StatusCode::FORBIDDEN);
    }
}

#[tokio::test]
async fn auth_rate_limits_trust_only_configured_proxies_and_group_ipv6() {
    let fixture = Fixture::new(|config| {
        config.trusted_proxies = vec!["192.0.2.200".parse().unwrap()];
    })
    .await;
    for endpoint in [SETUP, LOGIN] {
        for counter in 0..6 {
            let mut req = if endpoint == SETUP {
                json_request(endpoint, setup_payload(None))
            } else {
                json_request(
                    endpoint,
                    json!({"username":"tester","password":"wrong-password"}),
                )
            };
            req.headers_mut().insert(
                "x-forwarded-for",
                format!("198.51.100.{counter}").parse().unwrap(),
            );
            let expected = if counter == 5 {
                StatusCode::TOO_MANY_REQUESTS
            } else if endpoint == SETUP {
                StatusCode::FORBIDDEN
            } else {
                StatusCode::UNAUTHORIZED
            };
            assert_eq!(fixture.send(req).await.status(), expected);
        }
    }

    let proxy: IpAddr = "192.0.2.200".parse().unwrap();
    for counter in 0..6 {
        let mut req = json_request(
            LOGIN,
            json!({"username":"tester","password":"wrong-password"}),
        );
        req.extensions_mut()
            .insert(ConnectInfo(SocketAddr::from((proxy, 42000))));
        req.headers_mut().insert(
            "x-forwarded-for",
            format!(
                "198.51.100.{counter}, 2001:db8:2:3::{:x}, 192.0.2.200",
                counter + 1
            )
            .parse()
            .unwrap(),
        );
        let expected = if counter == 5 {
            StatusCode::TOO_MANY_REQUESTS
        } else {
            StatusCode::UNAUTHORIZED
        };
        assert_eq!(fixture.send(req).await.status(), expected);
    }
}

#[tokio::test]
async fn host_allowlist_and_response_headers() {
    let fixture = Fixture::new(|config| {
        config.mdns_name = "my-hub".into();
        config.allowed_hosts = vec!["hub.example.net".into()];
    })
    .await;
    let hostname = sysinfo::System::host_name().unwrap();
    for host in [
        "127.0.0.1:8420",
        "[::1]:8420",
        "localhost:5173",
        "hublo.local",
        "my-hub.local",
        "HUB.EXAMPLE.NET:8443",
        &hostname,
        &format!("{hostname}.local"),
    ] {
        let response = fixture
            .send(
                Request::get("/api/health")
                    .header(header::HOST, host)
                    .body(Body::empty())
                    .unwrap(),
            )
            .await;
        assert_eq!(response.status(), StatusCode::OK, "{host}");
        assert_eq!(response.headers()[header::X_FRAME_OPTIONS], "DENY");
        assert_eq!(response.headers()[header::REFERRER_POLICY], "no-referrer");
        assert_eq!(
            response.headers()[header::X_CONTENT_TYPE_OPTIONS],
            "nosniff"
        );
        assert!(
            response.headers()[header::CONTENT_SECURITY_POLICY]
                .to_str()
                .unwrap()
                .contains("script-src 'self'")
        );
    }
    for host in [
        None,
        Some("rebind.example"),
        Some("hublo.local:65536"),
        Some("rebind.example@hublo.local"),
    ] {
        let mut req = Request::get("/api/health");
        if let Some(host) = host {
            req = req.header(header::HOST, host);
        }
        let response = fixture.send(req.body(Body::empty()).unwrap()).await;
        assert_eq!(response.status(), StatusCode::FORBIDDEN, "{host:?}");
        assert_eq!(
            response.headers()[header::X_CONTENT_TYPE_OPTIONS],
            "nosniff"
        );
        assert!(
            json_body(response).await["error"]["message"]
                .as_str()
                .unwrap()
                .contains("Host")
        );
    }
}

#[tokio::test]
async fn raw_files_use_safe_headers_and_allow_cookie_only_media() {
    let fixture = Fixture::new(|_| {}).await;
    let session = fixture.setup().await;
    for file in [
        "feed.rss",
        "paper.pdf",
        "photo.png",
        "plain.txt",
        "program.bin",
        "sound.wav",
    ] {
        std::fs::write(fixture.data().join("files").join(file), b"example").unwrap();
        let result = fixture
            .send(
                request(
                    Method::GET,
                    &format!("/api/files/raw?path=/home/{file}&mk={}", session.media),
                )
                .header(header::COOKIE, &session.cookie)
                .header(header::RANGE, "bytes=0-3")
                .body(Body::empty())
                .unwrap(),
            )
            .await;
        assert_eq!(result.status(), StatusCode::PARTIAL_CONTENT);
        assert_eq!(result.headers()[header::CONTENT_RANGE], "bytes 0-3/7");
        assert!(!result.headers().contains_key(header::SET_COOKIE));
        let csp = result.headers()[header::CONTENT_SECURITY_POLICY]
            .to_str()
            .unwrap();
        if file == "paper.pdf" {
            assert_eq!(result.headers()[header::X_FRAME_OPTIONS], "SAMEORIGIN");
            assert!(!csp.starts_with("sandbox"));
            assert!(csp.contains("frame-ancestors 'self'"));
            assert_eq!(result.headers()[header::CONTENT_TYPE], "application/pdf");
        } else {
            if file == "sound.wav" {
                assert!(csp.starts_with("sandbox allow-same-origin;"));
                assert!(!csp.contains("allow-scripts"));
            } else {
                assert!(csp.starts_with("sandbox;"));
            }
            assert_eq!(result.headers()[header::X_FRAME_OPTIONS], "DENY");
        }
        if matches!(file, "feed.rss" | "program.bin") {
            assert!(
                result.headers()[header::CONTENT_DISPOSITION]
                    .to_str()
                    .unwrap()
                    .starts_with("attachment")
            );
        } else {
            assert!(!result.headers().contains_key(header::CONTENT_DISPOSITION));
        }
        if matches!(file, "feed.rss" | "plain.txt") {
            assert_eq!(
                result.headers()[header::CONTENT_TYPE],
                "text/plain; charset=utf-8"
            );
        }
        assert_eq!(to_bytes(result.into_body(), 16).await.unwrap(), "exam");
    }
}

#[tokio::test]
async fn websocket_requires_origin_and_key_and_closes_on_revocation() {
    let fixture = Fixture::new(|_| {}).await;
    let session = fixture.setup().await;
    let other = fixture.login().await;
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let host = listener.local_addr().unwrap();
    let app = fixture.app.clone();
    let server = tokio::spawn(async move {
        axum::serve(
            listener,
            app.into_make_service_with_connect_info::<SocketAddr>(),
        )
        .await
        .unwrap();
    });
    let ws_request = |session: &Session, origin: Option<String>, key: bool| {
        let mut req = format!("ws://{host}/api/system/usage/stream")
            .into_client_request()
            .unwrap();
        req.headers_mut()
            .insert(header::COOKIE, session.cookie.parse().unwrap());
        if let Some(origin) = origin {
            req.headers_mut()
                .insert(header::ORIGIN, origin.parse().unwrap());
        }
        if key {
            req.headers_mut().insert(
                header::SEC_WEBSOCKET_PROTOCOL,
                format!("hublo, hublo-key.{}", session.key).parse().unwrap(),
            );
        }
        req
    };
    for (origin, key, status) in [
        (None, true, StatusCode::FORBIDDEN),
        (Some(format!("https://{host}")), true, StatusCode::FORBIDDEN),
        (
            Some(format!("http://{host}")),
            false,
            StatusCode::UNAUTHORIZED,
        ),
    ] {
        let error = connect_async(ws_request(&session, origin, key))
            .await
            .unwrap_err();
        let tokio_tungstenite::tungstenite::Error::Http(response) = error else {
            panic!("{error}")
        };
        assert_eq!(response.status(), status);
    }
    let origin = Some(format!("http://{host}"));
    let (mut one, response) = connect_async(ws_request(&session, origin.clone(), true))
        .await
        .unwrap();
    let (mut two, _) = connect_async(ws_request(&other, origin.clone(), true))
        .await
        .unwrap();
    assert_eq!(response.headers()[header::SEC_WEBSOCKET_PROTOCOL], "hublo");
    assert!(one.next().await.unwrap().unwrap().is_text());
    assert!(two.next().await.unwrap().unwrap().is_text());

    let response = fixture
        .send(
            authenticated(Method::POST, LOGOUT, &session)
                .body(Body::empty())
                .unwrap(),
        )
        .await;
    assert_eq!(response.status(), StatusCode::NO_CONTENT);
    let closed = tokio::time::timeout(Duration::from_secs(3), one.next())
        .await
        .unwrap();
    assert!(!matches!(closed, Some(Ok(message)) if !message.is_close()));

    let response = fixture.send(password_change(&other)).await;
    assert_eq!(response.status(), StatusCode::NO_CONTENT);
    let closed = tokio::time::timeout(Duration::from_secs(3), two.next())
        .await
        .unwrap();
    assert!(!matches!(closed, Some(Ok(message)) if !message.is_close()));

    let (mut expiring, _) = connect_async(ws_request(&other, origin, true))
        .await
        .unwrap();
    assert!(expiring.next().await.unwrap().unwrap().is_text());
    sqlx::query("UPDATE sessions SET expires_at = unixepoch() - 1")
        .execute(&fixture.db().await)
        .await
        .unwrap();
    let closed = tokio::time::timeout(Duration::from_secs(3), expiring.next())
        .await
        .unwrap();
    assert!(!matches!(closed, Some(Ok(message)) if !message.is_close()));
    server.abort();
    assert!(server.await.unwrap_err().is_cancelled());
}

#[tokio::test]
async fn zip_and_upload_limits_apply_to_the_whole_selection() {
    let fixture = Fixture::new(|config| {
        config.files.max_zip_bytes = 8;
        config.files.max_zip_entries = 3;
        config.files.max_concurrent_zips = 1;
        config.files.max_upload_bytes = 320;
    })
    .await;
    let session = fixture.setup().await;
    let root = fixture.data().join("files");
    for file in ["one.txt", "two.txt", "three.txt"] {
        std::fs::write(root.join(file), b"12345").unwrap();
    }
    let zip = |query: &str| {
        request(
            Method::GET,
            &format!("/api/files/zip?{query}&mk={}", session.media),
        )
        .header(header::COOKIE, &session.cookie)
        .body(Body::empty())
        .unwrap()
    };
    for query in ["paths=/home/one.txt&paths=/home/two.txt", "paths=/home"] {
        let response = fixture.send(zip(query)).await;
        assert_eq!(response.status(), StatusCode::PAYLOAD_TOO_LARGE);
        assert_eq!(json_body(response).await["error"]["code"], "zip_limit");
    }
    // A check reports the same limits, sends no archive and leaves the only slot free.
    let checked = fixture.send(zip("paths=/home&check=1")).await;
    assert_eq!(json_body(checked).await["error"]["code"], "zip_limit");
    let checked = fixture.send(zip("paths=/home/one.txt&check=1")).await;
    assert_eq!(checked.status(), StatusCode::NO_CONTENT);
    let first = fixture.send(zip("paths=/home/one.txt")).await;
    assert_eq!(first.status(), StatusCode::OK);
    assert_eq!(
        fixture.send(zip("paths=/home/one.txt")).await.status(),
        StatusCode::SERVICE_UNAVAILABLE
    );
    let archive = to_bytes(first.into_body(), 1024).await.unwrap();
    assert!(archive.starts_with(b"PK"));

    let part = |name: &str| {
        format!(
            "--test\r\nContent-Disposition: form-data; name=\"file\"; filename=\"{name}\"\r\n\r\n{}\r\n",
            "x".repeat(100)
        )
    };
    let upload = |body: Body| {
        authenticated(Method::POST, "/api/files/upload?path=/home", &session)
            .header(header::CONTENT_TYPE, "multipart/form-data; boundary=test")
            .body(body)
            .unwrap()
    };
    let body = Body::from_stream(futures_util::stream::iter([
        Ok::<_, std::io::Error>(part("new-one.txt")),
        Ok(format!("{}--test--\r\n", part("new-two.txt"))),
    ]));
    let response = fixture.send(upload(body)).await;
    assert_eq!(response.status(), StatusCode::PAYLOAD_TOO_LARGE);
    assert_eq!(json_body(response).await["error"]["code"], "upload_limit");
    assert_eq!(std::fs::read_dir(&root).unwrap().count(), 3);

    let response = fixture
        .send(upload(Body::from(format!(
            "{}--test--\r\n",
            part("uploaded.txt")
        ))))
        .await;
    assert_eq!(response.status(), StatusCode::OK);
    assert_eq!(
        std::fs::read_to_string(root.join("uploaded.txt")).unwrap(),
        "x".repeat(100)
    );
}

#[tokio::test]
async fn file_urls_need_the_media_key_and_the_cookie() {
    let fixture = Fixture::new(|_| {}).await;
    let session = fixture.setup().await;
    std::fs::write(fixture.data().join("files/secret.txt"), b"secret").unwrap();
    let get = |path: String, cookie: bool| {
        let mut builder = request(Method::GET, &path);
        if cookie {
            builder = builder.header(header::COOKIE, &session.cookie);
        }
        builder.body(Body::empty()).unwrap()
    };
    for path in [
        "/api/files/raw?path=/home/secret.txt",
        "/api/files/thumbnail?path=/home/secret.txt",
        "/api/files/zip?paths=/home",
    ] {
        // Another service on the same host receives the cookie, and nothing else.
        for key in [None, Some(&session.key)] {
            let url = key.map_or_else(|| path.to_owned(), |key| format!("{path}&mk={key}"));
            let response = fixture.send(get(url, true)).await;
            assert_eq!(response.status(), StatusCode::UNAUTHORIZED);
        }
        let response = fixture
            .send(get(format!("{path}&mk={}", session.media), false))
            .await;
        assert_eq!(response.status(), StatusCode::UNAUTHORIZED);
    }
    // A session from before the upgrade gains its media key on the next signed-in request.
    let pool = fixture.db().await;
    sqlx::query("UPDATE sessions SET media_hash = NULL")
        .execute(&pool)
        .await
        .unwrap();
    let url = format!("/api/files/raw?path=/home/secret.txt&mk={}", session.media);
    let me = authenticated(Method::GET, ME, &session)
        .body(Body::empty())
        .unwrap();
    assert_eq!(fixture.send(me).await.status(), StatusCode::OK);
    assert_eq!(fixture.send(get(url, true)).await.status(), StatusCode::OK);
}

#[tokio::test]
async fn wrong_current_password_keeps_the_session() {
    let fixture = Fixture::new(|_| {}).await;
    let session = fixture.setup().await;
    let change = authenticated(Method::POST, "/api/account/password", &session)
        .header(header::CONTENT_TYPE, "application/json")
        .body(Body::from(
            json!({"current":"not-the-password","new":"new-test-password"}).to_string(),
        ))
        .unwrap();
    let response = fixture.send(change).await;
    assert_eq!(response.status(), StatusCode::FORBIDDEN);
    assert_eq!(json_body(response).await["error"]["code"], "wrong_password");
    let me = authenticated(Method::GET, ME, &session)
        .body(Body::empty())
        .unwrap();
    assert_eq!(fixture.send(me).await.status(), StatusCode::OK);
}

#[tokio::test]
async fn folder_rename_updates_favorites() {
    let fixture = Fixture::new(|_| {}).await;
    let session = fixture.setup().await;
    let files = fixture.data().join("files");
    std::fs::create_dir_all(files.join("Reports/2026")).unwrap();
    std::fs::create_dir(files.join("Reports-old")).unwrap();
    let send = |method: Method, path: &str, body: Value| {
        authenticated(method, path, &session)
            .header(header::CONTENT_TYPE, "application/json")
            .body(Body::from(body.to_string()))
            .unwrap()
    };
    let favorites = "/api/files/favorites";
    let paths = json!(["/home/Reports", "/home/Reports-old", "/home/Reports/2026"]);
    let saved = fixture
        .send(send(Method::PUT, favorites, json!({"paths": paths})))
        .await;
    assert_eq!(saved.status(), StatusCode::NO_CONTENT);

    let rename = |name: &str| {
        send(
            Method::POST,
            "/api/files/rename",
            json!({"path": "/home/Reports", "newName": name}),
        )
    };
    let read = || fixture.send(send(Method::GET, favorites, Value::Null));
    assert_eq!(
        fixture.send(rename("Reports-old")).await.status(),
        StatusCode::CONFLICT
    );
    assert_eq!(json_body(read().await).await, paths);
    assert_eq!(
        fixture.send(rename("Archive")).await.status(),
        StatusCode::OK
    );
    assert_eq!(
        json_body(read().await).await,
        json!(["/home/Archive", "/home/Reports-old", "/home/Archive/2026"])
    );
}

#[tokio::test]
async fn trash_stays_on_the_filesystem_of_the_item() {
    let Ok(drive) = tempfile::tempdir_in("/dev/shm") else {
        return;
    };
    let path = drive.path().to_owned();
    let fixture = Fixture::new(|config| {
        config.locations.push(hublo::config::LocationConfig {
            id: "drive".into(),
            name: "Drive".into(),
            path,
        });
    })
    .await;
    use std::os::unix::fs::MetadataExt;
    if std::fs::metadata(drive.path()).unwrap().dev()
        == std::fs::metadata(fixture.data()).unwrap().dev()
    {
        return;
    }
    let session = fixture.setup().await;
    let file = drive.path().join("movie.bin");
    std::fs::write(&file, b"contents").unwrap();
    let inode = std::fs::metadata(&file).unwrap().ino();
    let send = |method: Method, path: &str, body: Value| {
        authenticated(method, path, &session)
            .header(header::CONTENT_TYPE, "application/json")
            .body(Body::from(body.to_string()))
            .unwrap()
    };
    let trash = json!({"paths": ["/drive/movie.bin"]});
    let response = fixture
        .send(send(Method::POST, "/api/files/trash", trash.clone()))
        .await;
    assert_eq!(response.status(), StatusCode::NO_CONTENT);
    let list = fixture
        .send(send(Method::GET, "/api/files/trash", Value::Null))
        .await;
    let id = json_body(list).await[0]["id"].as_str().unwrap().to_owned();
    let stored = drive.path().join(".hublo-trash").join(&id);
    assert_eq!(std::fs::metadata(&stored).unwrap().ino(), inode);
    assert_eq!(
        std::fs::read_dir(fixture.data().join("trash"))
            .unwrap()
            .count(),
        0
    );

    let restore = send(
        Method::POST,
        "/api/files/trash/restore",
        json!({"ids": [id]}),
    );
    assert_eq!(fixture.send(restore).await.status(), StatusCode::NO_CONTENT);
    assert_eq!(std::fs::metadata(&file).unwrap().ino(), inode);

    fixture
        .send(send(Method::POST, "/api/files/trash", trash))
        .await;
    let empty = send(Method::DELETE, "/api/files/trash", json!({}));
    assert_eq!(fixture.send(empty).await.status(), StatusCode::NO_CONTENT);
    assert_eq!(
        std::fs::read_dir(drive.path().join(".hublo-trash"))
            .unwrap()
            .count(),
        0
    );
}

#[tokio::test]
async fn app_grid_settings_default_for_old_data_and_persist() {
    let fixture = Fixture::new(|_| {}).await;
    let session = fixture.setup().await;
    // Settings saved before these fields existed must still load.
    sqlx::query(
        "UPDATE account SET settings = json_remove(settings, '$.appIconSize', '$.appSpacing')",
    )
    .execute(&fixture.db().await)
    .await
    .unwrap();
    let get = || {
        authenticated(Method::GET, "/api/settings", &session)
            .body(Body::empty())
            .unwrap()
    };
    let old = json_body(fixture.send(get()).await).await;
    assert_eq!(old["appIconSize"], "medium");
    assert_eq!(old["appSpacing"], "normal");

    let patch = authenticated(Method::PATCH, "/api/settings", &session)
        .header(header::CONTENT_TYPE, "application/json")
        .body(Body::from(
            json!({"appIconSize":"large","appSpacing":"tight"}).to_string(),
        ))
        .unwrap();
    assert_eq!(fixture.send(patch).await.status(), StatusCode::OK);
    let saved = json_body(fixture.send(get()).await).await;
    assert_eq!(saved["appIconSize"], "large");
    assert_eq!(saved["appSpacing"], "tight");
}

#[tokio::test]
async fn if_range_and_restore_into_a_deleted_folder() {
    let fixture = Fixture::new(|_| {}).await;
    let session = fixture.setup().await;
    let files = fixture.data().join("files");
    std::fs::write(files.join("clip.txt"), b"0123456789").unwrap();
    let url = format!("/api/files/raw?path=/home/clip.txt&mk={}", session.media);
    let get = |range: Option<&str>, if_range: Option<&str>| {
        let mut builder = request(Method::GET, &url).header(header::COOKIE, &session.cookie);
        if let Some(range) = range {
            builder = builder.header(header::RANGE, range);
        }
        if let Some(value) = if_range {
            builder = builder.header(header::IF_RANGE, value);
        }
        builder.body(Body::empty()).unwrap()
    };
    let full = fixture.send(get(None, None)).await;
    let etag = full.headers()[header::ETAG].to_str().unwrap().to_owned();
    assert!(full.headers().contains_key(header::LAST_MODIFIED));
    let partial = fixture.send(get(Some("bytes=2-4"), Some(&etag))).await;
    assert_eq!(partial.status(), StatusCode::PARTIAL_CONTENT);
    let stale = fixture
        .send(get(Some("bytes=2-4"), Some("\"stale\"")))
        .await;
    assert_eq!(stale.status(), StatusCode::OK);

    std::fs::create_dir_all(files.join("a/b")).unwrap();
    std::fs::write(files.join("a/b/note.txt"), b"x").unwrap();
    let send = |method: Method, path: &str, body: Value| {
        authenticated(method, path, &session)
            .header(header::CONTENT_TYPE, "application/json")
            .body(Body::from(body.to_string()))
            .unwrap()
    };
    let trashed = fixture
        .send(send(
            Method::POST,
            "/api/files/trash",
            json!({"paths": ["/home/a/b/note.txt"]}),
        ))
        .await;
    assert_eq!(trashed.status(), StatusCode::NO_CONTENT);
    let trashed = fixture
        .send(send(
            Method::POST,
            "/api/files/trash",
            json!({"paths": ["/home/a"]}),
        ))
        .await;
    assert_eq!(trashed.status(), StatusCode::NO_CONTENT);
    let list = fixture
        .send(
            authenticated(Method::GET, "/api/files/trash", &session)
                .body(Body::empty())
                .unwrap(),
        )
        .await;
    let list = json_body(list).await;
    let id = list
        .as_array()
        .unwrap()
        .iter()
        .find(|item| item["name"] == "note.txt")
        .unwrap()["id"]
        .clone();
    let restored = fixture
        .send(send(
            Method::POST,
            "/api/files/trash/restore",
            json!({"ids": [id]}),
        ))
        .await;
    assert_eq!(restored.status(), StatusCode::NO_CONTENT);
    assert!(files.join("a/b/note.txt").exists());
}

#[tokio::test]
async fn unchanged_files_and_thumbnails_are_not_sent_again() {
    let fixture = Fixture::new(|_| {}).await;
    let session = fixture.setup().await;
    let files = fixture.data().join("files");
    std::fs::write(files.join("note.txt"), b"first").unwrap();
    image::RgbImage::new(8, 8)
        .save(files.join("photo.png"))
        .unwrap();
    let get = |path: &str, etag: Option<&str>| {
        let mut builder = request(Method::GET, &format!("{path}&mk={}", session.media))
            .header(header::COOKIE, &session.cookie);
        if let Some(etag) = etag {
            builder = builder.header(header::IF_NONE_MATCH, etag);
        }
        builder.body(Body::empty()).unwrap()
    };
    for (path, cache) in [
        ("/api/files/raw?path=/home/note.txt", "private, no-cache"),
        (
            "/api/files/thumbnail?path=/home/photo.png",
            "private, no-cache",
        ),
        (
            "/api/files/thumbnail?path=/home/photo.png&v=1",
            "private, max-age=604800",
        ),
    ] {
        let full = fixture.send(get(path, None)).await;
        assert_eq!(full.status(), StatusCode::OK, "{path}");
        assert_eq!(full.headers()[header::CACHE_CONTROL], cache);
        let etag = full.headers()[header::ETAG].to_str().unwrap().to_owned();
        for value in [etag.clone(), format!("\"other\", W/{etag}")] {
            let same = fixture.send(get(path, Some(&value))).await;
            assert_eq!(same.status(), StatusCode::NOT_MODIFIED, "{path}");
            assert_eq!(same.headers()[header::ETAG], etag.as_str());
            assert!(to_bytes(same.into_body(), 16).await.unwrap().is_empty());
        }
        let other = fixture.send(get(path, Some("\"other\""))).await;
        assert_eq!(other.status(), StatusCode::OK);
        if path.contains("note.txt") {
            std::fs::write(files.join("note.txt"), b"second version").unwrap();
            let changed = fixture.send(get(path, Some(&etag))).await;
            assert_eq!(changed.status(), StatusCode::OK);
            let body = to_bytes(changed.into_body(), 64).await.unwrap();
            assert_eq!(&body[..], b"second version");
        }
    }
}

#[tokio::test]
async fn typescript_is_text_and_a_transport_stream_is_video() {
    let fixture = Fixture::new(|_| {}).await;
    let session = fixture.setup().await;
    let files = fixture.data().join("files");
    // A two-byte character straddles the end of the sample.
    std::fs::write(files.join("main.ts"), format!("{}ş", "x".repeat(1023))).unwrap();
    std::fs::write(files.join("empty.mts"), b"").unwrap();
    let mut packet = [0xff; 188];
    packet[..4].copy_from_slice(&[0x47, 0x40, 0x00, 0x10]);
    std::fs::write(files.join("tv.ts"), packet.repeat(8)).unwrap();
    let get = |path: &str| {
        authenticated(Method::GET, path, &session)
            .body(Body::empty())
            .unwrap()
    };
    for (name, text) in [("main.ts", true), ("empty.mts", true), ("tv.ts", false)] {
        let entry = fixture
            .send(get(&format!("/api/files/stat?path=/home/{name}")))
            .await;
        let entry = json_body(entry).await;
        let mime = entry["mime"].as_str().unwrap();
        assert_eq!(mime == "text/plain", text, "{name}: {mime}");
        assert_eq!(mime.starts_with("video/"), !text, "{name}: {mime}");
        if text {
            assert_eq!(entry["hasThumbnail"], false);
        }
        let raw = fixture
            .send(get(&format!(
                "/api/files/raw?path=/home/{name}&mk={}",
                session.media
            )))
            .await;
        let sent = raw.headers()[header::CONTENT_TYPE].to_str().unwrap();
        assert_eq!(sent == "text/plain; charset=utf-8", text, "{name}: {sent}");
    }
}

#[tokio::test]
async fn zip_stores_media_and_deflates_text() {
    let fixture = Fixture::new(|_| {}).await;
    let session = fixture.setup().await;
    let files = fixture.data().join("files");
    std::fs::write(files.join("clip.MP4"), vec![b'v'; 50_000]).unwrap();
    std::fs::write(files.join("log.txt"), vec![b't'; 50_000]).unwrap();
    let size = async |name: &str| {
        let response = fixture
            .send(
                authenticated(
                    Method::GET,
                    &format!("/api/files/zip?paths=/home/{name}&mk={}", session.media),
                    &session,
                )
                .body(Body::empty())
                .unwrap(),
            )
            .await;
        assert_eq!(response.status(), StatusCode::OK);
        to_bytes(response.into_body(), 1 << 20).await.unwrap().len()
    };
    assert!(size("clip.MP4").await > 50_000);
    assert!(size("log.txt").await < 5_000);
}

#[tokio::test]
async fn replacing_a_file_with_the_same_size_and_time_changes_its_version() {
    let fixture = Fixture::new(|_| {}).await;
    let session = fixture.setup().await;
    let files = fixture.data().join("files");
    let time = std::time::UNIX_EPOCH + std::time::Duration::from_secs(1_700_000_000);
    let write = |name: &str, bytes: &[u8]| {
        std::fs::write(files.join(name), bytes).unwrap();
        let file = std::fs::File::options()
            .write(true)
            .open(files.join(name))
            .unwrap();
        file.set_modified(time).unwrap();
    };
    let stat = async || {
        let response = fixture
            .send(
                authenticated(
                    Method::GET,
                    "/api/files/stat?path=/home/photo.png",
                    &session,
                )
                .body(Body::empty())
                .unwrap(),
            )
            .await;
        json_body(response).await
    };
    write("photo.png", b"old");
    let old = stat().await;
    write("new.png", b"new");
    std::fs::rename(files.join("new.png"), files.join("photo.png")).unwrap();
    let new = stat().await;
    assert_eq!(old["modified"], new["modified"]);
    assert_eq!(old["size"], new["size"]);
    assert_ne!(old["version"], new["version"]);
}
