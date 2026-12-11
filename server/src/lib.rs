mod auth;
pub mod config;
mod db;
mod error;
mod routes;
mod security;
mod services;

use std::{
    collections::{HashMap, HashSet, VecDeque},
    sync::{Arc, Mutex},
};

use axum::{
    Router,
    body::Body,
    extract::{DefaultBodyLimit, Request, State},
    http::{Method, StatusCode, header},
    middleware::{self, Next},
    response::{IntoResponse, Response},
    routing::get,
};
use chrono::{SecondsFormat, Utc};
use config::Config;
use error::AppError;
use routes::{apps, docker, files, settings, smart, storage, system, terminal, update};
pub use services::update::self_update;
use services::usage::{Sampler, Usage, history};
use sqlx::SqlitePool;
use tokio::sync::{Mutex as AsyncMutex, RwLock, Semaphore, watch};
use tower_http::{
    compression::{
        CompressionLayer, Predicate,
        predicate::{DefaultPredicate, NotForContentType},
    },
    trace::TraceLayer,
};
use tracing_subscriber::{EnvFilter, fmt::MakeWriter, util::SubscriberInitExt};

type LogBuffer = Arc<Mutex<VecDeque<String>>>;

#[derive(Clone)]
pub struct AppState(Arc<Inner>);

struct Inner {
    config: Config,
    db: SqlitePool,
    allowed_hosts: HashSet<String>,
    setup_token: Option<String>,
    setup_attempts: auth::Attempts,
    password_checks: Arc<Semaphore>,
    password_changes: watch::Sender<()>,
    zip_slots: Arc<Semaphore>,
    terminal_slots: Arc<Semaphore>,
    login_attempts: auth::Attempts,
    auth_changes: AsyncMutex<()>,
    account_media: AsyncMutex<()>,
    file_changes: Arc<AsyncMutex<()>>,
    mount_changes: AsyncMutex<()>,
    wallpaper_changes: AsyncMutex<()>,
    app_changes: AsyncMutex<()>,
    usage: watch::Sender<Usage>,
    usage_history: Option<history::Store>,
    sampler: Mutex<Option<Sampler>>,
    logs: LogBuffer,
    /// Certificate checks are off here only because it probes user-supplied app URLs.
    health_http: reqwest::Client,
    docker: docker::Client,
    app_status: RwLock<HashMap<String, apps::AppStatus>>,
    ffmpeg: Option<std::path::PathBuf>,
    update: update::Cache,
    smart: smart::Shared,
}

impl AppState {
    pub async fn new(mut config: Config, logs: LogBuffer) -> anyhow::Result<Self> {
        config.prepare().await?;
        let db = db::connect(&config.data_dir.join("hublo.db")).await?;
        let setup_token = auth::prepare_setup(&db, &config.data_dir).await?;
        let mut allowed_hosts = HashSet::from([
            "localhost".into(),
            "hublo.local".into(),
            format!("{}.local", config.mdns_name.to_ascii_lowercase()),
        ]);
        if let Ok(hostname) = sysinfo::System::host_name() {
            let hostname = hostname.trim_end_matches('.').to_ascii_lowercase();
            allowed_hosts.insert(format!("{hostname}.local"));
            allowed_hosts.insert(hostname);
        }
        allowed_hosts.extend(
            config
                .allowed_hosts
                .iter()
                .map(|name| name.trim_end_matches('.').to_ascii_lowercase()),
        );
        let zip_slots = Arc::new(Semaphore::new(config.files.max_concurrent_zips));
        let (sampler, initial) = tokio::task::spawn_blocking(Sampler::new).await??;
        let (usage, _) = watch::channel(initial);
        let usage_history = history::Store::open(&config.data_dir.join("usage.db")).await;
        let ffmpeg = std::env::var_os("PATH").and_then(|path| {
            std::env::split_paths(&path)
                .map(|dir| dir.join("ffmpeg"))
                .find(|path| path.is_file())
        });
        Ok(Self(Arc::new(Inner {
            config,
            allowed_hosts,
            setup_token,
            setup_attempts: Mutex::default(),
            password_checks: Arc::new(Semaphore::new(2)),
            password_changes: watch::channel(()).0,
            zip_slots,
            terminal_slots: Arc::new(Semaphore::new(routes::terminal::MAX_TERMINALS)),
            db,
            usage,
            usage_history,
            logs,
            ffmpeg,
            sampler: Mutex::new(Some(sampler)),
            login_attempts: Mutex::default(),
            auth_changes: AsyncMutex::new(()),
            account_media: AsyncMutex::new(()),
            file_changes: Arc::default(),
            mount_changes: AsyncMutex::new(()),
            wallpaper_changes: AsyncMutex::new(()),
            app_changes: AsyncMutex::new(()),
            docker: docker::Client::default(),
            health_http: reqwest::Client::builder()
                .timeout(std::time::Duration::from_secs(5))
                .danger_accept_invalid_certs(true)
                .build()?,
            app_status: RwLock::default(),
            update: update::Cache::default(),
            smart: smart::Shared::default(),
        })))
    }

    pub fn start_background(&self) {
        if let Some(sampler) = self.0.sampler.lock().expect("sampler lock").take() {
            services::usage::start(self.0.usage.clone(), sampler, self.0.usage_history.clone());
            apps::start(self.clone());
            services::maintenance::start(self.clone());
        }
    }
}

fn api_missing() -> AppError {
    AppError::not_found("Endpoint not found")
}
async fn method_missing() -> AppError {
    AppError::new(
        StatusCode::METHOD_NOT_ALLOWED,
        "invalid_input",
        "Method not allowed",
    )
}

pub fn router(state: AppState) -> Router {
    let public = auth::public_routes().route(
        "/health",
        get(|| async {
            axum::Json(serde_json::json!({"ok": true, "version": env!("CARGO_PKG_VERSION")}))
        }),
    );
    let api = public
        .merge(auth::protected_routes())
        .merge(system::routes())
        .merge(settings::routes())
        .merge(apps::routes())
        .merge(files::routes())
        .merge(storage::routes())
        .merge(smart::routes())
        .merge(docker::routes())
        .merge(terminal::routes())
        .merge(update::routes())
        .fallback(|| async { api_missing() })
        .method_not_allowed_fallback(method_missing)
        .layer(middleware::from_fn_with_state(state.clone(), auth::guard));
    Router::new()
        .nest("/api", api)
        .merge(settings::static_routes())
        .merge(apps::static_routes())
        .fallback(frontend)
        .layer(middleware::from_fn_with_state(
            state.clone(),
            security::guard,
        ))
        .with_state(state.clone())
        .layer(DefaultBodyLimit::max(6 * 1024 * 1024))
        .layer(middleware::from_fn(normalize_rejections))
        .layer(middleware::from_fn_with_state(
            state.clone(),
            security::headers,
        ))
        .layer(
            CompressionLayer::new()
                .gzip(true)
                .br(true)
                // woff2 is already brotli inside; compressing it again only burns CPU.
                .compress_when(
                    DefaultPredicate::new()
                        .and(NotForContentType::const_new("font/"))
                        .and(NotForContentType::const_new("video/"))
                        .and(NotForContentType::const_new("application/zip"))
                        .and(
                            |_: StatusCode,
                             _: axum::http::Version,
                             headers: &axum::http::HeaderMap,
                             _: &axum::http::Extensions| {
                                !headers.contains_key(header::ACCEPT_RANGES)
                            },
                        ),
                ),
        )
        .layer(TraceLayer::new_for_http().make_span_with(
            |request: &Request| tracing::debug_span!("http", method = %request.method()),
        ))
}

async fn normalize_rejections(request: Request, next: Next) -> Response {
    let api = request.uri().path().starts_with("/api/") || request.uri().path() == "/api";
    let response = next.run(request).await;
    let status = response.status();
    if api
        && status.is_client_error()
        && !response.headers().contains_key(header::CONTENT_RANGE)
        && !response
            .headers()
            .get(header::CONTENT_TYPE)
            .is_some_and(|v| v == "application/json")
    {
        return AppError::new(
            status,
            "invalid_input",
            status.canonical_reason().unwrap_or("Invalid request"),
        )
        .into_response();
    }
    response
}

#[cfg(all(hublo_frontend, not(debug_assertions)))]
#[derive(rust_embed::RustEmbed)]
#[folder = "../web/dist"]
struct Frontend;

async fn frontend(State(_state): State<AppState>, request: Request) -> Response {
    if !matches!(*request.method(), Method::GET | Method::HEAD) {
        return method_missing().await.into_response();
    }
    let path = request.uri().path().trim_start_matches('/');
    let path = if path.is_empty() { "index.html" } else { path };
    if path
        .split('/')
        .any(|part| matches!(part, "." | "..") || part.contains('\\'))
    {
        return api_missing().into_response();
    }
    let asset = if let Some(bytes) = frontend_asset(path).await {
        Some((path, bytes))
    } else if path.starts_with("assets/") {
        // A chunk from an older build must not come back as index.html with status 200.
        return api_missing().into_response();
    } else {
        frontend_asset("index.html")
            .await
            .map(|bytes| ("index.html", bytes))
    };
    match asset {
        Some((name, bytes)) => (
            [
                (
                    header::CONTENT_TYPE,
                    mime_guess::from_path(name)
                        .first_or_octet_stream()
                        .to_string(),
                ),
                (
                    header::CACHE_CONTROL,
                    if name.starts_with("assets/") {
                        // Vite puts a content hash in every file name under assets/.
                        "public, max-age=31536000, immutable"
                    } else {
                        // index.html names the current hashes: always revalidate it.
                        "no-cache"
                    }
                    .to_string(),
                ),
            ],
            Body::from(bytes),
        )
            .into_response(),
        None => AppError::not_found(
            "Frontend assets are unavailable. In dev mode, open the Vite server.",
        )
        .into_response(),
    }
}

async fn frontend_asset(path: &str) -> Option<Vec<u8>> {
    #[cfg(debug_assertions)]
    {
        tokio::fs::read(
            std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
                .join("../web/dist")
                .join(path),
        )
        .await
        .ok()
    }
    #[cfg(all(hublo_frontend, not(debug_assertions)))]
    {
        Frontend::get(path).map(|file| file.data.into_owned())
    }
    #[cfg(all(not(hublo_frontend), not(debug_assertions)))]
    {
        let _ = path;
        None
    }
}

pub(crate) fn now() -> String {
    Utc::now().to_rfc3339_opts(SecondsFormat::Nanos, true)
}

pub(crate) fn timestamp(secs: i64) -> String {
    chrono::DateTime::from_timestamp(secs, 0)
        .unwrap_or(chrono::DateTime::UNIX_EPOCH)
        .to_rfc3339_opts(SecondsFormat::Secs, true)
}

pub(crate) fn nonempty(value: &str, label: &str) -> error::Result<()> {
    if value.trim().is_empty() {
        return Err(AppError::invalid(format!("{label} is required")));
    }
    Ok(())
}

#[derive(serde::Deserialize)]
#[serde(untagged)]
enum Nullable<T> {
    Value(T),
    Null,
}

impl<T> Nullable<T> {
    fn into_option(self) -> Option<T> {
        match self {
            Self::Value(value) => Some(value),
            Self::Null => None,
        }
    }
}

fn nullable<'de, D: serde::Deserializer<'de>, T: serde::Deserialize<'de>>(
    deserializer: D,
) -> std::result::Result<Option<Nullable<T>>, D::Error> {
    serde::Deserialize::deserialize(deserializer).map(Some)
}

pub fn tracing_setup(dev: bool) -> LogBuffer {
    let logs = LogBuffer::default();
    let filter =
        EnvFilter::try_from_default_env().unwrap_or_else(|_| "hublo=info,tower_http=info".into());
    let subscriber = tracing_subscriber::fmt()
        .with_env_filter(filter)
        .with_ansi(!dev);
    if dev {
        let _ = subscriber
            .with_writer(RingWriter(logs.clone()))
            .finish()
            .try_init();
    } else {
        let _ = subscriber.finish().try_init();
    }
    logs
}

struct RingWriter(LogBuffer);
struct LogLine<'a>(&'a LogBuffer, Vec<u8>);

impl<'a> MakeWriter<'a> for RingWriter {
    type Writer = LogLine<'a>;
    fn make_writer(&'a self) -> Self::Writer {
        LogLine(&self.0, Vec::new())
    }
}

impl std::io::Write for LogLine<'_> {
    fn write(&mut self, bytes: &[u8]) -> std::io::Result<usize> {
        self.1.extend_from_slice(bytes);
        Ok(bytes.len())
    }
    fn flush(&mut self) -> std::io::Result<()> {
        Ok(())
    }
}

impl Drop for LogLine<'_> {
    fn drop(&mut self) {
        use std::io::Write;
        let _ = std::io::stdout().lock().write_all(&self.1);
        if let Ok(mut logs) = self.0.lock() {
            for line in String::from_utf8_lossy(&self.1).lines() {
                if logs.len() == 1000 {
                    logs.pop_front();
                }
                logs.push_back(line.to_owned());
            }
        }
    }
}
