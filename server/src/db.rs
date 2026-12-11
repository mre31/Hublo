use std::{path::Path, time::Duration};

use anyhow::Context;

use sqlx::{
    SqlitePool,
    sqlite::{SqliteConnectOptions, SqliteJournalMode, SqlitePoolOptions},
};

pub async fn connect(path: &Path) -> anyhow::Result<SqlitePool> {
    let file = tokio::fs::OpenOptions::new()
        .write(true)
        .create(true)
        .truncate(false)
        .mode(0o600)
        .open(path)
        .await?;
    use std::os::unix::fs::PermissionsExt;
    file.set_permissions(std::fs::Permissions::from_mode(0o600))
        .await?;
    let options = SqliteConnectOptions::new()
        .filename(path)
        .create_if_missing(true)
        .journal_mode(SqliteJournalMode::Wal)
        .busy_timeout(Duration::from_secs(5));
    let pool = SqlitePoolOptions::new()
        .max_connections(8)
        .connect_with(options)
        .await?;
    let mut migrator = sqlx::migrate!();
    // A rollback or a manual downgrade puts an older binary in front of a database that a newer
    // one has already migrated. Without this the older binary refused to start and systemd kept
    // restarting it. Migrations therefore have to stay additive, so older code still works.
    migrator.set_ignore_missing(true);
    migrator.run(&pool).await?;
    Ok(pool)
}

/// The copy of the database taken right before a self-update, next to the database itself.
pub const PRE_UPDATE: &str = "hublo.db.pre-update";

/// Writes a consistent copy of the live database to `path`, replacing an older one.
pub async fn snapshot(pool: &SqlitePool, path: &Path) -> anyhow::Result<()> {
    match tokio::fs::remove_file(path).await {
        Err(error) if error.kind() != std::io::ErrorKind::NotFound => return Err(error.into()),
        _ => {}
    }
    let target = path.to_str().context("database path must be UTF-8")?;
    sqlx::query("VACUUM INTO ?")
        .bind(target)
        .execute(pool)
        .await?;
    use std::os::unix::fs::PermissionsExt;
    tokio::fs::set_permissions(path, std::fs::Permissions::from_mode(0o600)).await?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn starts_on_a_database_migrated_by_a_newer_version() {
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join("hublo.db");
        let pool = connect(&path).await.unwrap();
        sqlx::query(
            "INSERT INTO _sqlx_migrations (version, description, success, checksum, execution_time) \
             VALUES (9999, 'from a newer release', TRUE, X'00', 0)",
        )
        .execute(&pool)
        .await
        .unwrap();
        sqlx::query("CREATE TABLE from_newer_release (id INTEGER)")
            .execute(&pool)
            .await
            .unwrap();
        pool.close().await;

        let pool = connect(&path).await.unwrap();
        let copy_path = directory.path().join(PRE_UPDATE);
        snapshot(&pool, &copy_path).await.unwrap();
        snapshot(&pool, &copy_path).await.unwrap();
        let copy = connect(&copy_path).await.unwrap();
        let tables: i64 = sqlx::query_scalar(
            "SELECT COUNT(*) FROM sqlite_master WHERE name = 'from_newer_release'",
        )
        .fetch_one(&copy)
        .await
        .unwrap();
        assert_eq!(tables, 1);
    }
}
