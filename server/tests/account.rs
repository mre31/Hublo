use std::net::{Ipv4Addr, SocketAddr};

use axum::{
    Router,
    body::{Body, to_bytes},
    extract::ConnectInfo,
    http::{Method, Request, StatusCode, header},
    response::Response,
};
use hublo::{AppState, config::Config, router};
use serde_json::{Value, json};
use tower::ServiceExt;

const SETUP: &str = "/api/setup";
const LOGIN: &str = "/api/auth/login";
const ME: &str = "/api/auth/me";
const IP: Ipv4Addr = Ipv4Addr::new(192, 0, 2, 13);

async fn request(
    app: &Router,
    method: Method,
    path: &str,
    body: Option<Value>,
    cookie: Option<&str>,
    guard: Option<&str>,
) -> Response {
    let mut request = Request::builder()
        .method(method)
        .uri(path)
        .extension(ConnectInfo(SocketAddr::from((IP, 42000))));
    if let Some(cookie) = cookie {
        request = request.header(header::COOKIE, cookie);
    }
    if let Some(value) = guard {
        request = request.header("x-hublo", value);
    }
    let body = if let Some(body) = body {
        request = request.header(header::CONTENT_TYPE, "application/json");
        Body::from(body.to_string())
    } else {
        Body::empty()
    };
    app.clone()
        .oneshot(request.body(body).unwrap())
        .await
        .unwrap()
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

fn setup_payload() -> Value {
    json!({
        "language": "en",
        "displayName": "Hublo Tester",
        "username": "tester",
        "password": "test-password",
        "deviceName": "Test Hublo"
    })
}

async fn app() -> (tempfile::TempDir, Router) {
    let dir = tempfile::tempdir().unwrap();
    let app = router(
        AppState::new(
            Config::development(dir.path().join("data")),
            Default::default(),
        )
        .await
        .unwrap(),
    );
    (dir, app)
}

#[tokio::test]
async fn account_lifecycle_and_sliding_sessions() {
    let (dir, app) = app().await;
    let status = request(&app, Method::GET, "/api/setup/status", None, None, None).await;
    let status = json_body(status).await;
    assert_eq!(status["needsSetup"], json!(true));
    assert_eq!(status["wallpaper"]["id"], json!("forest"));
    assert_eq!(
        request(&app, Method::GET, ME, None, None, None)
            .await
            .status(),
        StatusCode::UNAUTHORIZED
    );

    let setup = request(
        &app,
        Method::POST,
        SETUP,
        Some(setup_payload()),
        None,
        Some("1"),
    )
    .await;
    assert_eq!(setup.status(), StatusCode::OK);
    let initial = cookie(&setup);
    assert_eq!(
        json_body(setup).await,
        json!({"username":"tester","displayName":"Hublo Tester","avatarUrl":null})
    );
    let repeat = request(
        &app,
        Method::POST,
        SETUP,
        Some(setup_payload()),
        None,
        Some("1"),
    )
    .await;
    assert_eq!(repeat.status(), StatusCode::CONFLICT);
    assert_eq!(json_body(repeat).await["error"]["code"], "already_setup");

    let options =
        sqlx::sqlite::SqliteConnectOptions::new().filename(dir.path().join("data/hublo.db"));
    let pool = sqlx::sqlite::SqlitePoolOptions::new()
        .max_connections(1)
        .connect_with(options)
        .await
        .unwrap();
    let (stored,): (Vec<u8>,) = sqlx::query_as("SELECT token_hash FROM sessions")
        .fetch_one(&pool)
        .await
        .unwrap();
    assert_eq!(stored.len(), 32);
    assert_ne!(hex::encode(stored), initial.split_once('=').unwrap().1);
    sqlx::query("UPDATE sessions SET expires_at = unixepoch() + 8")
        .execute(&pool)
        .await
        .unwrap();
    let me = request(&app, Method::GET, ME, None, Some(&initial), None).await;
    assert_eq!(me.status(), StatusCode::OK);
    assert_eq!(cookie(&me), initial);
    let expiry: i64 = sqlx::query_scalar("SELECT expires_at - unixepoch() FROM sessions")
        .fetch_one(&pool)
        .await
        .unwrap();
    assert!(expiry > 2_591_990);
    sqlx::query("UPDATE sessions SET expires_at = unixepoch() - 1")
        .execute(&pool)
        .await
        .unwrap();
    assert_eq!(
        request(&app, Method::GET, ME, None, Some(&initial), None)
            .await
            .status(),
        StatusCode::UNAUTHORIZED
    );

    let login_data = json!({"username":"tester","password":"test-password"});
    let first = request(
        &app,
        Method::POST,
        LOGIN,
        Some(login_data.clone()),
        None,
        Some("1"),
    )
    .await;
    let first = cookie(&first);
    let second = request(&app, Method::POST, LOGIN, Some(login_data), None, Some("1")).await;
    let second = cookie(&second);
    assert_ne!(first, second);
    let changed = request(
        &app,
        Method::POST,
        "/api/account/password",
        Some(json!({"current":"test-password","new":"new-test-password"})),
        Some(&second),
        Some("1"),
    )
    .await;
    assert_eq!(changed.status(), StatusCode::NO_CONTENT);
    assert_eq!(
        request(&app, Method::GET, ME, None, Some(&first), None)
            .await
            .status(),
        StatusCode::UNAUTHORIZED
    );
    assert_eq!(
        request(&app, Method::GET, ME, None, Some(&second), None)
            .await
            .status(),
        StatusCode::OK
    );

    let logout = request(
        &app,
        Method::POST,
        "/api/auth/logout",
        None,
        Some(&second),
        Some("1"),
    )
    .await;
    assert_eq!(logout.status(), StatusCode::NO_CONTENT);
    assert!(
        logout.headers()[header::SET_COOKIE]
            .to_str()
            .unwrap()
            .contains("Max-Age=0")
    );
    assert_eq!(
        request(&app, Method::GET, ME, None, Some(&second), None)
            .await
            .status(),
        StatusCode::UNAUTHORIZED
    );
}

#[tokio::test]
async fn csrf_guard_includes_public_post_routes() {
    let (_fixture, app) = app().await;
    for endpoint in [SETUP, LOGIN] {
        let response = request(&app, Method::POST, endpoint, None, None, None).await;
        assert_eq!(response.status(), StatusCode::FORBIDDEN);
        assert_eq!(json_body(response).await["error"]["code"], "forbidden");
    }
    let setup = request(
        &app,
        Method::POST,
        SETUP,
        Some(setup_payload()),
        None,
        Some("1"),
    )
    .await;
    let session = cookie(&setup);
    for (method, endpoint) in [
        (Method::PATCH, "/api/account"),
        (Method::POST, "/api/files/mkdir"),
        (Method::PUT, "/api/files/favorites"),
        (Method::DELETE, "/api/files/trash"),
    ] {
        for header in [None, Some("0")] {
            let result =
                request(&app, method.clone(), endpoint, None, Some(&session), header).await;
            assert_eq!(result.status(), StatusCode::FORBIDDEN);
            assert_eq!(json_body(result).await["error"]["code"], "forbidden");
        }
    }
    let changed = request(
        &app,
        Method::PATCH,
        "/api/account",
        Some(json!({"displayName":"Changed"})),
        Some(&session),
        Some("1"),
    )
    .await;
    assert_eq!(changed.status(), StatusCode::OK);
    assert_eq!(json_body(changed).await["displayName"], "Changed");
}

#[tokio::test]
async fn login_is_limited_by_connecting_ip() {
    let (_fixture, app) = app().await;
    let setup = request(
        &app,
        Method::POST,
        SETUP,
        Some(setup_payload()),
        None,
        Some("1"),
    )
    .await;
    assert_eq!(setup.status(), StatusCode::OK);

    for _ in 0..5 {
        let login = request(
            &app,
            Method::POST,
            LOGIN,
            Some(json!({"username":"tester","password":"wrong-password"})),
            None,
            Some("1"),
        )
        .await;
        assert_eq!(login.status(), StatusCode::UNAUTHORIZED);
    }
    let correct = json!({"username":"tester","password":"test-password"});
    let limited = request(
        &app,
        Method::POST,
        LOGIN,
        Some(correct.clone()),
        None,
        Some("1"),
    )
    .await;
    assert_eq!(limited.status(), StatusCode::UNAUTHORIZED);
    assert!(
        json_body(limited).await["error"]["message"]
            .as_str()
            .unwrap()
            .contains("Too many")
    );

    let other = Ipv4Addr::new(192, 0, 2, 90);
    let request = Request::post(LOGIN)
        .header("x-hublo", "1")
        .header(header::CONTENT_TYPE, "application/json")
        .extension(ConnectInfo(SocketAddr::from((other, 42000))))
        .body(Body::from(correct.to_string()))
        .unwrap();
    assert_eq!(app.oneshot(request).await.unwrap().status(), StatusCode::OK);
}
