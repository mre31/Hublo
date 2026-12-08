use std::{
    net::{IpAddr, Ipv4Addr, SocketAddr},
    path::PathBuf,
    time::{Duration, Instant},
};

use argon2::{Argon2, PasswordHash, PasswordHasher, PasswordVerifier, password_hash::SaltString};
use axum::{
    Extension, Json, Router,
    extract::{ConnectInfo, Path, Request, State},
    http::{HeaderMap, HeaderValue, Method, StatusCode, header},
    middleware::Next,
    response::{IntoResponse, Response},
    routing::{get, patch, post},
};
use chrono::Utc;
use rand_core::{OsRng, RngCore};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use sqlx::{Sqlite, Transaction};

use crate::{
    AppState,
    error::{ApiJson, AppError, Result, blocking},
    nonempty,
    routes::settings::{Language, Settings},
    services::media,
};

const MAX_AGE: i64 = 30 * 24 * 60 * 60;
const COOKIE: &str = "hublo_session";

#[derive(Clone)]
pub struct Session(Vec<u8>);

#[derive(Serialize, sqlx::FromRow)]
#[serde(rename_all = "camelCase")]
struct User {
    username: String,
    display_name: String,
    avatar_url: Option<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Setup {
    language: Language,
    display_name: String,
    username: String,
    password: String,
    device_name: String,
}

#[derive(Deserialize)]
struct Login {
    username: String,
    password: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct AccountPatch {
    display_name: Option<String>,
}

#[derive(Deserialize)]
struct PasswordChange {
    current: String,
    new: String,
}

pub fn public_routes() -> Router<AppState> {
    Router::new()
        .route("/setup/status", get(setup_status))
        .route("/setup", post(setup))
        .route("/auth/login", post(login))
}

pub fn protected_routes() -> Router<AppState> {
    Router::new()
        .route("/auth/logout", post(logout))
        .route("/auth/me", get(me))
        .route("/account", patch(account))
        .route("/account/password", post(password))
        .route("/account/avatar", post(avatar))
        .route("/account/avatar/{file}", get(avatar_file))
}

pub async fn guard(State(state): State<AppState>, mut request: Request, next: Next) -> Response {
    match check(&state, &mut request).await {
        Ok(cookie) => {
            let logout = request.method() == Method::POST && request.uri().path() == "/auth/logout";
            let mut response = next.run(request).await;
            if let Some(cookie) = cookie
                && !logout
                && !response.headers().contains_key(header::SET_COOKIE)
            {
                response.headers_mut().insert(header::SET_COOKIE, cookie);
            }
            response
        }
        Err(error) => error.into_response(),
    }
}

async fn check(state: &AppState, request: &mut Request) -> Result<Option<HeaderValue>> {
    let method = request.method();
    let path = request.uri().path();
    let public = matches!(
        (method, path),
        (&Method::GET | &Method::HEAD, "/health" | "/setup/status")
            | (&Method::POST, "/setup" | "/auth/login")
    );
    let token = if public {
        None
    } else {
        Some(
            session_token(request.headers())
                .ok_or_else(|| AppError::unauthorized("Sign in to continue"))?,
        )
    };
    let session = if let Some(token) = &token {
        let hash = token_hash(token);
        let expiry: Option<i64> = sqlx::query_scalar(
            "SELECT expires_at FROM sessions WHERE token_hash = ? AND expires_at > ?",
        )
        .bind(&hash)
        .bind(Utc::now().timestamp())
        .fetch_optional(&state.0.db)
        .await?;
        if expiry.is_none() {
            return Err(AppError::unauthorized("Session has expired"));
        }
        Some(hash)
    } else {
        None
    };
    if matches!(
        *method,
        Method::POST | Method::PUT | Method::PATCH | Method::DELETE
    ) && request
        .headers()
        .get("x-hublo")
        .is_none_or(|value| value != "1")
    {
        return Err(AppError::forbidden("Missing X-Hublo: 1 header"));
    }
    if request
        .headers()
        .get(header::UPGRADE)
        .is_some_and(|value| value.as_bytes().eq_ignore_ascii_case(b"websocket"))
        && !websocket_origin(state, request.headers())
    {
        return Err(AppError::forbidden("WebSocket origin is not allowed"));
    }
    let Some((token, hash)) = token.zip(session) else {
        return Ok(None);
    };
    let now = Utc::now().timestamp();
    let update =
        sqlx::query("UPDATE sessions SET expires_at = ? WHERE token_hash = ? AND expires_at > ?")
            .bind(now + MAX_AGE)
            .bind(&hash)
            .bind(now)
            .execute(&state.0.db)
            .await?;
    if update.rows_affected() == 0 {
        return Err(AppError::unauthorized("Session has expired"));
    }
    let renewal = cookie(&token, MAX_AGE, secure(request.headers()));
    request.extensions_mut().insert(Session(hash));
    Ok(Some(renewal))
}

fn websocket_origin(state: &AppState, headers: &HeaderMap) -> bool {
    let Some(origin) = headers.get(header::ORIGIN) else {
        return true;
    };
    let Some(origin) = origin
        .to_str()
        .ok()
        .and_then(|value| reqwest::Url::parse(value).ok())
    else {
        return false;
    };
    if !matches!(origin.scheme(), "http" | "https") {
        return false;
    }
    let Some(authority) = headers
        .get(header::HOST)
        .and_then(|value| value.to_str().ok())
    else {
        return false;
    };
    let host = reqwest::Url::parse(&format!("{}://{authority}", origin.scheme())).ok();
    if host.as_ref().is_some_and(|host| {
        host.host_str() == origin.host_str()
            && host.port_or_known_default() == origin.port_or_known_default()
    }) {
        return true;
    }
    state.0.config.dev
        && origin.port() == Some(5173)
        && matches!(origin.host_str(), Some("localhost" | "127.0.0.1" | "[::1]"))
        && host.as_ref().is_some_and(|host| {
            matches!(host.host_str(), Some("localhost" | "127.0.0.1" | "[::1]"))
        })
}

fn session_token(headers: &HeaderMap) -> Option<String> {
    headers
        .get_all(header::COOKIE)
        .iter()
        .filter_map(|value| value.to_str().ok())
        .flat_map(|value| value.split(';'))
        .find_map(|part| {
            let (name, token) = part.trim().split_once('=')?;
            (name == COOKIE && token.len() == 64 && token.bytes().all(|b| b.is_ascii_hexdigit()))
                .then(|| token.to_owned())
        })
}

fn token_hash(token: &str) -> Vec<u8> {
    Sha256::digest(token.as_bytes()).to_vec()
}

fn secure(headers: &HeaderMap) -> bool {
    headers
        .get("x-forwarded-proto")
        .is_some_and(|value| value == "https")
        || headers
            .get(header::ORIGIN)
            .is_some_and(|value| value.as_bytes().starts_with(b"https://"))
}

fn cookie(token: &str, lifetime: i64, secure: bool) -> HeaderValue {
    let secure = if secure { "; Secure" } else { "" };
    HeaderValue::from_str(&format!(
        "{COOKIE}={token}; Path=/; HttpOnly; SameSite=Lax; Max-Age={lifetime}{secure}"
    ))
    .expect("cookie values are generated by Hublo")
}

async fn create_session(tx: &mut Transaction<'_, Sqlite>) -> Result<String> {
    let epoch = Utc::now().timestamp();
    sqlx::query("DELETE FROM sessions WHERE expires_at <= ?")
        .bind(epoch)
        .execute(&mut **tx)
        .await?;
    let mut bytes = [0; 32];
    OsRng.fill_bytes(&mut bytes);
    let token = hex::encode(bytes);
    sqlx::query("INSERT INTO sessions (token_hash, expires_at) VALUES (?, ?)")
        .bind(token_hash(&token))
        .bind(epoch + MAX_AGE)
        .execute(&mut **tx)
        .await?;
    Ok(token)
}

fn validate_password(password: &str) -> Result<()> {
    if password.chars().count() < 8 || password.len() > 4096 {
        return Err(AppError::invalid(
            "Password must be at least 8 characters and at most 4096 bytes",
        ));
    }
    Ok(())
}

async fn hash_password(password: String) -> Result<String> {
    blocking(move || {
        let salt = SaltString::generate(&mut OsRng);
        Argon2::default()
            .hash_password(password.as_bytes(), &salt)
            .map(|hash| hash.to_string())
            .map_err(AppError::internal)
    })
    .await
}

async fn verify_password(password: String, hash: String) -> Result<bool> {
    blocking(move || {
        let parsed = PasswordHash::new(&hash).map_err(AppError::internal)?;
        Ok(Argon2::default()
            .verify_password(password.as_bytes(), &parsed)
            .is_ok())
    })
    .await
}

async fn setup_status(State(state): State<AppState>) -> Result<impl IntoResponse> {
    let wallpaper = crate::routes::settings::active_wallpaper(&state).await?;
    Ok(Json(serde_json::json!({
        "needsSetup": needs_setup(&state).await?,
        "wallpaper": wallpaper,
    })))
}

async fn needs_setup(state: &AppState) -> Result<bool> {
    let exists: bool = sqlx::query_scalar("SELECT EXISTS (SELECT 1 FROM account WHERE id = 1)")
        .fetch_one(&state.0.db)
        .await?;
    Ok(!exists)
}

async fn setup(
    State(state): State<AppState>,
    headers: HeaderMap,
    ApiJson(data): ApiJson<Setup>,
) -> Result<impl IntoResponse> {
    let _guard = state.0.auth_changes.lock().await;
    let already_setup = || {
        AppError::new(
            StatusCode::CONFLICT,
            "already_setup",
            "Hublo is already set up",
        )
    };
    if !needs_setup(&state).await? {
        return Err(already_setup());
    }
    nonempty(&data.display_name, "Display name")?;
    nonempty(&data.username, "Username")?;
    nonempty(&data.device_name, "Device name")?;
    validate_password(&data.password)?;
    let hash = hash_password(data.password).await?;
    let mut tx = state.0.db.begin().await?;
    let settings = Settings::initial(data.language);
    let account = sqlx::query("INSERT OR IGNORE INTO account (id, username, display_name, password_hash, device_name, settings) VALUES (1, ?, ?, ?, ?, ?)")
        .bind(&data.username)
        .bind(&data.display_name)
        .bind(hash)
        .bind(data.device_name)
        .bind(serde_json::to_string(&settings)?)
        .execute(&mut *tx).await?;
    if account.rows_affected() == 0 {
        return Err(already_setup());
    }
    let token = create_session(&mut tx).await?;
    tx.commit().await?;
    Ok((
        [(
            header::SET_COOKIE,
            cookie(&token, MAX_AGE, secure(&headers)),
        )],
        Json(User {
            username: data.username,
            display_name: data.display_name,
            avatar_url: None,
        }),
    ))
}

fn check_rate(state: &AppState, ip: IpAddr) -> Result<()> {
    let cutoff = Duration::from_secs(60);
    let now = Instant::now();
    let mut ips = state.0.login_attempts.lock().expect("login attempts lock");
    ips.retain(|_, times| {
        while times
            .front()
            .is_some_and(|time| now.duration_since(*time) >= cutoff)
        {
            times.pop_front();
        }
        !times.is_empty()
    });
    let times = ips.entry(ip).or_default();
    if times.len() >= 5 {
        return Err(AppError::unauthorized(
            "Too many sign-in attempts. Try again in a minute.",
        ));
    }
    times.push_back(now);
    Ok(())
}

async fn login(
    State(state): State<AppState>,
    headers: HeaderMap,
    request: Request,
) -> Result<impl IntoResponse> {
    let ip = request
        .extensions()
        .get::<ConnectInfo<SocketAddr>>()
        .map(|value| value.0.ip())
        .unwrap_or(Ipv4Addr::LOCALHOST.into());
    check_rate(&state, ip)?;
    use axum::extract::FromRequest;
    let ApiJson(data) = ApiJson::<Login>::from_request(request, &state).await?;
    let invalid = || AppError::unauthorized("Invalid username or password");
    let _guard = state.0.auth_changes.lock().await;
    let account: Option<(String, String, String, Option<String>)> = sqlx::query_as(
        "SELECT username, password_hash, display_name, avatar_url FROM account WHERE id = 1",
    )
    .fetch_optional(&state.0.db)
    .await?;
    let Some((username, hash, display_name, avatar_url)) = account else {
        return Err(invalid());
    };
    if data.password.len() > 4096
        || !verify_password(data.password, hash).await?
        || username != data.username
    {
        return Err(invalid());
    }
    let mut tx = state.0.db.begin().await?;
    let token = create_session(&mut tx).await?;
    tx.commit().await?;
    Ok((
        [(
            header::SET_COOKIE,
            cookie(&token, MAX_AGE, secure(&headers)),
        )],
        Json(User {
            username,
            display_name,
            avatar_url,
        }),
    ))
}

async fn logout(
    State(state): State<AppState>,
    Extension(session): Extension<Session>,
    headers: HeaderMap,
) -> Result<impl IntoResponse> {
    sqlx::query("DELETE FROM sessions WHERE token_hash = ?")
        .bind(session.0)
        .execute(&state.0.db)
        .await?;
    Ok((
        StatusCode::NO_CONTENT,
        [(header::SET_COOKIE, cookie("", 0, secure(&headers)))],
    ))
}

async fn user(state: &AppState) -> Result<User> {
    Ok(
        sqlx::query_as("SELECT username, display_name, avatar_url FROM account WHERE id = 1")
            .fetch_one(&state.0.db)
            .await?,
    )
}

async fn me(State(state): State<AppState>) -> Result<Json<User>> {
    Ok(Json(user(&state).await?))
}

async fn account(
    State(state): State<AppState>,
    ApiJson(patch): ApiJson<AccountPatch>,
) -> Result<Json<User>> {
    if let Some(name) = patch.display_name {
        nonempty(&name, "Display name")?;
        let result = sqlx::query_as("UPDATE account SET display_name = ? WHERE id = 1 RETURNING username, display_name, avatar_url")
            .bind(name).fetch_one(&state.0.db).await?;
        return Ok(Json(result));
    }
    me(State(state)).await
}

async fn password(
    State(state): State<AppState>,
    Extension(session): Extension<Session>,
    ApiJson(data): ApiJson<PasswordChange>,
) -> Result<StatusCode> {
    validate_password(&data.new)?;
    let _guard = state.0.auth_changes.lock().await;
    let current: String = sqlx::query_scalar("SELECT password_hash FROM account WHERE id = 1")
        .fetch_one(&state.0.db)
        .await?;
    if data.current.len() > 4096 || !verify_password(data.current, current).await? {
        return Err(AppError::unauthorized("Current password is incorrect"));
    }
    let hash = hash_password(data.new).await?;
    let mut tx = state.0.db.begin().await?;
    sqlx::query("UPDATE account SET password_hash = ? WHERE id = 1")
        .bind(hash)
        .execute(&mut *tx)
        .await?;
    sqlx::query("DELETE FROM sessions WHERE token_hash != ?")
        .bind(session.0)
        .execute(&mut *tx)
        .await?;
    tx.commit().await?;
    Ok(StatusCode::NO_CONTENT)
}

async fn avatar(State(state): State<AppState>, upload: media::Upload) -> Result<Json<User>> {
    let bytes = upload.read(5 * 1024 * 1024).await?;
    let image = blocking(move || {
        let image = media::decode(&bytes, None)?;
        media::webp(&image.thumbnail(512, 512))
    })
    .await?;
    let _guard = state.0.account_media.lock().await;
    let dir = state.0.config.data_dir.join("avatars");
    let old = user(&state).await?.avatar_url;
    let file = format!("{}.webp", uuid::Uuid::new_v4());
    let path = dir.join(&file);
    tokio::fs::write(&path, image).await?;
    let saved = sqlx::query_as("UPDATE account SET avatar_url = ? WHERE id = 1 RETURNING username, display_name, avatar_url")
        .bind(format!("/api/account/avatar/{file}")).fetch_one(&state.0.db).await;
    match saved {
        Ok(user) => {
            if let Some(old) = old.and_then(|url| url.rsplit('/').next().map(str::to_owned)) {
                let _ = tokio::fs::remove_file(dir.join(old)).await;
            }
            Ok(Json(user))
        }
        Err(error) => {
            let _ = tokio::fs::remove_file(path).await;
            Err(error.into())
        }
    }
}

async fn avatar_file(State(state): State<AppState>, Path(file): Path<String>) -> Result<Response> {
    let dir: PathBuf = state.0.config.data_dir.join("avatars");
    media::serve(&dir, &file).await
}
