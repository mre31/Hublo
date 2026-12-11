//! Hourly housekeeping for things that would otherwise pile up forever.

use std::{
    path::Path,
    time::{Duration, SystemTime},
};

use chrono::Utc;

use crate::AppState;

const INTERVAL: Duration = Duration::from_secs(3600);
const THUMBNAIL_AGE: Duration = Duration::from_secs(30 * 24 * 3600);
const FAILED_THUMBNAIL_AGE: Duration = Duration::from_secs(24 * 3600);
/// A freshly uploaded icon is not attached to an app until the form is saved.
const ICON_GRACE: Duration = Duration::from_secs(3600);

pub fn start(state: AppState) {
    tokio::spawn(async move {
        let mut interval = tokio::time::interval(INTERVAL);
        interval.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);
        loop {
            interval.tick().await;
            if let Some(history) = &state.0.usage_history
                && let Err(error) = history.prune(Utc::now().timestamp()).await
            {
                tracing::warn!(%error, "could not prune usage history");
            }
            if let Err(error) = run(&state).await {
                tracing::warn!(%error, "housekeeping failed");
            }
        }
    });
}

async fn run(state: &AppState) -> anyhow::Result<()> {
    sqlx::query("DELETE FROM sessions WHERE expires_at <= ?")
        .bind(Utc::now().timestamp())
        .execute(&state.0.db)
        .await?;
    let data = state.0.config.data_dir.clone();
    expire(&data.join("thumbs"), |name| {
        if name.ends_with(".fail") {
            FAILED_THUMBNAIL_AGE
        } else {
            THUMBNAIL_AGE
        }
    })
    .await;
    remove_unused_icons(state, &data.join("app-icons")).await;
    Ok(())
}

async fn old_enough(entry: &tokio::fs::DirEntry, age: Duration) -> bool {
    entry
        .metadata()
        .await
        .ok()
        .filter(|meta| meta.is_file())
        .and_then(|meta| meta.modified().ok())
        .and_then(|modified| SystemTime::now().duration_since(modified).ok())
        .is_some_and(|elapsed| elapsed > age)
}

async fn expire(directory: &Path, age: impl Fn(&str) -> Duration) {
    let Ok(mut entries) = tokio::fs::read_dir(directory).await else {
        return;
    };
    while let Ok(Some(entry)) = entries.next_entry().await {
        let name = entry.file_name().to_string_lossy().into_owned();
        if old_enough(&entry, age(&name)).await {
            let _ = tokio::fs::remove_file(entry.path()).await;
        }
    }
}

async fn remove_unused_icons(state: &AppState, directory: &Path) {
    let Ok(bodies) = sqlx::query_scalar::<_, String>("SELECT body FROM apps")
        .fetch_all(&state.0.db)
        .await
    else {
        return;
    };
    let Ok(mut entries) = tokio::fs::read_dir(directory).await else {
        return;
    };
    while let Ok(Some(entry)) = entries.next_entry().await {
        let name = entry.file_name().to_string_lossy().into_owned();
        let used = bodies.iter().any(|body| body.contains(&name));
        if !used && old_enough(&entry, ICON_GRACE).await {
            let _ = tokio::fs::remove_file(entry.path()).await;
        }
    }
}
