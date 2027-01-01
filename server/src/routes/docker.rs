use std::{
    sync::Arc,
    time::{Duration, Instant},
};

use axum::{
    Extension, Json, Router,
    extract::{
        Path, State, WebSocketUpgrade,
        ws::{CloseFrame, Message, WebSocket, close_code},
    },
    http::StatusCode,
    response::Response,
    routing::{get, post},
};
use bollard::{
    API_DEFAULT_VERSION, Docker,
    container::LogOutput,
    errors::Error,
    models::{
        ContainerCpuStats, ContainerSummaryStateEnum as DockerState, PortSummary,
        PortSummaryTypeEnum,
    },
    query_parameters::{ListContainersOptionsBuilder, LogsOptionsBuilder, StatsOptionsBuilder},
};
use futures_util::{StreamExt, stream};
use serde::{Deserialize, Serialize};
use tokio::sync::OnceCell;

use crate::{
    AppState,
    auth::Session,
    error::{ApiQuery, AppError, Result},
    timestamp,
};

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Container {
    id: String,
    name: String,
    image: String,
    state: &'static str,
    status: String,
    ports: Vec<Port>,
    created_at: String,
    /// Set for containers started by docker compose.
    compose_project: Option<String>,
}

#[derive(Debug, Serialize, PartialEq)]
struct Port {
    private: u16,
    public: Option<u16>,
    protocol: &'static str,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct ContainerStats {
    id: String,
    name: String,
    cpu_percent: f64,
    memory_used: u64,
    memory_limit: u64,
}

#[derive(Deserialize)]
struct LogQuery {
    tail: Option<usize>,
}

pub fn routes() -> Router<AppState> {
    Router::new()
        .route("/docker/status", get(status))
        .route("/docker/containers", get(containers))
        .route("/docker/stats", get(stats))
        .route("/docker/containers/{id}/start", post(start))
        .route("/docker/containers/{id}/stop", post(stop))
        .route("/docker/containers/{id}/restart", post(restart))
        .route("/docker/containers/{id}/logs", get(logs))
        .merge(super::docker_update::routes())
}

const SOCKET: &str = "/var/run/docker.sock";
/// Short calls (listing, inspecting) give up quickly.
const QUICK_TIMEOUT: u64 = 15;
/// Stopping waits for the container's own grace period (10 s by default), so it needs more room.
const ACTION_TIMEOUT: u64 = 180;
const PULL_TIMEOUT: u64 = 3600;
const STATS_TTL: Duration = Duration::from_secs(2);
const MAX_LOG_TAIL: usize = 10_000;

/// Every client must negotiate: older daemons reject bollard's default API version.
async fn negotiated(path: &str, timeout: u64) -> std::result::Result<Docker, Error> {
    Docker::connect_with_unix(path, timeout, API_DEFAULT_VERSION)?
        .negotiate_version()
        .await
}

/// Docker clients are built once (lazily, since the daemon may start after Hublo) and shared.
#[derive(Default)]
pub struct Client {
    quick: OnceCell<Docker>,
    action: OnceCell<Docker>,
    stats: tokio::sync::Mutex<Option<(Instant, Arc<Vec<ContainerStats>>)>>,
    pull: OnceCell<Docker>,
    pub(super) updates: super::docker_update::Shared,
}

impl Client {
    pub(super) async fn quick(&self) -> Result<Docker> {
        self.quick
            .get_or_try_init(|| negotiated(SOCKET, QUICK_TIMEOUT))
            .await
            .cloned()
            .map_err(docker_error)
    }

    /// Pulling an image can take far longer than any other call.
    pub(super) async fn pull(&self) -> Result<Docker> {
        self.pull
            .get_or_try_init(|| negotiated(SOCKET, PULL_TIMEOUT))
            .await
            .cloned()
            .map_err(docker_error)
    }

    pub(super) async fn action(&self) -> Result<Docker> {
        self.action
            .get_or_try_init(|| negotiated(SOCKET, ACTION_TIMEOUT))
            .await
            .cloned()
            .map_err(docker_error)
    }
}

pub(super) fn docker_error(error: Error) -> AppError {
    match error {
        Error::DockerResponseServerError {
            status_code: 404, ..
        } => AppError::not_found("Container not found"),
        Error::DockerResponseServerError {
            status_code: 409,
            message,
        } => {
            tracing::debug!(%message, "Docker conflict");
            AppError::conflict("Docker could not do that in the container's current state")
        }
        Error::DockerResponseServerError {
            status_code: 400,
            message,
        } => {
            tracing::debug!(%message, "Docker rejected the request");
            AppError::invalid("Docker rejected the request")
        }
        error => {
            tracing::debug!(%error, "Docker API unavailable");
            AppError::new(
                StatusCode::SERVICE_UNAVAILABLE,
                "docker_unavailable",
                "Docker is unavailable",
            )
        }
    }
}

async fn status(State(state): State<AppState>) -> Json<serde_json::Value> {
    let version = async {
        state
            .0
            .docker
            .quick()
            .await?
            .version()
            .await
            .map_err(docker_error)
    }
    .await;
    Json(match version {
        Ok(version) => {
            serde_json::json!({"available": true, "version": version.version, "error": null})
        }
        Err(_) => {
            serde_json::json!({"available": false, "version": null, "error": "Docker is unavailable"})
        }
    })
}

pub(super) fn container_name(names: &Option<Vec<String>>, id: &str) -> String {
    names
        .as_ref()
        .and_then(|names| names.first())
        .map(|name| name.trim_start_matches('/').to_owned())
        .unwrap_or_else(|| id.to_owned())
}

/// Docker lists a published port once per host address (IPv4 and IPv6); those rows look the same here.
fn distinct_ports(summaries: Vec<PortSummary>) -> Vec<Port> {
    let mut ports: Vec<Port> = summaries
        .into_iter()
        .filter_map(|port| {
            let protocol = match port.typ? {
                PortSummaryTypeEnum::TCP => "tcp",
                PortSummaryTypeEnum::UDP => "udp",
                _ => return None,
            };
            Some(Port {
                private: port.private_port,
                public: port.public_port,
                protocol,
            })
        })
        .collect();
    // Published ports first: the UI shortens long lists.
    ports.sort_unstable_by_key(|port| {
        (
            port.public.is_none(),
            port.private,
            port.public,
            port.protocol,
        )
    });
    ports.dedup();
    ports
}

async fn containers(State(state): State<AppState>) -> Result<Json<Vec<Container>>> {
    let docker = state.0.docker.quick().await?;
    let summaries = docker
        .list_containers(Some(
            ListContainersOptionsBuilder::default().all(true).build(),
        ))
        .await
        .map_err(docker_error)?;
    let items = summaries
        .into_iter()
        .filter_map(|entry| {
            let id = entry.id.clone()?;
            let name = container_name(&entry.names, &id);
            let state = match entry.state {
                Some(DockerState::RUNNING) => "running",
                Some(DockerState::EXITED | DockerState::STOPPED | DockerState::STOPPING) => {
                    "exited"
                }
                Some(DockerState::PAUSED) => "paused",
                Some(DockerState::RESTARTING) => "restarting",
                Some(DockerState::DEAD | DockerState::REMOVING) => "dead",
                _ => "created",
            };
            let ports = distinct_ports(entry.ports.unwrap_or_default());
            Some(Container {
                id,
                name,
                state,
                ports,
                compose_project: entry
                    .labels
                    .as_ref()
                    .and_then(|labels| labels.get("com.docker.compose.project"))
                    .cloned(),
                image: entry.image.unwrap_or_default(),
                status: entry.status.unwrap_or_default(),
                created_at: timestamp(entry.created.unwrap_or_default()),
            })
        })
        .collect();
    Ok(Json(items))
}

fn cpu_percent(current: Option<&ContainerCpuStats>, previous: Option<&ContainerCpuStats>) -> f64 {
    let (Some(current), Some(previous)) = (current, previous) else {
        return 0.0;
    };
    let delta = |stat: &ContainerCpuStats| {
        stat.cpu_usage
            .as_ref()
            .and_then(|cpu| cpu.total_usage)
            .unwrap_or(0)
    };
    let container_delta = delta(current).saturating_sub(delta(previous));
    let system_delta = current
        .system_cpu_usage
        .unwrap_or(0)
        .saturating_sub(previous.system_cpu_usage.unwrap_or(0));
    let cpus = current
        .online_cpus
        .filter(|count| *count > 0)
        .map(f64::from)
        .unwrap_or_else(|| {
            current
                .cpu_usage
                .as_ref()
                .and_then(|cpu| cpu.percpu_usage.as_ref())
                .map_or(1, |cores| cores.len().max(1)) as f64
        });
    if system_delta == 0 {
        0.0
    } else {
        container_delta as f64 / system_delta as f64 * cpus * 100.0
    }
}

async fn stats(State(state): State<AppState>) -> Result<Json<Arc<Vec<ContainerStats>>>> {
    // Sampling every container takes about a second each, so concurrent callers share one result.
    let mut cache = state.0.docker.stats.lock().await;
    if let Some((taken, stats)) = cache.as_ref()
        && taken.elapsed() < STATS_TTL
    {
        return Ok(Json(stats.clone()));
    }
    let docker = state.0.docker.quick().await?;
    let stats = Arc::new(sample_stats(&docker).await?);
    *cache = Some((Instant::now(), stats.clone()));
    Ok(Json(stats))
}

async fn sample_stats(docker: &Docker) -> Result<Vec<ContainerStats>> {
    let running = docker.list_containers(None).await.map_err(docker_error)?;
    let stats: Vec<Option<ContainerStats>> = stream::iter(running)
        .map(|container| {
            async move {
                let id = container.id.clone()?;
                let name = container_name(&container.names, &id);
                let options = StatsOptionsBuilder::default()
                    .stream(false)
                    .one_shot(false)
                    .build();
                let sample = match docker.stats(&id, Some(options)).next().await {
                    Some(Ok(sample)) => sample,
                    Some(Err(Error::DockerResponseServerError {
                        status_code: 404 | 409,
                        ..
                    }))
                    | None => return None,
                    // One broken container must not hide the others.
                    Some(Err(error)) => {
                        tracing::debug!(%error, %id, "could not sample container stats");
                        return None;
                    }
                };
                let cpu_percent =
                    cpu_percent(sample.cpu_stats.as_ref(), sample.precpu_stats.as_ref());
                let (memory_used, memory_limit) = sample.memory_stats.map_or((0, 0), |memory| {
                    let cache = memory
                        .stats
                        .as_ref()
                        .and_then(|stats| {
                            stats
                                .get("total_inactive_file")
                                .or_else(|| stats.get("inactive_file"))
                        })
                        .copied()
                        .unwrap_or(0);
                    (
                        memory.usage.unwrap_or(0).saturating_sub(cache),
                        memory.limit.unwrap_or(0),
                    )
                });
                Some(ContainerStats {
                    id,
                    name,
                    cpu_percent,
                    memory_used,
                    memory_limit,
                })
            }
        })
        .buffered(16)
        .collect()
        .await;
    Ok(stats.into_iter().flatten().collect())
}

fn action_result<T>(result: std::result::Result<T, Error>) -> Result<StatusCode> {
    match result {
        Ok(_)
        | Err(Error::DockerResponseServerError {
            status_code: 304, ..
        }) => Ok(StatusCode::NO_CONTENT),
        Err(error) => Err(docker_error(error)),
    }
}

async fn start(State(state): State<AppState>, Path(id): Path<String>) -> Result<StatusCode> {
    action_result(
        state
            .0
            .docker
            .action()
            .await?
            .start_container(&id, None)
            .await,
    )
}

async fn stop(State(state): State<AppState>, Path(id): Path<String>) -> Result<StatusCode> {
    action_result(
        state
            .0
            .docker
            .action()
            .await?
            .stop_container(&id, None)
            .await,
    )
}

async fn restart(State(state): State<AppState>, Path(id): Path<String>) -> Result<StatusCode> {
    action_result(
        state
            .0
            .docker
            .action()
            .await?
            .restart_container(&id, None)
            .await,
    )
}

async fn logs(
    State(state): State<AppState>,
    Extension(session): Extension<Session>,
    Path(id): Path<String>,
    ApiQuery(query): ApiQuery<LogQuery>,
    ws: WebSocketUpgrade,
) -> Result<Response> {
    let docker = state.0.docker.quick().await?;
    docker
        .inspect_container(&id, None)
        .await
        .map_err(docker_error)?;
    let tail = query.tail.unwrap_or(200).min(MAX_LOG_TAIL).to_string();
    Ok(session.upgrade(state, ws, move |mut socket| async move {
        stream_logs(&mut socket, docker.clone(), id.clone(), tail).await;
        // The follow stream of a stopped container ends at once. A normal close tells the
        // browser not to reconnect and replay the same tail every second; a running one
        // (e.g. restarted) gets a bare close so the browser attaches again.
        let running = docker
            .inspect_container(&id, None)
            .await
            .ok()
            .and_then(|c| c.state)
            .and_then(|state| state.running)
            .unwrap_or(false);
        let frame = (!running).then(|| CloseFrame {
            code: close_code::NORMAL,
            reason: "eof".into(),
        });
        let _ =
            tokio::time::timeout(Duration::from_secs(1), socket.send(Message::Close(frame))).await;
    }))
}

async fn send_line(socket: &mut WebSocket, bytes: &[u8]) -> bool {
    let bytes = bytes.strip_suffix(b"\r").unwrap_or(bytes);
    let line = String::from_utf8_lossy(bytes).into_owned();
    matches!(
        tokio::time::timeout(
            Duration::from_secs(5),
            socket.send(Message::Text(line.into()))
        )
        .await,
        Ok(Ok(()))
    )
}

async fn stream_logs(socket: &mut WebSocket, docker: Docker, id: String, tail: String) {
    let options = LogsOptionsBuilder::default()
        .follow(true)
        .stdout(true)
        .stderr(true)
        .timestamps(true)
        .tail(&tail)
        .build();
    let log = docker.logs(&id, Some(options));
    tokio::pin!(log);
    let mut pending = [Vec::new(), Vec::new()];
    loop {
        tokio::select! {
            next = log.next() => {
                match next {
                    Some(Ok(chunk)) => {
                        let line = &mut pending[usize::from(matches!(chunk, LogOutput::StdErr { .. }))];
                        for part in chunk.as_ref().split_inclusive(|byte| *byte == b'\n') {
                            line.extend_from_slice(part.strip_suffix(b"\n").unwrap_or(part));
                            if part.ends_with(b"\n") {
                                if !send_line(socket, line).await { return; }
                                line.clear();
                            }
                            if line.len() > 4 * 1024 * 1024 {
                                tracing::warn!("closing Docker log stream with an oversized line");
                                return;
                            }
                        }
                    }
                    Some(Err(error)) => {
                        tracing::debug!(%error, "Docker log stream ended");
                        return;
                    }
                    None => {
                        for line in pending.iter().filter(|line| !line.is_empty()) {
                            if !send_line(socket, line).await { return; }
                        }
                        return;
                    }
                }
            }
            message = socket.recv() => {
                if matches!(message, None | Some(Err(_)) | Some(Ok(Message::Close(_)))) { return; }
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use tokio::{
        io::{AsyncReadExt, AsyncWriteExt},
        net::UnixListener,
    };

    #[test]
    fn ports_published_on_ipv4_and_ipv6_are_listed_once() {
        let summary = |ip: Option<&str>, private, public, typ| PortSummary {
            ip: ip.map(str::to_owned),
            private_port: private,
            public_port: public,
            typ: Some(typ),
        };
        let ports = distinct_ports(vec![
            summary(None, 80, None, PortSummaryTypeEnum::TCP),
            summary(Some("0.0.0.0"), 6881, Some(6881), PortSummaryTypeEnum::TCP),
            summary(Some("0.0.0.0"), 6881, Some(6881), PortSummaryTypeEnum::UDP),
            summary(Some("::"), 6881, Some(6881), PortSummaryTypeEnum::TCP),
            summary(Some("::"), 6881, Some(6881), PortSummaryTypeEnum::UDP),
        ]);
        let port = |private, public, protocol| Port {
            private,
            public,
            protocol,
        };
        assert_eq!(
            ports,
            [
                port(6881, Some(6881), "tcp"),
                port(6881, Some(6881), "udp"),
                port(80, None, "tcp"),
            ]
        );
    }

    /// Behaves like Docker 26: API versions above 1.45 are rejected.
    async fn old_daemon(listener: UnixListener) {
        loop {
            let (mut stream, _) = listener.accept().await.unwrap();
            let mut request = [0; 1024];
            let read = stream.read(&mut request).await.unwrap();
            let request = String::from_utf8_lossy(&request[..read]);
            let path = request.split_whitespace().nth(1).unwrap_or_default();
            let (status, body) = if path == "/version" || path.starts_with("/v1.45/") {
                ("200 OK", r#"{"Version":"26.1.5","ApiVersion":"1.45"}"#)
            } else {
                (
                    "400 Bad Request",
                    r#"{"message":"client version is too new"}"#,
                )
            };
            let response = format!(
                "HTTP/1.1 {status}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
                body.len()
            );
            stream.write_all(response.as_bytes()).await.unwrap();
        }
    }

    #[tokio::test]
    async fn negotiates_down_for_older_daemons() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("docker.sock");
        tokio::spawn(old_daemon(UnixListener::bind(&path).unwrap()));

        let docker = negotiated(path.to_str().unwrap(), 15).await.unwrap();
        assert_eq!(docker.version().await.unwrap().version.unwrap(), "26.1.5");
    }
}
