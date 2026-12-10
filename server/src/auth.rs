use std::{
    collections::{HashMap, VecDeque},
    future::Future,
    net::{IpAddr, Ipv4Addr, Ipv6Addr},
    path::{Path as FsPath, PathBuf},
    sync::Mutex,
    time::{Duration, Instant},
};

use argon2::{Argon2, PasswordHash, PasswordHasher, PasswordVerifier, password_hash::SaltString};
use axum::{
    Extension, Json, Router,
    extract::{
        Path, Request, State, WebSocketUpgrade,
        ws::{Message, WebSocket},
    },
    http::{HeaderMap, HeaderValue, Method, StatusCode, header},
    middleware::Next,
    response::{IntoResponse, Response},
    routing::{get, patch, post},
};
use chrono::Utc;
use rand_core::{OsRng, RngCore};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use sqlx::{Sqlite, SqlitePool, Transaction};
use subtle::ConstantTimeEq;
use tokio::sync::watch;

use crate::{
    AppState,
    error::{ApiJson, AppError, Result, blocking},
    nonempty,
    routes::settings::{Language, Settings},
    security,
    services::media,
};

const MAX_AGE: i64 = 30 * 24 * 60 * 60;
const SESSION_REFRESH: i64 = 60 * 60;
const COOKIE: &str = "hublo_session";

pub type Attempts = Mutex<HashMap<IpAddr, VecDeque<Instant>>>;

#[derive(Clone)]
pub struct Session {
    hash: Vec<u8>,
    key: String,
    secure: bool,
    password_change: watch::Receiver<()>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct AuthenticatedUser {
    #[serde(flatten)]
    user: User,
    session_key: String,
    media_key: String,
}

#[derive(Clone, Copy)]
struct Connection {
    ip: IpAddr,
    secure: bool,
}

impl Session {
    pub fn upgrade<F>(
        self,
        state: AppState,
        ws: WebSocketUpgrade,
        serve: impl FnOnce(WebSocket) -> F + Send + 'static,
    ) -> Response
    where
        F: Future<Output = ()> + Send + 'static,
    {
        ws.protocols(["hublo"])
            .on_upgrade(move |mut socket| async move {
                let mut session = self;
                if session.password_change.has_changed().unwrap_or(true)
                    || !session.active(&state).await
                {
                    let _ = socket.send(Message::Close(None)).await;
                    return;
                }
                tokio::select! {
                    biased;
                    _ = session.revoked(&state) => {}
                    _ = serve(socket) => {}
                }
            })
    }

    async fn active(&self, state: &AppState) -> bool {
        sqlx::query_scalar::<_, bool>(
            "SELECT EXISTS (SELECT 1 FROM sessions WHERE token_hash = ? AND expires_at > ?)",
        )
        .bind(&self.hash)
        .bind(Utc::now().timestamp())
        .fetch_one(&state.0.db)
        .await
        .unwrap_or(false)
    }

    async fn revoked(&mut self, state: &AppState) {
        let mut checks = tokio::time::interval(Duration::from_secs(1));
        loop {
            tokio::select! {
                _ = self.password_change.changed() => return,
                _ = checks.tick() => {
                    if !self.active(state).await { return; }
                }
            }
        }
    }
}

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
    setup_code: Option<String>,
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
        .route("/auth/verify", get(verify))
        .route("/account", patch(account))
        .route("/account/password", post(password))
        .route("/account/avatar", post(avatar))
        .route("/account/avatar/{file}", get(avatar_file))
}

pub async fn guard(State(state): State<AppState>, mut request: Request, next: Next) -> Response {
    match check(&state, &mut request).await {
        Ok(cookie) => {
            let logout = request.method() == Method::POST && request.uri().path() == "/auth/logout";
            let auth_response = matches!(
                request.uri().path(),
                "/setup" | "/auth/login" | "/auth/me" | "/auth/verify"
            );
            let mut response = next.run(request).await;
            if auth_response {
                response
                    .headers_mut()
                    .insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
            }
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
    let peer = security::peer(request);
    let secure = security::secure(state, peer, request.headers());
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
    if public {
        let ip = security::client_ip(state, peer, request.headers())
            .unwrap_or(Ipv4Addr::UNSPECIFIED.into());
        request.extensions_mut().insert(Connection { ip, secure });
        return Ok(None);
    }

    // A forward-auth subrequest copies the client's headers, so it may carry `Upgrade: websocket`
    // for an app's own socket. /auth/verify never upgrades, so it is not treated as one.
    let websocket = path != "/auth/verify"
        && request
            .headers()
            .get(header::UPGRADE)
            .is_some_and(|value| value.as_bytes().eq_ignore_ascii_case(b"websocket"));
    if websocket && !security::websocket_origin(request, secure) {
        return Err(AppError::forbidden("WebSocket origin is not allowed"));
    }
    let token = session_token(request.headers())
        .ok_or_else(|| AppError::unauthorized("Sign in to continue"))?;
    let hash = token_hash(&token);
    // Subscribe before checking the database so an upgrade racing a password change is closed.
    let password_change = state.0.password_changes.subscribe();
    let stored: Option<(Vec<u8>, Option<Vec<u8>>, i64)> = sqlx::query_as(
        "SELECT key_hash, media_hash, expires_at FROM sessions WHERE token_hash = ? AND expires_at > ?",
    )
    .bind(&hash)
    .bind(Utc::now().timestamp())
    .fetch_optional(&state.0.db)
    .await?;
    let Some((stored, stored_media, expires_at)) = stored else {
        return Err(AppError::unauthorized("Session has expired"));
    };
    let has_media = stored_media.is_some();
    // Elements such as <img> and <video> cannot send headers. Cookies are shared by every port
    // on a host, so file URLs also carry a read-only key which only Hublo's origin knows.
    let direct = !websocket && matches!(*method, Method::GET | Method::HEAD);
    let avatar = path
        .strip_prefix("/account/avatar/")
        .is_some_and(|file| !file.contains('/'));
    let file = matches!(path, "/files/raw" | "/files/thumbnail" | "/files/zip")
        && query_media_key(request.uri().query())
            .zip(stored_media)
            .is_some_and(|(key, stored)| matches_hash(&key, &stored));
    // Forward-auth for reverse proxies in front of other apps: the proxy only has the cookie.
    // The answer is a bare status, so a page on another port cannot learn anything from it.
    let verify = path == "/auth/verify";
    if direct && (avatar || file || verify) {
        return Ok(None);
    }

    let key = if websocket {
        websocket_key(request.headers())
    } else {
        request
            .headers()
            .get("x-hublo-key")
            .and_then(|value| value.to_str().ok())
    };
    let key = key
        .filter(|key| matches_hash(key, &stored))
        .ok_or_else(|| AppError::unauthorized("Sign in again to continue"))?
        .to_owned();

    let now = Utc::now().timestamp();
    // Extending the session on every request made each read a SQLite write. Once an
    // hour is plenty for a 30-day lifetime.
    if has_media && expires_at - now > MAX_AGE - SESSION_REFRESH {
        request.extensions_mut().insert(Session {
            hash,
            key,
            secure,
            password_change,
        });
        return Ok(None);
    }
    // Sessions created before media keys existed receive their hash here.
    let update = sqlx::query(
        "UPDATE sessions SET expires_at = ?, media_hash = ? WHERE token_hash = ? AND expires_at > ?",
    )
    .bind(now + MAX_AGE)
    .bind(token_hash(&media_key(&key)))
    .bind(&hash)
    .bind(now)
    .execute(&state.0.db)
    .await?;
    if update.rows_affected() == 0 {
        return Err(AppError::unauthorized("Session has expired"));
    }
    request.extensions_mut().insert(Session {
        hash,
        key,
        secure,
        password_change,
    });
    Ok(Some(cookie(&token, MAX_AGE, secure)))
}

fn websocket_key(headers: &HeaderMap) -> Option<&str> {
    // Axum negotiates from the first protocol header, which is how browsers send the list.
    let protocols = headers.get(header::SEC_WEBSOCKET_PROTOCOL)?.to_str().ok()?;
    let protocols = protocols.split(',').map(str::trim);
    if !protocols.clone().any(|protocol| protocol == "hublo") {
        return None;
    }
    protocols
        .filter_map(|protocol| protocol.strip_prefix("hublo-key."))
        .next()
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

fn matches_hash(secret: &str, stored: &[u8]) -> bool {
    secret.len() == 64 && bool::from(token_hash(secret).as_slice().ct_eq(stored))
}

fn media_key(session_key: &str) -> String {
    hex::encode(token_hash(&format!("hublo-media:{session_key}")))
}

fn query_media_key(query: Option<&str>) -> Option<String> {
    serde_urlencoded::from_str::<Vec<(String, String)>>(query?)
        .ok()?
        .into_iter()
        .find_map(|(name, value)| (name == "mk").then_some(value))
}

fn cookie(token: &str, lifetime: i64, secure: bool) -> HeaderValue {
    let secure = if secure { "; Secure" } else { "" };
    HeaderValue::from_str(&format!(
        "{COOKIE}={token}; Path=/; HttpOnly; SameSite=Lax; Max-Age={lifetime}{secure}"
    ))
    .expect("cookie values are generated by Hublo")
}

fn random_secret() -> String {
    let mut bytes = [0; 32];
    OsRng.fill_bytes(&mut bytes);
    hex::encode(bytes)
}

async fn create_session(tx: &mut Transaction<'_, Sqlite>) -> Result<(String, String)> {
    let epoch = Utc::now().timestamp();
    sqlx::query("DELETE FROM sessions WHERE expires_at <= ?")
        .bind(epoch)
        .execute(&mut **tx)
        .await?;
    let token = random_secret();
    let key = random_secret();
    sqlx::query(
        "INSERT INTO sessions (token_hash, expires_at, key_hash, media_hash) VALUES (?, ?, ?, ?)",
    )
    .bind(token_hash(&token))
    .bind(epoch + MAX_AGE)
    .bind(token_hash(&key))
    .bind(token_hash(&media_key(&key)))
    .execute(&mut **tx)
    .await?;
    Ok((token, key))
}

fn auth_response(user: User, key: String) -> Json<AuthenticatedUser> {
    Json(AuthenticatedUser {
        user,
        media_key: media_key(&key),
        session_key: key,
    })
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

async fn verify_password(state: &AppState, password: String, hash: String) -> Result<bool> {
    let permit = state
        .0
        .password_checks
        .clone()
        .try_acquire_owned()
        .map_err(|_| {
            AppError::new(
                StatusCode::SERVICE_UNAVAILABLE,
                "auth_busy",
                "Sign-in is busy. Try again shortly.",
            )
        })?;
    blocking(move || {
        let _permit = permit;
        let parsed = PasswordHash::new(&hash).map_err(AppError::internal)?;
        Ok(Argon2::default()
            .verify_password(password.as_bytes(), &parsed)
            .is_ok())
    })
    .await
}

async fn setup_status(State(state): State<AppState>) -> Result<impl IntoResponse> {
    let wallpaper = crate::routes::settings::active_wallpaper(&state).await?;
    let needs_setup = needs_setup(&state.0.db).await?;
    Ok(Json(serde_json::json!({
        "needsSetup": needs_setup,
        "setupCodeRequired": needs_setup,
        "wallpaper": wallpaper,
    })))
}

async fn needs_setup(db: &SqlitePool) -> std::result::Result<bool, sqlx::Error> {
    let exists: bool = sqlx::query_scalar("SELECT EXISTS (SELECT 1 FROM account WHERE id = 1)")
        .fetch_one(db)
        .await?;
    Ok(!exists)
}

async fn remove_setup_token(path: &FsPath) -> std::io::Result<()> {
    match tokio::fs::remove_file(path).await {
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(()),
        result => result,
    }
}

pub async fn prepare_setup(db: &SqlitePool, data_dir: &FsPath) -> anyhow::Result<Option<String>> {
    let path = data_dir.join("setup-token");
    if !needs_setup(db).await? {
        remove_setup_token(&path).await?;
        return Ok(None);
    }
    const CHARS: &[u8; 32] = b"ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
    let mut bytes = [0; 16];
    OsRng.fill_bytes(&mut bytes);
    let mut code = String::new();
    for (index, byte) in bytes.into_iter().enumerate() {
        if index > 0 && index % 4 == 0 {
            code.push('-');
        }
        code.push(char::from(CHARS[usize::from(byte & 31)]));
    }
    use std::io::Write;
    let mut file = tempfile::NamedTempFile::new_in(data_dir)?;
    writeln!(file, "{code}")?;
    file.persist(&path)?;
    // The journal and the in-app log view outlive the setup, so the code stays out of them.
    // The installer prints it; in development it is logged for convenience.
    if std::env::var("HUBLO_DEV").as_deref() == Ok("1") {
        tracing::info!(%code, path = %path.display(), "Hublo one-time setup code");
    } else {
        tracing::info!(path = %path.display(), "Hublo setup code written; read it from this file");
    }
    Ok(Some(code))
}

async fn setup(
    State(state): State<AppState>,
    Extension(connection): Extension<Connection>,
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
    if !needs_setup(&state.0.db).await? {
        return Err(already_setup());
    }
    check_rate(&state.0.setup_attempts, connection.ip, "setup")?;
    let code = data
        .setup_code
        .as_deref()
        .unwrap_or_default()
        .trim()
        .to_ascii_uppercase();
    if !state
        .0
        .setup_token
        .as_ref()
        .is_some_and(|expected| bool::from(token_hash(&code).ct_eq(&token_hash(expected))))
    {
        return Err(AppError::forbidden(
            "The setup code is missing or incorrect",
        ));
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
    let (token, key) = create_session(&mut tx).await?;
    tx.commit().await?;
    if let Err(error) = remove_setup_token(&state.0.config.data_dir.join("setup-token")).await {
        tracing::warn!(%error, "could not remove consumed setup code");
    }
    Ok((
        [(
            header::SET_COOKIE,
            cookie(&token, MAX_AGE, connection.secure),
        )],
        auth_response(
            User {
                username: data.username,
                display_name: data.display_name,
                avatar_url: None,
            },
            key,
        ),
    ))
}

fn check_rate(attempts: &Attempts, ip: IpAddr, action: &str) -> Result<()> {
    let ip = match ip {
        IpAddr::V4(_) => ip,
        IpAddr::V6(ip) => IpAddr::V6(Ipv6Addr::from(u128::from(ip) & (u128::MAX << 64))),
    };
    let cutoff = Duration::from_secs(60);
    let now = Instant::now();
    let mut ips = attempts.lock().expect("authentication attempts lock");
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
        return Err(AppError::new(
            StatusCode::TOO_MANY_REQUESTS,
            "rate_limited",
            format!("Too many {action} attempts. Try again in a minute."),
        ));
    }
    times.push_back(now);
    Ok(())
}

async fn login(
    State(state): State<AppState>,
    Extension(connection): Extension<Connection>,
    request: Request,
) -> Result<impl IntoResponse> {
    check_rate(&state.0.login_attempts, connection.ip, "sign-in")?;
    use axum::extract::FromRequest;
    let ApiJson(data) = ApiJson::<Login>::from_request(request, &state).await?;
    let invalid = || AppError::unauthorized("Invalid username or password");
    let account: Option<(User, String)> =
        sqlx::query_as::<_, (String, String, Option<String>, String)>(
            "SELECT username, display_name, avatar_url, password_hash FROM account WHERE id = 1",
        )
        .fetch_optional(&state.0.db)
        .await?
        .map(|(username, display_name, avatar_url, hash)| {
            (
                User {
                    username,
                    display_name,
                    avatar_url,
                },
                hash,
            )
        });
    let Some((user, hash)) = account else {
        return Err(invalid());
    };
    if data.password.len() > 4096
        || !verify_password(&state, data.password, hash.clone()).await?
        || user.username != data.username
    {
        return Err(invalid());
    }
    let _guard = state.0.auth_changes.lock().await;
    let mut tx = state.0.db.begin().await?;
    let still_current: bool = sqlx::query_scalar(
        "SELECT EXISTS (SELECT 1 FROM account WHERE id = 1 AND password_hash = ?)",
    )
    .bind(hash)
    .fetch_one(&mut *tx)
    .await?;
    if !still_current {
        return Err(invalid());
    }
    let (token, key) = create_session(&mut tx).await?;
    tx.commit().await?;
    Ok((
        [(
            header::SET_COOKIE,
            cookie(&token, MAX_AGE, connection.secure),
        )],
        auth_response(user, key),
    ))
}

async fn logout(
    State(state): State<AppState>,
    Extension(session): Extension<Session>,
) -> Result<impl IntoResponse> {
    sqlx::query("DELETE FROM sessions WHERE token_hash = ?")
        .bind(session.hash)
        .execute(&state.0.db)
        .await?;
    Ok((
        StatusCode::NO_CONTENT,
        [(header::SET_COOKIE, cookie("", 0, session.secure))],
    ))
}

async fn user(state: &AppState) -> Result<User> {
    Ok(
        sqlx::query_as("SELECT username, display_name, avatar_url FROM account WHERE id = 1")
            .fetch_one(&state.0.db)
            .await?,
    )
}

async fn me(
    State(state): State<AppState>,
    Extension(session): Extension<Session>,
) -> Result<Json<AuthenticatedUser>> {
    Ok(auth_response(user(&state).await?, session.key))
}

async fn verify() -> StatusCode {
    StatusCode::NO_CONTENT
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
    Ok(Json(user(&state).await?))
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
    if data.current.len() > 4096 || !verify_password(&state, data.current, current).await? {
        // Not 401: the session is fine, and clients sign out on 401.
        return Err(AppError::new(
            StatusCode::FORBIDDEN,
            "wrong_password",
            "Current password is incorrect",
        ));
    }
    let hash = hash_password(data.new).await?;
    let mut tx = state.0.db.begin().await?;
    sqlx::query("UPDATE account SET password_hash = ? WHERE id = 1")
        .bind(hash)
        .execute(&mut *tx)
        .await?;
    sqlx::query("DELETE FROM sessions WHERE token_hash != ?")
        .bind(session.hash)
        .execute(&mut *tx)
        .await?;
    tx.commit().await?;
    state.0.password_changes.send_replace(());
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
