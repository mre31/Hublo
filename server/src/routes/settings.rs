use axum::{
    Json, Router,
    extract::{DefaultBodyLimit, Path, State},
    http::StatusCode,
    response::Response,
    routing::{delete, get},
};
use image::ImageFormat;
use rust_embed::RustEmbed;
use serde::{Deserialize, Serialize};
use tower_http::limit::RequestBodyLimitLayer;
use uuid::Uuid;

use crate::{
    AppState,
    error::{ApiJson, AppError, Result, blocking},
    services::media,
};

#[derive(Clone, Copy, Deserialize, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Language {
    Tr,
    En,
}

#[derive(Clone, Copy, Deserialize, Serialize, PartialEq, Eq, Hash)]
#[serde(rename_all = "kebab-case")]
enum Widget {
    Cpu,
    Memory,
    Storage,
    Network,
    Clock,
    AppsStatus,
}

#[derive(Clone, Copy, Deserialize, Serialize)]
#[serde(rename_all = "lowercase")]
enum TemperatureUnit {
    C,
    F,
}

#[derive(Clone, Copy, Default, Deserialize, Serialize)]
#[serde(rename_all = "lowercase")]
enum AppIconSize {
    Small,
    #[default]
    Medium,
    Large,
}

#[derive(Clone, Copy, Default, Deserialize, Serialize)]
#[serde(rename_all = "lowercase")]
enum AppSpacing {
    Tight,
    #[default]
    Normal,
    Wide,
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Settings {
    language: Language,
    wallpaper: String,
    widgets: Vec<Widget>,
    font_scale: f64,
    high_contrast: bool,
    temperature_unit: TemperatureUnit,
    // Defaults keep settings saved by an older version readable.
    #[serde(default)]
    app_icon_size: AppIconSize,
    #[serde(default)]
    app_spacing: AppSpacing,
}

impl Settings {
    pub fn initial(language: Language) -> Self {
        Self {
            language,
            wallpaper: builtins()
                .first()
                .map(|item| item.id.clone())
                .unwrap_or_else(|| "forest".into()),
            widgets: vec![
                Widget::Cpu,
                Widget::Memory,
                Widget::Storage,
                Widget::Network,
            ],
            font_scale: 1.0,
            high_contrast: false,
            temperature_unit: TemperatureUnit::C,
            app_icon_size: AppIconSize::default(),
            app_spacing: AppSpacing::default(),
        }
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct SettingsPatch {
    language: Option<Language>,
    wallpaper: Option<String>,
    widgets: Option<Vec<Widget>>,
    font_scale: Option<f64>,
    high_contrast: Option<bool>,
    temperature_unit: Option<TemperatureUnit>,
    app_icon_size: Option<AppIconSize>,
    app_spacing: Option<AppSpacing>,
}

#[derive(RustEmbed)]
#[folder = "assets/wallpapers"]
struct Builtins;

#[derive(Deserialize, sqlx::FromRow)]
struct WallpaperRow {
    id: String,
    name: String,
    file: String,
    accent: String,
}

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct Wallpaper {
    id: String,
    name: String,
    url: String,
    thumb_url: String,
    accent: String,
    builtin: bool,
}

impl WallpaperRow {
    fn into_wallpaper(self, builtin: bool) -> Wallpaper {
        Wallpaper {
            url: format!("/wallpapers/{}", self.file),
            thumb_url: format!("/wallpapers/{}-thumb.webp", self.id),
            id: self.id,
            name: self.name,
            accent: self.accent,
            builtin,
        }
    }
}

fn manifest() -> Vec<WallpaperRow> {
    Builtins::get("manifest.json")
        .and_then(|asset| serde_json::from_slice(&asset.data).ok())
        .unwrap_or_default()
}

fn builtins() -> Vec<WallpaperRow> {
    let files: std::collections::HashSet<_> = Builtins::iter().collect();
    manifest()
        .into_iter()
        .filter(|item| files.contains(item.file.as_str()))
        .collect()
}

pub fn routes() -> Router<AppState> {
    Router::new()
        .route("/settings", get(get_settings).patch(patch_settings))
        .route(
            "/wallpapers",
            get(list)
                .post(upload)
                .layer::<_, std::convert::Infallible>(DefaultBodyLimit::disable())
                .layer(RequestBodyLimitLayer::new(21 * 1024 * 1024)),
        )
        .route("/wallpapers/{id}", delete(remove))
}

pub fn static_routes() -> Router<AppState> {
    Router::new().route("/wallpapers/{file}", get(serve))
}

/// Active wallpaper, readable without a session so login/onboarding can show it.
pub async fn active_wallpaper(state: &AppState) -> Result<Option<Wallpaper>> {
    let raw: Option<String> = sqlx::query_scalar("SELECT settings FROM account WHERE id = 1")
        .fetch_optional(&state.0.db)
        .await?;
    let active = raw
        .and_then(|body| serde_json::from_str::<Settings>(&body).ok())
        .map(|settings| settings.wallpaper);
    let Json(all) = list(State(state.clone())).await?;
    Ok(active
        .and_then(|id| all.iter().find(|item| item.id == id).cloned())
        .or_else(|| all.into_iter().next()))
}

async fn get_settings(State(state): State<AppState>) -> Result<Json<Settings>> {
    let body: String = sqlx::query_scalar("SELECT settings FROM account WHERE id = 1")
        .fetch_one(&state.0.db)
        .await?;
    Ok(Json(serde_json::from_str(&body)?))
}

async fn patch_settings(
    State(state): State<AppState>,
    ApiJson(patch): ApiJson<SettingsPatch>,
) -> Result<Json<Settings>> {
    let _guard = state.0.wallpaper_changes.lock().await;
    let Json(mut settings) = get_settings(State(state.clone())).await?;
    if let Some(value) = patch.language {
        settings.language = value;
    }
    if let Some(value) = patch.widgets {
        let unique: std::collections::HashSet<_> = value.iter().collect();
        if value.len() > 4 || unique.len() != value.len() {
            return Err(AppError::invalid("Choose up to four distinct widgets"));
        }
        settings.widgets = value;
    }
    if let Some(value) = patch.font_scale {
        if ![1.0, 1.125, 1.25].contains(&value) {
            return Err(AppError::invalid("Invalid font scale"));
        }
        settings.font_scale = value;
    }
    if let Some(value) = patch.high_contrast {
        settings.high_contrast = value;
    }
    if let Some(value) = patch.temperature_unit {
        settings.temperature_unit = value;
    }
    if let Some(value) = patch.app_icon_size {
        settings.app_icon_size = value;
    }
    if let Some(value) = patch.app_spacing {
        settings.app_spacing = value;
    }
    if let Some(value) = patch.wallpaper {
        let in_manifest = manifest().iter().any(|item| item.id == value);
        if !in_manifest {
            let exists: bool =
                sqlx::query_scalar("SELECT EXISTS (SELECT 1 FROM wallpapers WHERE id = ?)")
                    .bind(&value)
                    .fetch_one(&state.0.db)
                    .await?;
            if !exists {
                return Err(AppError::not_found("Wallpaper not found"));
            }
        }
        settings.wallpaper = value;
    }
    sqlx::query("UPDATE account SET settings = ? WHERE id = 1")
        .bind(serde_json::to_string(&settings)?)
        .execute(&state.0.db)
        .await?;
    Ok(Json(settings))
}

async fn list(State(state): State<AppState>) -> Result<Json<Vec<Wallpaper>>> {
    let uploads: Vec<WallpaperRow> =
        sqlx::query_as("SELECT id, name, file, accent FROM wallpapers ORDER BY rowid")
            .fetch_all(&state.0.db)
            .await?;
    Ok(Json(
        builtins()
            .into_iter()
            .map(|row| row.into_wallpaper(true))
            .chain(uploads.into_iter().map(|row| row.into_wallpaper(false)))
            .collect(),
    ))
}

async fn upload(State(state): State<AppState>, upload: media::Upload) -> Result<Json<Wallpaper>> {
    let bytes = upload.read(20 * 1024 * 1024).await?;
    let (extension, bytes, accent) = blocking(move || {
        let format = image::guess_format(&bytes)
            .map_err(|_| AppError::invalid("Expected JPG, PNG, or WebP"))?;
        let extension = match format {
            ImageFormat::Jpeg => "jpg",
            ImageFormat::Png => "png",
            ImageFormat::WebP => "webp",
            _ => return Err(AppError::invalid("Expected JPG, PNG, or WebP")),
        };
        let accent = media::accent(&media::decode(&bytes, Some(format))?);
        Ok((extension, bytes, accent))
    })
    .await?;
    let id = Uuid::new_v4().to_string();
    let file = format!("{id}.{extension}");
    let path = state.0.config.data_dir.join("wallpapers").join(&file);
    let name = "Custom wallpaper".to_string();
    tokio::fs::write(&path, bytes).await?;
    let result = sqlx::query("INSERT INTO wallpapers (id, name, file, accent) VALUES (?, ?, ?, ?)")
        .bind(&id)
        .bind(&name)
        .bind(&file)
        .bind(&accent)
        .execute(&state.0.db)
        .await;
    if let Err(error) = result {
        let _ = tokio::fs::remove_file(path).await;
        return Err(error.into());
    }
    Ok(Json(
        WallpaperRow {
            id,
            name,
            file,
            accent,
        }
        .into_wallpaper(false),
    ))
}

async fn remove(State(state): State<AppState>, Path(id): Path<String>) -> Result<StatusCode> {
    let _guard = state.0.wallpaper_changes.lock().await;
    if manifest().iter().any(|item| item.id == id) {
        return Err(AppError::forbidden("Built-in wallpapers cannot be deleted"));
    }
    let mut tx = state.0.db.begin().await?;
    let file: String = sqlx::query_scalar("DELETE FROM wallpapers WHERE id = ? RETURNING file")
        .bind(&id)
        .fetch_optional(&mut *tx)
        .await?
        .ok_or_else(|| AppError::not_found("Wallpaper not found"))?;
    let default = Settings::initial(Language::Tr).wallpaper;
    sqlx::query("UPDATE account SET settings = json_set(settings, '$.wallpaper', ?) WHERE json_extract(settings, '$.wallpaper') = ?")
        .bind(default).bind(&id).execute(&mut *tx).await?;
    tx.commit().await?;
    for file in [file, format!("{id}-thumb.webp")] {
        if let Err(error) =
            tokio::fs::remove_file(state.0.config.data_dir.join("wallpapers").join(file)).await
            && error.kind() != std::io::ErrorKind::NotFound
        {
            tracing::warn!(%error, "could not remove wallpaper asset");
        }
    }
    Ok(StatusCode::NO_CONTENT)
}

async fn serve(State(state): State<AppState>, Path(file): Path<String>) -> Result<Response> {
    media::safe_file(&file)?;
    let dir = state.0.config.data_dir.join("wallpapers");
    if let Some(id) = file.strip_suffix("-thumb.webp") {
        let _guard = state.0.wallpaper_changes.lock().await;
        if let Ok(response) = media::serve(&dir, &file).await {
            return Ok(response);
        }
        let bytes = if let Some(item) = builtins().into_iter().find(|item| item.id == id) {
            Builtins::get(&item.file)
                .ok_or_else(|| AppError::not_found("Wallpaper not found"))?
                .data
                .into_owned()
        } else {
            let original: String = sqlx::query_scalar("SELECT file FROM wallpapers WHERE id = ?")
                .bind(id)
                .fetch_optional(&state.0.db)
                .await?
                .ok_or_else(|| AppError::not_found("Wallpaper not found"))?;
            tokio::fs::read(dir.join(original)).await?
        };
        let path = dir.join(&file);
        let thumb = blocking(move || {
            let image = media::decode(&bytes, None)?;
            let height =
                (u64::from(image.height()) * 480 / u64::from(image.width())).clamp(1, 16384) as u32;
            let thumb = media::webp(&image.resize_exact(
                480,
                height,
                image::imageops::FilterType::Triangle,
            ))?;
            media::atomic_write(&path, &thumb)?;
            Ok(thumb)
        })
        .await?;
        return Ok(media::image_response(&file, thumb));
    }
    if manifest().iter().any(|item| item.file == file)
        && let Some(asset) = Builtins::get(&file)
    {
        return Ok(media::image_response(&file, asset.data.into_owned()));
    }
    let exists: bool =
        sqlx::query_scalar("SELECT EXISTS (SELECT 1 FROM wallpapers WHERE file = ?)")
            .bind(&file)
            .fetch_one(&state.0.db)
            .await?;
    if !exists {
        return Err(AppError::not_found("Wallpaper not found"));
    }
    media::serve(&dir, &file).await
}
