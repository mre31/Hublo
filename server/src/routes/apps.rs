use std::{
    collections::HashSet,
    time::{Duration, Instant},
};

use axum::{
    Json, Router,
    extract::{DefaultBodyLimit, Path, State},
    http::StatusCode,
    response::Response,
    routing::{get, patch, post, put},
};
use futures_util::{StreamExt, stream};
use image::ImageFormat;
use serde::{Deserialize, Serialize};
use uuid::Uuid;

use crate::{
    AppState, Nullable,
    error::{ApiJson, AppError, Result, blocking},
    nonempty, now, nullable,
    services::media,
};

#[derive(Clone, Deserialize, PartialEq, Serialize)]
#[serde(tag = "kind", content = "value", rename_all = "lowercase")]
enum AppIcon {
    Url(String),
    Upload(String),
    Dashboard(String),
    Letter(String),
}

#[derive(Clone, Deserialize, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
struct AppData {
    name: String,
    url: String,
    icon: AppIcon,
    category: Option<String>,
    description: Option<String>,
    #[serde(default = "enabled")]
    health_check: bool,
    health_url: Option<String>,
    container_id: Option<String>,
}

fn enabled() -> bool {
    true
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct AppPatch {
    name: Option<String>,
    url: Option<String>,
    icon: Option<AppIcon>,
    #[serde(default, deserialize_with = "nullable")]
    category: Option<Nullable<String>>,
    #[serde(default, deserialize_with = "nullable")]
    description: Option<Nullable<String>>,
    health_check: Option<bool>,
    #[serde(default, deserialize_with = "nullable")]
    health_url: Option<Nullable<String>>,
    #[serde(default, deserialize_with = "nullable")]
    container_id: Option<Nullable<String>>,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct App {
    id: String,
    sort_order: i64,
    created_at: String,
    #[serde(flatten)]
    data: AppData,
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
struct StoredApp {
    created_at: String,
    #[serde(flatten)]
    data: AppData,
}

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct AppStatus {
    id: String,
    status: &'static str,
    latency_ms: Option<u64>,
    http_status: Option<u16>,
    checked_at: Option<String>,
}

impl AppStatus {
    fn unknown(id: String) -> Self {
        Self {
            id,
            status: "unknown",
            latency_ms: None,
            http_status: None,
            checked_at: None,
        }
    }
}

#[derive(Deserialize)]
struct Order {
    ids: Vec<String>,
}

pub fn routes() -> Router<AppState> {
    Router::new()
        .route("/apps", get(list).post(create))
        .route("/apps/{id}", patch(update).delete(remove))
        .route("/apps/order", put(order))
        .route("/apps/status", get(status))
        .route("/apps/{id}/check", post(check))
        .route(
            "/apps/icons",
            post(upload_icon).layer(DefaultBodyLimit::max(3 * 1024 * 1024)),
        )
}

pub fn static_routes() -> Router<AppState> {
    Router::new().route("/app-icons/{file}", get(serve_icon))
}

fn decode((id, sort_order, body): (String, i64, String)) -> Result<App> {
    let stored: StoredApp = serde_json::from_str(&body)?;
    Ok(App {
        id,
        sort_order,
        created_at: stored.created_at,
        data: stored.data,
    })
}

async fn load(state: &AppState) -> Result<Vec<App>> {
    let rows = sqlx::query_as("SELECT id, sort_order, body FROM apps ORDER BY sort_order, id")
        .fetch_all(&state.0.db)
        .await?;
    rows.into_iter().map(decode).collect()
}

async fn find(state: &AppState, id: &str) -> Result<App> {
    decode(
        sqlx::query_as("SELECT id, sort_order, body FROM apps WHERE id = ?")
            .bind(id)
            .fetch_optional(&state.0.db)
            .await?
            .ok_or_else(|| AppError::not_found("App not found"))?,
    )
}

async fn list(State(state): State<AppState>) -> Result<Json<Vec<App>>> {
    Ok(Json(load(&state).await?))
}

fn http_url(value: &str) -> Result<()> {
    let url = reqwest::Url::parse(value)
        .map_err(|_| AppError::invalid("Expected an absolute HTTP or HTTPS URL"))?;
    if !matches!(url.scheme(), "http" | "https") || url.host().is_none() {
        return Err(AppError::invalid("Expected an absolute HTTP or HTTPS URL"));
    }
    Ok(())
}

fn validate(data: &AppData) -> Result<()> {
    nonempty(&data.name, "Name")?;
    http_url(&data.url)?;
    if let Some(url) = &data.health_url {
        http_url(url)?;
    }
    match &data.icon {
        AppIcon::Url(url) => http_url(url)?,
        AppIcon::Upload(url) => {
            let file = url
                .strip_prefix("/app-icons/")
                .ok_or_else(|| AppError::invalid("Invalid uploaded icon URL"))?;
            media::safe_file(file).map_err(|_| AppError::invalid("Invalid uploaded icon URL"))?;
        }
        AppIcon::Dashboard(slug)
            if slug.is_empty()
                || !slug
                    .bytes()
                    .all(|ch| ch.is_ascii_alphanumeric() || b"-_".contains(&ch)) =>
        {
            return Err(AppError::invalid("Invalid dashboard icon slug"));
        }
        AppIcon::Letter(value) if !(1..=2).contains(&value.trim().chars().count()) => {
            return Err(AppError::invalid(
                "Letter icon must contain one or two characters",
            ));
        }
        _ => {}
    }
    Ok(())
}

async fn create(
    State(state): State<AppState>,
    ApiJson(data): ApiJson<AppData>,
) -> Result<Json<App>> {
    validate(&data)?;
    let _guard = state.0.app_changes.lock().await;
    let id = Uuid::new_v4().to_string();
    let created_at = now();
    let body = serde_json::to_string(&StoredApp {
        created_at: created_at.clone(),
        data: data.clone(),
    })?;
    let sort_order = sqlx::query_scalar(
        "INSERT INTO apps (id, sort_order, body) SELECT ?, COALESCE(MAX(sort_order) + 1, 0), ? FROM apps RETURNING sort_order"
    ).bind(&id).bind(body).fetch_one(&state.0.db).await?;
    spawn_check(&state, &id);
    Ok(Json(App {
        id,
        sort_order,
        created_at,
        data,
    }))
}

async fn update(
    State(state): State<AppState>,
    Path(id): Path<String>,
    ApiJson(patch): ApiJson<AppPatch>,
) -> Result<Json<App>> {
    let _guard = state.0.app_changes.lock().await;
    let mut app = find(&state, &id).await?;
    let before = app.data.clone();
    let data = &mut app.data;
    if let Some(value) = patch.name {
        data.name = value;
    }
    if let Some(value) = patch.url {
        data.url = value;
    }
    if let Some(value) = patch.icon {
        data.icon = value;
    }
    if let Some(value) = patch.category {
        data.category = value.into_option();
    }
    if let Some(value) = patch.description {
        data.description = value.into_option();
    }
    if let Some(value) = patch.health_check {
        data.health_check = value;
    }
    if let Some(value) = patch.health_url {
        data.health_url = value.into_option();
    }
    if let Some(value) = patch.container_id {
        data.container_id = value.into_option();
    }
    validate(data)?;
    let body = serde_json::to_string(&StoredApp {
        created_at: app.created_at.clone(),
        data: data.clone(),
    })?;
    sqlx::query("UPDATE apps SET body = ? WHERE id = ?")
        .bind(body)
        .bind(&id)
        .execute(&state.0.db)
        .await?;
    if health_target(data) != health_target(&before) {
        state.0.app_status.write().await.remove(&id);
        spawn_check(&state, &id);
    }
    Ok(Json(app))
}

async fn remove(State(state): State<AppState>, Path(id): Path<String>) -> Result<StatusCode> {
    let _guard = state.0.app_changes.lock().await;
    let result = sqlx::query("DELETE FROM apps WHERE id = ?")
        .bind(&id)
        .execute(&state.0.db)
        .await?;
    if result.rows_affected() == 0 {
        return Err(AppError::not_found("App not found"));
    }
    state.0.app_status.write().await.remove(&id);
    Ok(StatusCode::NO_CONTENT)
}

async fn order(
    State(state): State<AppState>,
    ApiJson(Order { mut ids }): ApiJson<Order>,
) -> Result<StatusCode> {
    let _guard = state.0.app_changes.lock().await;
    let existing: Vec<String> = sqlx::query_scalar("SELECT id FROM apps ORDER BY sort_order, id")
        .fetch_all(&state.0.db)
        .await?;
    let unique: HashSet<_> = ids.iter().cloned().collect();
    if unique.len() != ids.len() || !unique.iter().all(|id| existing.contains(id)) {
        return Err(AppError::invalid(
            "App order contains unknown or duplicate IDs",
        ));
    }
    ids.extend(existing.into_iter().filter(|id| !unique.contains(id)));
    let mut tx = state.0.db.begin().await?;
    for (index, id) in ids.iter().enumerate() {
        sqlx::query("UPDATE apps SET sort_order = ? WHERE id = ?")
            .bind(index as i64)
            .bind(id)
            .execute(&mut *tx)
            .await?;
    }
    tx.commit().await?;
    Ok(StatusCode::NO_CONTENT)
}

/// Check a new or retargeted app right away instead of waiting for the next 30 s sweep.
fn spawn_check(state: &AppState, id: &str) {
    let (state, id) = (state.clone(), id.to_owned());
    tokio::spawn(async move {
        match find(&state, &id).await {
            Ok(app) => {
                if let Err(error) = measure(&state, app).await {
                    tracing::warn!(?error, "app health check failed");
                }
            }
            Err(error) => tracing::debug!(?error, "app vanished before its first check"),
        }
    });
}

fn health_target(data: &AppData) -> Option<&str> {
    data.health_check
        .then_some(data.health_url.as_deref().unwrap_or(&data.url))
}

async fn measure(state: &AppState, app: App) -> Result<AppStatus> {
    let Some(url) = health_target(&app.data) else {
        return Ok(AppStatus::unknown(app.id));
    };
    let start = Instant::now();
    let response = state.0.http.get(url).send().await;
    let http_status = response.ok().map(|response| response.status().as_u16());
    let status = AppStatus {
        id: app.id.clone(),
        status: if http_status.is_some_and(|code| code < 500) {
            "up"
        } else {
            "down"
        },
        latency_ms: Some(start.elapsed().as_millis() as u64),
        http_status,
        checked_at: Some(now()),
    };
    let _guard = state.0.app_changes.lock().await;
    let current = find(state, &app.id).await?;
    if health_target(&current.data) == Some(url) {
        state
            .0
            .app_status
            .write()
            .await
            .insert(app.id, status.clone());
    }
    Ok(status)
}

async fn check(State(state): State<AppState>, Path(id): Path<String>) -> Result<Json<AppStatus>> {
    Ok(Json(measure(&state, find(&state, &id).await?).await?))
}

async fn status(State(state): State<AppState>) -> Result<Json<Vec<AppStatus>>> {
    let apps = load(&state).await?;
    let cache = state.0.app_status.read().await;
    Ok(Json(
        apps.into_iter()
            .map(|app| {
                cache
                    .get(&app.id)
                    .cloned()
                    .unwrap_or_else(|| AppStatus::unknown(app.id))
            })
            .collect(),
    ))
}

pub fn start(state: AppState) {
    tokio::spawn(async move {
        let mut interval = tokio::time::interval(Duration::from_secs(30));
        interval.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);
        loop {
            interval.tick().await;
            match load(&state).await {
                Ok(apps) => {
                    stream::iter(apps)
                        .for_each_concurrent(16, |app| async {
                            if let Err(error) = measure(&state, app).await
                                && error.status != StatusCode::NOT_FOUND
                            {
                                tracing::warn!(?error, "app health check failed");
                            }
                        })
                        .await;
                }
                Err(error) => tracing::warn!(?error, "could not load apps for health checks"),
            }
        }
    });
}

async fn upload_icon(
    State(state): State<AppState>,
    upload: media::Upload,
) -> Result<Json<serde_json::Value>> {
    let bytes = upload.read(2 * 1024 * 1024).await?;
    let (ext, bytes) = blocking(move || {
        let ext = match image::guess_format(&bytes) {
            Ok(format @ (ImageFormat::Jpeg | ImageFormat::Png | ImageFormat::WebP)) => {
                media::decode(&bytes, Some(format))?;
                format.extensions_str()[0]
            }
            _ => {
                let svg = std::str::from_utf8(&bytes)
                    .ok()
                    .and_then(|text| roxmltree::Document::parse(text).ok());
                if svg
                    .as_ref()
                    .is_none_or(|svg| svg.root_element().tag_name().name() != "svg")
                {
                    return Err(AppError::invalid("Expected PNG, SVG, WebP, or JPG"));
                }
                "svg"
            }
        };
        Ok((ext, bytes))
    })
    .await?;
    let file = format!("{}.{ext}", Uuid::new_v4());
    tokio::fs::write(state.0.config.data_dir.join("app-icons").join(&file), bytes).await?;
    Ok(Json(
        serde_json::json!({"url": format!("/app-icons/{file}")}),
    ))
}

async fn serve_icon(State(state): State<AppState>, Path(file): Path<String>) -> Result<Response> {
    media::serve(&state.0.config.data_dir.join("app-icons"), &file).await
}
