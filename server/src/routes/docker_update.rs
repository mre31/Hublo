//! Finds out which containers run an outdated image and recreates them on the new one.
//!
//! The Docker daemon does the registry work (`/distribution/.../json`), so private
//! registries keep using whatever credentials the daemon already has, and Hublo never
//! has to speak the registry protocol. Results are cached because Docker Hub rations
//! anonymous manifest requests.

use std::{
    collections::{HashMap, HashSet},
    sync::{Arc, Mutex},
    time::{Duration, Instant},
};

use axum::{
    Json, Router,
    extract::{Path, State},
    http::StatusCode,
    routing::{get, post},
};
use bollard::{
    Docker,
    models::{ContainerCreateBody, NetworkConnectRequest},
    query_parameters::{
        CreateContainerOptionsBuilder, CreateImageOptionsBuilder, ListContainersOptionsBuilder,
        RemoveContainerOptionsBuilder, RenameContainerOptionsBuilder,
    },
};
use chrono::{DateTime, SecondsFormat, Utc};
use futures_util::{StreamExt, stream};
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value, json};
use tokio::sync::Mutex as AsyncMutex;

use super::docker::docker_error;
use crate::{
    AppState,
    error::{ApiQuery, AppError, Result},
};

/// Registries ration anonymous requests, and images rarely change faster than this.
const CHECK_INTERVAL: Duration = Duration::from_secs(6 * 3600);
/// After a failed check (daemon or network down) try again sooner.
const RETRY_INTERVAL: Duration = Duration::from_secs(10 * 60);
/// A manual "check now" cannot hammer the registries either.
const FORCE_INTERVAL: Duration = Duration::from_secs(5 * 60);
const REGISTRY_TIMEOUT: Duration = Duration::from_secs(20);
const COMPOSE_IMAGE_LABEL: &str = "com.docker.compose.image";

#[derive(Clone, Copy, Serialize, PartialEq)]
#[serde(rename_all = "lowercase")]
enum Status {
    Available,
    Current,
    /// Local builds, images pinned by digest or ID, and registries that did not answer.
    Unknown,
}

#[derive(Clone, Copy, Serialize)]
#[serde(rename_all = "lowercase")]
enum Step {
    Queued,
    Pulling,
    Recreating,
}

#[derive(Clone, Copy)]
enum Job {
    Running(Step),
    Failed(&'static str),
}

#[derive(Default)]
pub struct Updates {
    checked_at: Option<DateTime<Utc>>,
    checking: bool,
    next_auto: Option<Instant>,
    last_started: Option<Instant>,
    statuses: HashMap<String, Status>,
    jobs: HashMap<String, Job>,
    /// Updates run one at a time: pulls are heavy and recreating should not overlap.
    serial: Arc<AsyncMutex<()>>,
}

pub type Shared = Arc<Mutex<Updates>>;

fn lock(shared: &Shared) -> std::sync::MutexGuard<'_, Updates> {
    shared.lock().expect("docker update state lock")
}

pub fn routes() -> Router<AppState> {
    Router::new()
        .route("/docker/updates", get(updates))
        .route("/docker/containers/{id}/update", post(update))
}

#[derive(Deserialize)]
struct CheckQuery {
    #[serde(default)]
    force: bool,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Report {
    checked_at: Option<String>,
    checking: bool,
    items: Vec<Item>,
}

#[derive(Serialize)]
struct Item {
    name: String,
    status: Status,
    job: Option<JobReport>,
}

#[derive(Serialize)]
struct JobReport {
    state: &'static str,
    step: Option<Step>,
    error: Option<&'static str>,
}

fn report(state: &Updates) -> Report {
    let names: HashSet<&String> = state.statuses.keys().chain(state.jobs.keys()).collect();
    let mut items: Vec<Item> = names
        .into_iter()
        .map(|name| Item {
            name: name.clone(),
            status: state.statuses.get(name).copied().unwrap_or(Status::Unknown),
            job: state.jobs.get(name).map(|job| match job {
                Job::Running(step) => JobReport {
                    state: "running",
                    step: Some(*step),
                    error: None,
                },
                Job::Failed(error) => JobReport {
                    state: "failed",
                    step: None,
                    error: Some(error),
                },
            }),
        })
        .collect();
    items.sort_by(|a, b| a.name.cmp(&b.name));
    Report {
        checked_at: state
            .checked_at
            .map(|at| at.to_rfc3339_opts(SecondsFormat::Secs, true)),
        checking: state.checking,
        items,
    }
}

async fn updates(
    State(state): State<AppState>,
    ApiQuery(query): ApiQuery<CheckQuery>,
) -> Json<Report> {
    let shared = state.0.docker.updates.clone();
    let start = {
        let mut guard = lock(&shared);
        let now = Instant::now();
        let due = guard.next_auto.is_none_or(|at| now >= at);
        let forced = query.force
            && guard
                .last_started
                .is_none_or(|at| at.elapsed() >= FORCE_INTERVAL);
        let start = !guard.checking && (due || forced);
        if start {
            guard.checking = true;
            guard.last_started = Some(now);
        }
        start
    };
    if start {
        tokio::spawn(refresh(state));
    }
    Json(report(&lock(&shared)))
}

async fn refresh(state: AppState) {
    let result = check_all(&state).await;
    let mut guard = lock(&state.0.docker.updates);
    guard.checking = false;
    match result {
        Ok(statuses) => {
            guard.statuses = statuses;
            guard.checked_at = Some(Utc::now());
            guard.next_auto = Some(Instant::now() + CHECK_INTERVAL);
        }
        Err(_) => guard.next_auto = Some(Instant::now() + RETRY_INTERVAL),
    }
}

/// Whether the reference names a tag. Docker pulls every tag of a repository when a pull names
/// none, so a reference stored without one (`nginx`, `localhost:5000/app`) must ask for `latest`.
fn has_tag(reference: &str) -> bool {
    reference
        .rsplit('/')
        .next()
        .is_some_and(|name| name.contains(':'))
}

/// A reference worth asking a registry about: not an image ID and not pinned by digest.
fn checkable(reference: &str, image_id: &str) -> bool {
    !reference.is_empty()
        && !reference.contains('@')
        && !reference.starts_with("sha256:")
        && reference != image_id
}

fn local_digests(image: &Value) -> HashSet<String> {
    image["RepoDigests"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|entry| {
            entry
                .as_str()?
                .split_once('@')
                .map(|(_, digest)| digest.to_owned())
        })
        .collect()
}

async fn check_image(docker: &Docker, reference: &str, container_image: &str) -> Status {
    let Ok(tagged) = docker
        .inspect_image(
            reference,
            None::<bollard::query_parameters::InspectImageOptions>,
        )
        .await
    else {
        return Status::Unknown;
    };
    // The tag was pulled again (by hand, or by another tool) but this container still runs the old one.
    if tagged.id.as_deref() != Some(container_image) {
        return Status::Available;
    }
    let local = local_digests(&serde_json::to_value(&tagged).unwrap_or_default());
    // Without a registry digest the image was built or loaded locally.
    if local.is_empty() {
        return Status::Unknown;
    }
    let remote = tokio::time::timeout(
        REGISTRY_TIMEOUT,
        docker.inspect_registry_image(reference, None),
    )
    .await;
    match remote {
        Ok(Ok(remote)) => match remote.descriptor.digest {
            Some(digest) if local.contains(&digest) => Status::Current,
            Some(_) => Status::Available,
            None => Status::Unknown,
        },
        Ok(Err(error)) => {
            tracing::debug!(%error, reference, "could not read the registry digest");
            Status::Unknown
        }
        Err(_) => Status::Unknown,
    }
}

async fn check_all(state: &AppState) -> Result<HashMap<String, Status>> {
    let docker = state.0.docker.quick().await?;
    let containers = docker
        .list_containers(Some(
            ListContainersOptionsBuilder::default().all(true).build(),
        ))
        .await
        .map_err(docker_error)?;
    // The summary shows an image ID once its tag moved on, so read the reference from inspect.
    let described: Vec<Option<(String, (String, String))>> = stream::iter(containers)
        .map(|container| {
            let docker = docker.clone();
            async move {
                let id = container.id.clone()?;
                let name = super::docker::container_name(&container.names, &id);
                let inspected = docker.inspect_container(&id, None).await.ok()?;
                let reference = inspected.config?.image?;
                let image_id = inspected.image?;
                Some((name, (reference, image_id)))
            }
        })
        .buffer_unordered(8)
        .collect()
        .await;
    // Containers sharing an image share one registry request.
    let mut images: HashMap<(String, String), Status> = HashMap::new();
    let mut members: Vec<(String, (String, String))> = Vec::new();
    for (name, key) in described.into_iter().flatten() {
        if checkable(&key.0, &key.1) {
            images.insert(key.clone(), Status::Unknown);
        }
        members.push((name, key));
    }
    let keys: Vec<(String, String)> = images.keys().cloned().collect();
    let checked: Vec<((String, String), Status)> = stream::iter(keys)
        .map(|key| {
            let docker = docker.clone();
            async move {
                let status = check_image(&docker, &key.0, &key.1).await;
                (key, status)
            }
        })
        .buffer_unordered(4)
        .collect()
        .await;
    images.extend(checked);
    Ok(members
        .into_iter()
        .map(|(name, key)| {
            let status = images.get(&key).copied().unwrap_or(Status::Unknown);
            (name, status)
        })
        .collect())
}

async fn update(State(state): State<AppState>, Path(id): Path<String>) -> Result<StatusCode> {
    let docker = state.0.docker.quick().await?;
    let inspected = docker
        .inspect_container(&id, None)
        .await
        .map_err(docker_error)?;
    let name = inspected
        .name
        .as_deref()
        .map(|name| name.trim_start_matches('/').to_owned())
        .filter(|name| !name.is_empty())
        .ok_or_else(|| AppError::not_found("Container not found"))?;
    let serial = {
        let mut guard = lock(&state.0.docker.updates);
        if matches!(guard.jobs.get(&name), Some(Job::Running(_))) {
            return Err(AppError::conflict(
                "This container is already being updated",
            ));
        }
        guard.jobs.insert(name.clone(), Job::Running(Step::Queued));
        guard.serial.clone()
    };
    tokio::spawn(async move {
        let _turn = serial.lock().await;
        let shared = state.0.docker.updates.clone();
        let outcome = perform(&state, &name).await;
        let mut guard = lock(&shared);
        match outcome {
            Ok(()) => {
                guard.jobs.remove(&name);
                guard.statuses.insert(name, Status::Current);
            }
            Err(code) => {
                guard.jobs.insert(name, Job::Failed(code));
            }
        }
    });
    Ok(StatusCode::ACCEPTED)
}

fn set_step(state: &AppState, name: &str, step: Step) {
    lock(&state.0.docker.updates)
        .jobs
        .insert(name.to_owned(), Job::Running(step));
}

/// Pull the image again and, if it changed, replace the container with one on the new image.
/// Errors are short codes for the UI; the detail goes to the log.
async fn perform(state: &AppState, name: &str) -> std::result::Result<(), &'static str> {
    let fail = |code: &'static str| {
        move |error: &dyn std::fmt::Display| {
            tracing::warn!(%error, container = name, "container update failed: {code}");
            code
        }
    };
    let quick = state
        .0
        .docker
        .quick()
        .await
        .map_err(|_| "docker_unavailable")?;
    let pull = state
        .0
        .docker
        .pull()
        .await
        .map_err(|_| "docker_unavailable")?;
    let action = state
        .0
        .docker
        .action()
        .await
        .map_err(|_| "docker_unavailable")?;

    let old = quick
        .inspect_container(name, None)
        .await
        .map_err(|e| fail("inspect_failed")(&e))?;
    let old = serde_json::to_value(&old).map_err(|e| fail("inspect_failed")(&e))?;
    let reference = old["Config"]["Image"]
        .as_str()
        .unwrap_or_default()
        .to_owned();
    let old_image_id = old["Image"].as_str().unwrap_or_default().to_owned();
    if !checkable(&reference, &old_image_id) {
        return Err("not_updatable");
    }

    set_step(state, name, Step::Pulling);
    let mut options = CreateImageOptionsBuilder::default().from_image(&reference);
    if !has_tag(&reference) {
        options = options.tag("latest");
    }
    let options = options.build();
    let mut pulling = pull.create_image(Some(options), None, None);
    while let Some(progress) = pulling.next().await {
        progress.map_err(|e| fail("pull_failed")(&e))?;
    }
    let new_image = quick
        .inspect_image(
            &reference,
            None::<bollard::query_parameters::InspectImageOptions>,
        )
        .await
        .map_err(|e| fail("pull_failed")(&e))?;
    let new_image_id = new_image.id.unwrap_or_default();
    if new_image_id == old_image_id {
        return Ok(());
    }
    let old_image = quick
        .inspect_image(
            &old_image_id,
            None::<bollard::query_parameters::InspectImageOptions>,
        )
        .await
        .ok()
        .and_then(|image| serde_json::to_value(image).ok())
        .unwrap_or_default();

    set_step(state, name, Step::Recreating);
    let plan = Plan::new(&old, &old_image, &reference, &new_image_id)
        .map_err(|e| fail("recreate_failed")(&e))?;
    let old_id = plan.old_id.clone();
    let was_running = old["State"]["Running"].as_bool().unwrap_or(false);

    if was_running {
        action
            .stop_container(&old_id, None)
            .await
            .map_err(|e| fail("recreate_failed")(&e))?;
    }
    let parked = format!(
        "{name}-hublo-old-{}",
        &uuid::Uuid::new_v4().simple().to_string()[..8]
    );
    let rename = |from: &str, to: &str| {
        let options = RenameContainerOptionsBuilder::default().name(to).build();
        let docker = action.clone();
        let from = from.to_owned();
        async move { docker.rename_container(&from, options).await }
    };
    if let Err(error) = rename(&old_id, &parked).await {
        restart(&action, &old_id, was_running).await;
        return Err(fail("recreate_failed")(&error));
    }

    let created = create_replacement(&action, name, &plan).await;
    let new_id = match created {
        Ok(id) => id,
        Err(error) => {
            if let Err(error) = rename(&old_id, name).await {
                tracing::error!(%error, container = name, "could not restore the old container's name");
            }
            restart(&action, &old_id, was_running).await;
            return Err(fail("rolled_back")(&error));
        }
    };
    if was_running && let Err(error) = action.start_container(&new_id, None).await {
        let _ = action
            .remove_container(
                &new_id,
                Some(RemoveContainerOptionsBuilder::default().force(true).build()),
            )
            .await;
        if let Err(error) = rename(&old_id, name).await {
            tracing::error!(%error, container = name, "could not restore the old container's name");
        }
        restart(&action, &old_id, was_running).await;
        return Err(fail("rolled_back")(&error));
    }
    // Volumes stay: the new container mounts them already.
    if let Err(error) = action.remove_container(&old_id, None).await {
        tracing::warn!(%error, container = name, "could not remove the replaced container");
    }
    Ok(())
}

async fn restart(docker: &Docker, id: &str, was_running: bool) {
    if was_running && let Err(error) = docker.start_container(id, None).await {
        tracing::error!(%error, "could not start the original container again");
    }
}

async fn create_replacement(
    docker: &Docker,
    name: &str,
    plan: &Plan,
) -> std::result::Result<String, bollard::errors::Error> {
    let options = CreateContainerOptionsBuilder::default().name(name).build();
    let created = docker
        .create_container(Some(options), plan.body.clone())
        .await?;
    let id = created.id;
    for (network, endpoint) in &plan.extra_networks {
        let connected = docker
            .connect_network(
                network,
                NetworkConnectRequest {
                    container: id.clone(),
                    endpoint_config: Some(endpoint.clone()),
                },
            )
            .await;
        if let Err(error) = connected {
            let _ = docker
                .remove_container(
                    &id,
                    Some(RemoveContainerOptionsBuilder::default().force(true).build()),
                )
                .await;
            return Err(error);
        }
    }
    Ok(id)
}

/// Everything needed to create the replacement, derived from the old container's inspect output.
struct Plan {
    old_id: String,
    body: ContainerCreateBody,
    extra_networks: Vec<(String, bollard::models::EndpointSettings)>,
}

impl Plan {
    fn new(
        old: &Value,
        old_image: &Value,
        reference: &str,
        new_image_id: &str,
    ) -> serde_json::Result<Self> {
        let old_id = old["Id"].as_str().unwrap_or_default().to_owned();
        let short = old_id.get(..12).unwrap_or(&old_id).to_owned();
        let mut config = old["Config"].as_object().cloned().unwrap_or_default();
        config.insert("Image".into(), json!(reference));
        // Docker made the hostname up from the old ID; the new container gets its own.
        if config.get("Hostname").and_then(Value::as_str) == Some(short.as_str()) {
            config.remove("Hostname");
        }
        drop_image_defaults(&mut config, &old_image["Config"]);
        if let Some(labels) = config.get_mut("Labels").and_then(Value::as_object_mut)
            && labels.contains_key(COMPOSE_IMAGE_LABEL)
        {
            // docker compose compares this label with the image to decide whether to recreate.
            labels.insert(COMPOSE_IMAGE_LABEL.into(), json!(new_image_id));
        }

        let mut host = old["HostConfig"].as_object().cloned().unwrap_or_default();
        keep_anonymous_volumes(&mut host, old["Mounts"].as_array());

        let mode = host
            .get("NetworkMode")
            .and_then(Value::as_str)
            .unwrap_or("default");
        let primary = if mode == "default" { "bridge" } else { mode };
        let attachable = !(mode == "host" || mode == "none" || mode.starts_with("container:"));
        let mut primary_endpoint = None;
        let mut extra_networks = Vec::new();
        if attachable {
            for (network, endpoint) in old["NetworkSettings"]["Networks"]
                .as_object()
                .into_iter()
                .flatten()
            {
                let endpoint = clean_endpoint(endpoint, &old_id, &short);
                let endpoint: bollard::models::EndpointSettings = serde_json::from_value(endpoint)?;
                if network == primary {
                    primary_endpoint = Some((network.clone(), endpoint));
                } else {
                    extra_networks.push((network.clone(), endpoint));
                }
            }
        }
        let mut body: ContainerCreateBody = serde_json::from_value(Value::Object(config))?;
        body.host_config = Some(serde_json::from_value(Value::Object(host))?);
        body.networking_config =
            primary_endpoint.map(|(network, endpoint)| bollard::models::NetworkingConfig {
                endpoints_config: Some(HashMap::from([(network, endpoint)])),
            });
        Ok(Self {
            old_id,
            body,
            extra_networks,
        })
    }
}

/// Environment, command, entrypoint and labels that merely repeat the old image's defaults
/// must not pin the new image to the old one's values (PATH, version variables, labels).
fn drop_image_defaults(config: &mut Map<String, Value>, image: &Value) {
    for key in ["Cmd", "Entrypoint"] {
        if config.get(key) == image.get(key) && image.get(key).is_some() {
            config.remove(key);
        }
    }
    let image_env: HashSet<&str> = image["Env"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(Value::as_str)
        .collect();
    if let Some(env) = config.get_mut("Env").and_then(Value::as_array_mut) {
        env.retain(|entry| {
            !entry
                .as_str()
                .is_some_and(|entry| image_env.contains(entry))
        });
    }
    if let (Some(labels), Some(image_labels)) = (
        config.get_mut("Labels").and_then(Value::as_object_mut),
        image["Labels"].as_object(),
    ) {
        labels.retain(|key, value| image_labels.get(key) != Some(value));
    }
}

/// Anonymous volumes (an image's `VOLUME` lines) live only in the old container's mounts.
/// Binding them by name keeps their data in the replacement.
fn keep_anonymous_volumes(host: &mut Map<String, Value>, mounts: Option<&Vec<Value>>) {
    let mut covered: HashSet<String> = HashSet::new();
    for bind in host
        .get("Binds")
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
        .filter_map(Value::as_str)
    {
        if let Some(target) = bind.split(':').nth(1) {
            covered.insert(target.to_owned());
        }
    }
    for mount in host
        .get("Mounts")
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
    {
        if let Some(target) = mount["Target"].as_str() {
            covered.insert(target.to_owned());
        }
    }
    let mut extra = Vec::new();
    for mount in mounts.into_iter().flatten() {
        let (Some("volume"), Some(name), Some(destination)) = (
            mount["Type"].as_str(),
            mount["Name"].as_str(),
            mount["Destination"].as_str(),
        ) else {
            continue;
        };
        let anonymous = name.len() == 64 && name.bytes().all(|byte| byte.is_ascii_hexdigit());
        if anonymous && !covered.contains(destination) {
            let mode = if mount["RW"].as_bool() == Some(false) {
                ":ro"
            } else {
                ""
            };
            extra.push(json!(format!("{name}:{destination}{mode}")));
        }
    }
    if !extra.is_empty() {
        let binds = host.entry("Binds").or_insert_with(|| json!([]));
        if let Some(binds) = binds.as_array_mut() {
            binds.extend(extra);
        } else {
            *binds = Value::Array(extra);
        }
    }
}

/// Keep what the user configured (static address, aliases, links); drop what Docker assigned.
fn clean_endpoint(endpoint: &Value, old_id: &str, short: &str) -> Value {
    let mut clean = Map::new();
    for key in ["IPAMConfig", "Links", "DriverOpts"] {
        if !endpoint[key].is_null() {
            clean.insert(key.into(), endpoint[key].clone());
        }
    }
    if let Some(aliases) = endpoint["Aliases"].as_array() {
        let aliases: Vec<&Value> = aliases
            .iter()
            .filter(|alias| {
                alias
                    .as_str()
                    .is_some_and(|alias| alias != short && alias != old_id)
            })
            .collect();
        clean.insert("Aliases".into(), json!(aliases));
    }
    Value::Object(clean)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn has_tag_ignores_registry_ports() {
        assert!(has_tag("nginx:1.27"));
        assert!(has_tag("localhost:5000/app:v2"));
        assert!(!has_tag("nginx"));
        assert!(!has_tag("localhost:5000/app"));
        assert!(!has_tag("ghcr.io/owner/app"));
    }

    #[test]
    fn digest_pinned_and_local_references_are_skipped() {
        assert!(checkable("nginx:latest", "sha256:abc"));
        assert!(!checkable("nginx@sha256:abc", "sha256:abc"));
        assert!(!checkable("sha256:abc", "sha256:abc"));
        assert!(!checkable("", "sha256:abc"));
    }

    #[test]
    fn plan_keeps_user_settings_and_drops_image_defaults() {
        let id = "a".repeat(64);
        let volume = "b".repeat(64);
        let old = json!({
            "Id": id,
            "Config": {
                "Hostname": "aaaaaaaaaaaa",
                "Image": "app:1",
                "Env": ["PATH=/old", "TOKEN=x"],
                "Cmd": ["serve"],
                "Entrypoint": ["/entry"],
                "Labels": {"org.opencontainers.image.version": "1", "com.docker.compose.image": "sha256:old", "mine": "yes"}
            },
            "HostConfig": {"NetworkMode": "proj_default", "Binds": ["/data:/data"]},
            "Mounts": [
                {"Type": "volume", "Name": volume, "Destination": "/var/lib/x", "RW": true},
                {"Type": "bind", "Source": "/data", "Destination": "/data", "RW": true}
            ],
            "NetworkSettings": {"Networks": {
                "proj_default": {"Aliases": ["web", "aaaaaaaaaaaa"], "IPAddress": "172.1.1.2"},
                "other": {"Aliases": ["aaaaaaaaaaaa"]}
            }}
        });
        let image = json!({"Config": {
            "Env": ["PATH=/old"], "Cmd": ["serve"], "Entrypoint": ["/other"],
            "Labels": {"org.opencontainers.image.version": "1"}
        }});
        let plan = Plan::new(&old, &image, "app:1", "sha256:new").unwrap();
        let body = serde_json::to_value(&plan.body).unwrap();
        assert!(body.get("Hostname").is_none());
        assert!(body.get("Cmd").is_none());
        assert_eq!(body["Entrypoint"], json!(["/entry"]));
        assert_eq!(body["Env"], json!(["TOKEN=x"]));
        assert_eq!(body["Labels"]["com.docker.compose.image"], "sha256:new");
        assert_eq!(body["Labels"]["mine"], "yes");
        assert!(
            body["Labels"]
                .get("org.opencontainers.image.version")
                .is_none()
        );
        assert_eq!(
            body["HostConfig"]["Binds"],
            json!(["/data:/data", format!("{volume}:/var/lib/x")])
        );
        assert_eq!(
            body["NetworkingConfig"]["EndpointsConfig"]["proj_default"]["Aliases"],
            json!(["web"])
        );
        assert_eq!(plan.extra_networks.len(), 1);
        assert_eq!(plan.extra_networks[0].0, "other");
    }
}
