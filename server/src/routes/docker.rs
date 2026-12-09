use std::time::Duration;

use axum::{
    Extension, Json, Router,
    extract::{
        Path, State, WebSocketUpgrade,
        ws::{Message, WebSocket},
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
        ContainerCpuStats, ContainerSummary, ContainerSummaryStateEnum as DockerState,
        PortSummaryTypeEnum,
    },
    query_parameters::{ListContainersOptionsBuilder, LogsOptionsBuilder, StatsOptionsBuilder},
};
use futures_util::{StreamExt, TryStreamExt, stream};
use serde::{Deserialize, Serialize};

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
}

#[derive(Serialize)]
struct Port {
    private: u16,
    public: Option<u16>,
    protocol: &'static str,
}

#[derive(Serialize)]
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
}

const SOCKET: &str = "/var/run/docker.sock";

/// Every client must negotiate: older daemons reject bollard's default API version.
async fn negotiated(path: &str) -> std::result::Result<Docker, Error> {
    Docker::connect_with_unix(path, 15, API_DEFAULT_VERSION)?
        .negotiate_version()
        .await
}

async fn connect() -> Result<Docker> {
    negotiated(SOCKET).await.map_err(docker_error)
}

fn docker_error(error: Error) -> AppError {
    match error {
        Error::DockerResponseServerError {
            status_code: 404, ..
        } => AppError::not_found("Container not found"),
        Error::DockerResponseServerError {
            status_code: 409,
            message,
        } => AppError::conflict(message),
        Error::DockerResponseServerError {
            status_code: 400,
            message,
        } => AppError::invalid(message),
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

async fn status() -> Json<serde_json::Value> {
    let version = async { negotiated(SOCKET).await?.version().await }.await;
    Json(match version {
        Ok(version) => {
            serde_json::json!({"available": true, "version": version.version, "error": null})
        }
        Err(error) => {
            serde_json::json!({"available": false, "version": null, "error": error.to_string()})
        }
    })
}

fn container_name(summary: &ContainerSummary, id: &str) -> String {
    summary
        .names
        .as_ref()
        .and_then(|names| names.first())
        .map(|name| name.trim_start_matches('/').to_owned())
        .unwrap_or_else(|| id.to_owned())
}

async fn containers() -> Result<Json<Vec<Container>>> {
    let docker = connect().await?;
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
            let name = container_name(&entry, &id);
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
            let ports = entry
                .ports
                .unwrap_or_default()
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
            Some(Container {
                id,
                name,
                state,
                ports,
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

async fn stats() -> Result<Json<Vec<ContainerStats>>> {
    let docker = connect().await?;
    let running = docker.list_containers(None).await.map_err(docker_error)?;
    let stats: Vec<Option<ContainerStats>> = stream::iter(running)
        .map(|container| {
            let docker = &docker;
            async move {
                let Some(id) = container.id.clone() else {
                    return Ok(None);
                };
                let name = container_name(&container, &id);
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
                    | None => return Ok(None),
                    Some(Err(error)) => return Err(docker_error(error)),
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
                Ok(Some(ContainerStats {
                    id,
                    name,
                    cpu_percent,
                    memory_used,
                    memory_limit,
                }))
            }
        })
        .buffered(16)
        .try_collect()
        .await?;
    Ok(Json(stats.into_iter().flatten().collect()))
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

async fn start(Path(id): Path<String>) -> Result<StatusCode> {
    action_result(connect().await?.start_container(&id, None).await)
}

async fn stop(Path(id): Path<String>) -> Result<StatusCode> {
    action_result(connect().await?.stop_container(&id, None).await)
}

async fn restart(Path(id): Path<String>) -> Result<StatusCode> {
    action_result(connect().await?.restart_container(&id, None).await)
}

async fn logs(
    State(state): State<AppState>,
    Extension(session): Extension<Session>,
    Path(id): Path<String>,
    ApiQuery(query): ApiQuery<LogQuery>,
    ws: WebSocketUpgrade,
) -> Result<Response> {
    let docker = connect().await?;
    docker
        .inspect_container(&id, None)
        .await
        .map_err(docker_error)?;
    let tail = query.tail.unwrap_or(200).to_string();
    Ok(session.upgrade(state, ws, move |mut socket| async move {
        stream_logs(&mut socket, docker, id, tail).await;
        let _ =
            tokio::time::timeout(Duration::from_secs(1), socket.send(Message::Close(None))).await;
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

        let docker = negotiated(path.to_str().unwrap()).await.unwrap();
        assert_eq!(docker.version().await.unwrap().version.unwrap(), "26.1.5");
    }
}
