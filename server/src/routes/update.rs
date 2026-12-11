use std::{
    path::Path,
    time::{Duration, Instant},
};

use axum::{Json, Router, extract::State, http::StatusCode, routing::get};
use serde::{Deserialize, Serialize};
use tokio::process::Command;

use crate::{
    AppState,
    error::{ApiQuery, AppError, Result},
    services::update::{self, Release},
};

/// GitHub allows 60 anonymous requests an hour.
const CACHE: Duration = Duration::from_secs(60 * 60);
const FORCED_CACHE: Duration = Duration::from_secs(30);

pub type Cache = tokio::sync::Mutex<Option<(Instant, Option<Release>)>>;

#[derive(Deserialize)]
struct CheckQuery {
    #[serde(default)]
    force: bool,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct UpdateInfo {
    current_version: &'static str,
    latest: Option<Latest>,
    available: bool,
    /// False when this host cannot update itself, e.g. the installer has not set up the unit.
    installable: bool,
    state: InstallState,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Latest {
    version: String,
    url: String,
    notes: String,
    published_at: Option<String>,
}

#[derive(Serialize, PartialEq)]
#[serde(rename_all = "lowercase")]
enum InstallState {
    Idle,
    Running,
    Failed,
}

pub fn routes() -> Router<AppState> {
    Router::new().route("/system/update", get(check).post(install))
}

async fn latest(state: &AppState, max_age: Duration) -> Result<Option<Release>> {
    let mut cache = state.0.update.lock().await;
    if let Some((checked, release)) = cache.as_ref()
        && checked.elapsed() < max_age
    {
        return Ok(release.clone());
    }
    let release = async { update::latest(&update::client()?).await }
        .await
        .map_err(|error| {
            tracing::warn!(%error, "update check failed");
            AppError::new(
                StatusCode::BAD_GATEWAY,
                "update_check_failed",
                "Could not reach GitHub to check for updates",
            )
        })?;
    *cache = Some((Instant::now(), release.clone()));
    Ok(release)
}

fn installable(state: &AppState, release: Option<&Release>) -> bool {
    !state.0.config.dev
        && Path::new("/etc/systemd/system")
            .join(update::UNIT)
            .is_file()
        && std::env::current_exe().is_ok_and(|exe| exe.starts_with("/usr/local/bin"))
        && release.is_none_or(|release| release.asset().is_some())
}

async fn install_state(state: &AppState) -> InstallState {
    if state.0.config.dev {
        return InstallState::Idle;
    }
    let output = Command::new("systemctl")
        .args(["show", "--property=ActiveState", "--value", update::UNIT])
        .output()
        .await;
    match output.as_ref().map(|output| output.stdout.trim_ascii()) {
        Ok(b"activating" | b"active") => InstallState::Running,
        Ok(b"failed") => InstallState::Failed,
        _ => InstallState::Idle,
    }
}

async fn check(
    State(state): State<AppState>,
    ApiQuery(query): ApiQuery<CheckQuery>,
) -> Result<Json<UpdateInfo>> {
    let max_age = if query.force { FORCED_CACHE } else { CACHE };
    let release = latest(&state, max_age).await?;
    Ok(Json(UpdateInfo {
        current_version: update::CURRENT,
        available: release.as_ref().is_some_and(Release::is_newer),
        installable: installable(&state, release.as_ref()),
        state: install_state(&state).await,
        latest: release.map(|release| Latest {
            version: release.version().to_owned(),
            url: release.html_url,
            notes: release.body.unwrap_or_default(),
            published_at: release.published_at,
        }),
    }))
}

/// Only starts the root unit. The unit looks up, downloads and verifies the release itself.
async fn install(State(state): State<AppState>) -> Result<StatusCode> {
    let release = latest(&state, CACHE)
        .await?
        .filter(Release::is_newer)
        .ok_or_else(|| AppError::conflict("Hublo is already up to date"))?;
    if !installable(&state, Some(&release)) {
        return Err(AppError::unsupported(
            "This installation cannot update itself. Run deploy/install.sh once.",
        ));
    }
    // The updater restores this copy if the new version does not start, so a release that
    // changed the database cannot leave the previous one stuck with it.
    crate::db::snapshot(
        &state.0.db,
        &state.0.config.data_dir.join(crate::db::PRE_UPDATE),
    )
    .await
    .map_err(|error| AppError::internal(format!("Could not back up the database: {error}")))?;
    // The exact command allowed by deploy/hublo.sudoers.
    let output = Command::new("sudo")
        .args([
            "-n",
            "/usr/bin/systemctl",
            "start",
            "--no-block",
            update::UNIT,
        ])
        .output()
        .await?;
    if !output.status.success() {
        return Err(AppError::internal(String::from_utf8_lossy(&output.stderr)));
    }
    Ok(StatusCode::ACCEPTED)
}
