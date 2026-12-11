//! Persistent aggregates from the live sampler, isolated from the app database.

use std::path::Path;

use chrono::Utc;
use serde::Serialize;
use sqlx::SqlitePool;
use tokio::sync::mpsc;

use super::Usage;
use crate::{db, timestamp};

const MINUTE: i64 = 60;
const ROLLUP: i64 = 15 * MINUTE;
const HOUR: i64 = 60 * MINUTE;
const DAY: i64 = 24 * HOUR;

#[derive(Clone, Copy, Default, serde::Deserialize)]
pub enum Range {
    #[default]
    #[serde(rename = "1h")]
    Hour,
    #[serde(rename = "24h")]
    Day,
    #[serde(rename = "7d")]
    Week,
}

impl Range {
    // Lookback, source resolution, and response resolution, in seconds.
    fn intervals(self) -> (i64, i64, i64) {
        match self {
            Self::Hour => (HOUR, MINUTE, MINUTE),
            Self::Day => (DAY, MINUTE, 5 * MINUTE),
            Self::Week => (7 * DAY, ROLLUP, HOUR),
        }
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct History {
    available: bool,
    start: String,
    end: String,
    bucket_secs: i64,
    points: Vec<Point>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Point {
    ts: String,
    cpu_percent: f64,
    memory_used: u64,
    rx_bytes_per_sec: u64,
    tx_bytes_per_sec: u64,
    gpu_percent: Option<f64>,
}

#[derive(Default)]
struct Minute {
    ts: i64,
    sample_count: i64,
    cpu_sum: f64,
    memory_sum: f64,
    rx_sum: f64,
    tx_sum: f64,
    gpu_sum: f64,
    gpu_count: i64,
}

impl Minute {
    fn add(&mut self, usage: &Usage) {
        self.sample_count += 1;
        self.cpu_sum += f64::from(usage.cpu.percent);
        self.memory_sum += usage.memory.used as f64;
        self.rx_sum += usage.network.rx_bytes_per_sec as f64;
        self.tx_sum += usage.network.tx_bytes_per_sec as f64;
        if let Some(gpu) = &usage.gpu {
            self.gpu_sum += f64::from(gpu.percent);
            self.gpu_count += 1;
        }
    }
}

#[derive(Clone)]
pub struct Store(SqlitePool);

impl Store {
    pub async fn open(path: &Path) -> Option<Self> {
        match Self::connect(path).await {
            Ok(store) => Some(store),
            Err(error) => {
                tracing::warn!(path = %path.display(), %error, "usage history is unavailable");
                None
            }
        }
    }

    async fn connect(path: &Path) -> anyhow::Result<Self> {
        let pool = db::open(path, 2).await?;
        sqlx::query(
            "CREATE TABLE IF NOT EXISTS samples (
                resolution INTEGER NOT NULL,
                ts INTEGER NOT NULL,
                sample_count INTEGER NOT NULL,
                cpu_sum REAL NOT NULL,
                memory_sum REAL NOT NULL,
                rx_sum REAL NOT NULL,
                tx_sum REAL NOT NULL,
                gpu_sum REAL NOT NULL,
                gpu_count INTEGER NOT NULL,
                PRIMARY KEY (resolution, ts)
            ) WITHOUT ROWID",
        )
        .execute(&pool)
        .await?;
        Ok(Self(pool))
    }

    async fn write(&self, minute: Minute) -> Result<(), sqlx::Error> {
        // Both resolutions are updated atomically. Sums and counts preserve the
        // original sample weights, including partial minutes and missing GPUs.
        sqlx::query(
            "INSERT INTO samples VALUES
                (?1, ?2, ?5, ?6, ?7, ?8, ?9, ?10, ?11),
                (?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11)
             ON CONFLICT (resolution, ts) DO UPDATE SET
                sample_count = sample_count + excluded.sample_count,
                cpu_sum = cpu_sum + excluded.cpu_sum,
                memory_sum = memory_sum + excluded.memory_sum,
                rx_sum = rx_sum + excluded.rx_sum,
                tx_sum = tx_sum + excluded.tx_sum,
                gpu_sum = gpu_sum + excluded.gpu_sum,
                gpu_count = gpu_count + excluded.gpu_count",
        )
        .bind(MINUTE)
        .bind(minute.ts)
        .bind(ROLLUP)
        .bind(bucket_start(minute.ts, ROLLUP))
        .bind(minute.sample_count)
        .bind(minute.cpu_sum)
        .bind(minute.memory_sum)
        .bind(minute.rx_sum)
        .bind(minute.tx_sum)
        .bind(minute.gpu_sum)
        .bind(minute.gpu_count)
        .execute(&self.0)
        .await?;
        Ok(())
    }

    async fn points(
        &self,
        source: i64,
        bucket_secs: i64,
        start: i64,
        end: i64,
    ) -> Result<Vec<Point>, sqlx::Error> {
        let rows = sqlx::query_as::<_, (i64, f64, f64, f64, f64, Option<f64>)>(
            "SELECT MAX(ts - ((ts % ?1 + ?1) % ?1), ?3) AS bucket,
                SUM(cpu_sum) / SUM(sample_count),
                SUM(memory_sum) / SUM(sample_count),
                SUM(rx_sum) / SUM(sample_count),
                SUM(tx_sum) / SUM(sample_count),
                SUM(gpu_sum) / NULLIF(SUM(gpu_count), 0)
             FROM samples
             WHERE resolution = ?2 AND ts >= ?3 AND ts < ?4
             GROUP BY bucket ORDER BY bucket",
        )
        .bind(bucket_secs)
        .bind(source)
        .bind(start)
        .bind(end)
        .fetch_all(&self.0)
        .await?;
        Ok(rows
            .into_iter()
            .map(|(ts, cpu_percent, memory, rx, tx, gpu_percent)| Point {
                ts: timestamp(ts),
                cpu_percent,
                memory_used: memory.round() as u64,
                rx_bytes_per_sec: rx.round() as u64,
                tx_bytes_per_sec: tx.round() as u64,
                gpu_percent,
            })
            .collect())
    }

    pub async fn prune(&self, now: i64) -> Result<(), sqlx::Error> {
        sqlx::query(
            "DELETE FROM samples WHERE (resolution = ? AND ts < ?) OR (resolution = ? AND ts < ?)",
        )
        .bind(MINUTE)
        .bind(now - 2 * DAY)
        .bind(ROLLUP)
        .bind(now - 8 * DAY)
        .execute(&self.0)
        .await?;
        Ok(())
    }
}

pub async fn read(store: Option<&Store>, range: Range) -> History {
    read_at(store, range, Utc::now().timestamp()).await
}

async fn read_at(store: Option<&Store>, range: Range, now: i64) -> History {
    let (lookback, source, bucket_secs) = range.intervals();
    let end = bucket_start(now, MINUTE);
    let start = end - lookback;
    let mut result = History {
        available: false,
        start: timestamp(start),
        end: timestamp(end),
        bucket_secs,
        points: Vec::new(),
    };
    if let Some(store) = store {
        match store.points(source, bucket_secs, start, end).await {
            Ok(points) => {
                result.available = true;
                result.points = points;
            }
            Err(error) => tracing::warn!(%error, "could not read usage history"),
        }
    }
    result
}

pub(super) struct Recorder {
    sender: mpsc::Sender<Minute>,
    minute: Option<Minute>,
}

impl Recorder {
    pub(super) fn start(store: Store) -> Self {
        let (sender, mut receiver) = mpsc::channel(2);
        tokio::spawn(async move {
            while let Some(minute) = receiver.recv().await {
                if let Err(error) = store.write(minute).await {
                    tracing::warn!(%error, "could not save usage history");
                }
            }
        });
        Self {
            sender,
            minute: None,
        }
    }

    pub(super) fn record(&mut self, usage: &Usage) {
        let ts = bucket_start(usage.ts.timestamp(), MINUTE);
        let minute = self.minute.get_or_insert_with(|| Minute {
            ts,
            ..Minute::default()
        });
        if minute.ts != ts {
            let complete = std::mem::replace(
                minute,
                Minute {
                    ts,
                    ..Minute::default()
                },
            );
            if let Err(error) = self.sender.try_send(complete) {
                tracing::warn!(%error, "usage history writer could not accept the completed minute");
            }
        }
        minute.add(usage);
    }
}

fn bucket_start(ts: i64, interval: i64) -> i64 {
    ts.div_euclid(interval) * interval
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn rollups_weight_samples_and_ignore_missing_gpu_readings() {
        let dir = tempfile::tempdir().unwrap();
        let store = Store::connect(&dir.path().join("usage.db")).await.unwrap();
        for (ts, count, value, gpu_count) in [
            (DAY, 1, 100., 1),
            (DAY + MINUTE, 9, 0., 0),
            (DAY + ROLLUP, 10, 30., 0),
        ] {
            let sum = value * count as f64;
            store
                .write(Minute {
                    ts,
                    sample_count: count,
                    cpu_sum: sum,
                    memory_sum: sum * 10.,
                    rx_sum: sum * 20.,
                    tx_sum: sum * 30.,
                    gpu_sum: value * gpu_count as f64,
                    gpu_count,
                })
                .await
                .unwrap();
        }

        let minutes = read_at(Some(&store), Range::Hour, DAY + HOUR).await.points;
        assert_eq!(minutes.len(), 3);
        assert_eq!(minutes[0].cpu_percent, 100.);
        assert_eq!(minutes[1].ts, timestamp(DAY + MINUTE));
        assert_eq!(minutes[1].gpu_percent, None);

        let five_minutes = read_at(Some(&store), Range::Day, DAY + HOUR).await.points;
        assert_eq!(five_minutes.len(), 2);
        assert_eq!(five_minutes[0].cpu_percent, 10.);
        assert_eq!(five_minutes[0].memory_used, 100);
        assert_eq!(five_minutes[0].rx_bytes_per_sec, 200);
        assert_eq!(five_minutes[0].tx_bytes_per_sec, 300);
        assert_eq!(five_minutes[0].gpu_percent, Some(100.));
        assert_eq!(five_minutes[1].ts, timestamp(DAY + ROLLUP));

        let week = read_at(Some(&store), Range::Week, DAY + HOUR).await;
        assert_eq!(week.points.len(), 1);
        assert_eq!(week.points[0].cpu_percent, 20.);
        assert_eq!(week.points[0].gpu_percent, Some(100.));
    }

    #[tokio::test]
    async fn downsampling_bounds_points_for_unaligned_windows() {
        let dir = tempfile::tempdir().unwrap();
        let store = Store::connect(&dir.path().join("usage.db")).await.unwrap();
        for (resolution, limit) in [(MINUTE, 2 * DAY), (ROLLUP, 8 * DAY)] {
            sqlx::query(
                "WITH RECURSIVE times(ts) AS (
                    VALUES (0) UNION ALL SELECT ts + ?1 FROM times WHERE ts < ?2
                 )
                 INSERT INTO samples SELECT ?1, ts, 1, 1., 1., 1., 1., 0., 0 FROM times",
            )
            .bind(resolution)
            .bind(limit)
            .execute(&store.0)
            .await
            .unwrap();
        }

        for (range, end, max) in [
            (Range::Hour, DAY + MINUTE, 60),
            (Range::Day, DAY + MINUTE, 289),
            (Range::Week, 7 * DAY + ROLLUP + MINUTE, 169),
        ] {
            let history = read_at(Some(&store), range, end + 22).await;
            assert!(history.available);
            assert_eq!(history.end, timestamp(end));
            assert_eq!(history.points.len(), max);
            assert!(history.points[0].ts >= history.start);
            assert!(history.points.last().unwrap().ts < history.end);
            assert!(history.points.windows(2).all(|p| p[0].ts < p[1].ts));
        }
    }

    #[tokio::test]
    async fn prunes_each_resolution_on_its_own_schedule() {
        let dir = tempfile::tempdir().unwrap();
        let store = Store::connect(&dir.path().join("usage.db")).await.unwrap();
        for ts in [0, DAY, 6 * DAY, 7 * DAY] {
            store
                .write(Minute {
                    ts,
                    sample_count: 1,
                    ..Minute::default()
                })
                .await
                .unwrap();
        }
        store.prune(9 * DAY).await.unwrap();
        let retained = sqlx::query_as::<_, (i64, i64)>(
            "SELECT resolution, ts FROM samples ORDER BY resolution, ts",
        )
        .fetch_all(&store.0)
        .await
        .unwrap();
        assert_eq!(
            retained,
            vec![
                (MINUTE, 7 * DAY),
                (ROLLUP, DAY),
                (ROLLUP, 6 * DAY),
                (ROLLUP, 7 * DAY)
            ]
        );
    }
}
