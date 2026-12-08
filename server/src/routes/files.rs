use std::{
    collections::HashSet,
    ffi::OsStr,
    fs,
    io::{self, BufReader},
    os::unix::fs::MetadataExt,
    path::{Path as FsPath, PathBuf},
    sync::Arc,
    time::Duration,
};

use async_zip::{Compression, ZipEntryBuilder, base::write::ZipFileWriter};
use axum::{
    Json, Router,
    body::{Body, Bytes},
    extract::{DefaultBodyLimit, Multipart, RawQuery, State},
    http::{HeaderMap, HeaderValue, Method, StatusCode, header},
    response::{IntoResponse, Response},
    routing::{get, post, put},
};
use chrono::{SecondsFormat, Utc};
use futures_util::StreamExt;
use percent_encoding::{NON_ALPHANUMERIC, utf8_percent_encode};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use tokio::io::{AsyncReadExt, AsyncSeekExt, AsyncWriteExt};
use tokio_util::{compat::TokioAsyncReadCompatExt, io::ReaderStream};
use uuid::Uuid;

use crate::{
    AppState,
    error::{ApiJson, ApiQuery, AppError, Result, blocking},
    now,
    services::{
        media, mounts,
        paths::{self, Node, Root, VirtualPath},
    },
};

#[derive(Clone)]
struct Location {
    id: String,
    name: String,
    kind: &'static str,
    root: PathBuf,
    ejectable: bool,
}

impl Location {
    fn open(&self) -> Result<Root> {
        if self.kind == "home" {
            Root::open(&self.root)
        } else {
            Root::at_mount(&self.root)
        }
    }
}

#[derive(Serialize)]
struct LocationView {
    id: String,
    name: String,
    kind: &'static str,
    path: String,
    total: Option<u64>,
    used: Option<u64>,
    ejectable: bool,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct FileEntry {
    name: String,
    path: String,
    kind: &'static str,
    size: u64,
    modified: String,
    mime: Option<String>,
    has_thumbnail: bool,
    child_count: Option<usize>,
}

#[derive(Serialize)]
struct Listing {
    path: String,
    entries: Vec<FileEntry>,
}

#[derive(Serialize, sqlx::FromRow)]
#[serde(rename_all = "camelCase")]
struct TrashItem {
    id: String,
    name: String,
    original_path: String,
    kind: String,
    size: i64,
    deleted_at: String,
}

#[derive(Deserialize)]
struct At {
    path: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct ListQuery {
    path: String,
    #[serde(default)]
    show_hidden: bool,
}

#[derive(Deserialize)]
struct RawFile {
    path: String,
    download: Option<u8>,
}

#[derive(Deserialize)]
struct Thumbnail {
    path: String,
    size: Option<u32>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Rename {
    path: String,
    new_name: String,
}

#[derive(Deserialize)]
struct Transfer {
    paths: Vec<String>,
    destination: String,
}

#[derive(Deserialize)]
struct Paths {
    paths: Vec<String>,
}

#[derive(Deserialize)]
struct Ids {
    ids: Vec<String>,
}

#[derive(Deserialize)]
struct DeleteTrash {
    ids: Option<Vec<String>>,
}

#[derive(Deserialize)]
struct Search {
    q: String,
    path: Option<String>,
    limit: Option<usize>,
}

#[derive(Deserialize)]
struct Content {
    path: String,
    content: String,
}

pub fn routes() -> Router<AppState> {
    Router::new()
        .route("/files/locations", get(locations))
        .route("/files/list", get(list))
        .route("/files/stat", get(stat))
        .route("/files/raw", get(raw))
        .route("/files/thumbnail", get(thumbnail))
        .route("/files/zip", get(zip))
        .route(
            "/files/upload",
            post(upload).layer(DefaultBodyLimit::disable()),
        )
        .route("/files/mkdir", post(mkdir))
        .route("/files/rename", post(rename))
        .route("/files/move", post(move_paths))
        .route("/files/copy", post(copy_paths))
        .route(
            "/files/trash",
            get(list_trash).post(trash).delete(delete_trash),
        )
        .route("/files/trash/restore", post(restore))
        .route("/files/search", get(search))
        .route("/files/recents", get(recents))
        .route("/files/favorites", get(favorites).put(set_favorites))
        .route(
            "/files/content",
            put(content).layer(DefaultBodyLimit::max(32 * 1024 * 1024)),
        )
}

fn configured(state: &AppState) -> Vec<Location> {
    state
        .0
        .config
        .locations
        .iter()
        .map(|location| Location {
            id: location.id.clone(),
            name: location.name.clone(),
            root: location.path.clone(),
            kind: "home",
            ejectable: false,
        })
        .collect()
}

async fn all_locations(state: &AppState) -> Result<Vec<Location>> {
    let mut locations = configured(state);
    locations.extend(
        super::storage::mounted_locations(state)
            .await?
            .into_iter()
            .map(|location| Location {
                id: location.id,
                name: location.name,
                root: location.root,
                kind: location.kind,
                ejectable: location.ejectable,
            }),
    );
    Ok(locations)
}

async fn location(state: &AppState, id: &str) -> Result<Location> {
    if let Some(location) = configured(state).into_iter().find(|item| item.id == id) {
        return Ok(location);
    }
    if id.starts_with("usb-") || id.starts_with("net-") {
        return all_locations(state)
            .await?
            .into_iter()
            .find(|item| item.id == id)
            .ok_or_else(|| AppError::not_found("File location is unavailable"));
    }
    Err(AppError::not_found("File location not found"))
}

async fn locations(State(state): State<AppState>) -> Result<Json<Vec<LocationView>>> {
    let locations = all_locations(&state).await?;
    blocking(move || {
        Ok(Json(
            locations
                .into_iter()
                .map(|location| {
                    let capacity = mounts::space(&location.root);
                    LocationView {
                        path: format!("/{}", location.id),
                        id: location.id,
                        name: location.name,
                        kind: location.kind,
                        ejectable: location.ejectable,
                        total: capacity.map(|(total, _)| total),
                        used: capacity.map(|(_, used)| used),
                    }
                })
                .collect(),
        ))
    })
    .await
}

async fn locate(state: &AppState, value: &str) -> Result<(Location, VirtualPath)> {
    let path = VirtualPath::parse(value)?;
    let location = location(state, &path.id).await?;
    Ok((location, path))
}

fn visible_name(entry: &fs::DirEntry) -> Option<String> {
    let name = entry.file_name().into_string().ok()?;
    paths::valid_component(&name).ok()?;
    Some(name)
}

fn image_format(path: &FsPath) -> Option<image::ImageFormat> {
    image::ImageFormat::from_path(path)
        .ok()
        .filter(|format| format.can_read())
}

fn video_format(path: &FsPath) -> Option<&'static str> {
    match path.extension()?.to_str()?.to_ascii_lowercase().as_str() {
        "mp4" | "m4v" | "mov" | "3gp" | "3g2" => Some("mov"),
        "webm" | "mkv" => Some("matroska"),
        "avi" => Some("avi"),
        "mpg" | "mpeg" => Some("mpeg"),
        "ts" | "mts" | "m2ts" => Some("mpegts"),
        "ogv" => Some("ogg"),
        "wmv" => Some("asf"),
        "flv" => Some("flv"),
        _ => None,
    }
}

fn entry(node: &Node, path: &VirtualPath, video: bool) -> FileEntry {
    let dir = node.metadata.is_dir();
    let name = path.name();
    let file = FsPath::new(name);
    let modified = node.metadata.modified().map_or_else(
        |_| crate::timestamp(0),
        |value| chrono::DateTime::<Utc>::from(value).to_rfc3339_opts(SecondsFormat::Nanos, true),
    );
    FileEntry {
        name: name.to_owned(),
        path: path.to_string(),
        kind: if dir { "dir" } else { "file" },
        size: if dir { 0 } else { node.metadata.len() },
        modified,
        mime: if dir {
            None
        } else {
            mime_guess::from_path(file)
                .first()
                .map(|mime| mime.to_string())
        },
        has_thumbnail: !dir
            && (image_format(file).is_some() || (video && video_format(file).is_some())),
        child_count: if dir {
            node.children().ok().and_then(|mut entries| {
                entries
                    .try_fold(0, |count, entry| {
                        entry.map(|entry| count + usize::from(visible_name(&entry).is_some()))
                    })
                    .ok()
            })
        } else {
            None
        },
    }
}

async fn list(
    State(state): State<AppState>,
    ApiQuery(query): ApiQuery<ListQuery>,
) -> Result<Json<Listing>> {
    let (location, path) = locate(&state, &query.path).await?;
    let video = state.0.ffmpeg.is_some();
    blocking(move || {
        let root = location.open()?;
        let directory = root.resolve(&path)?;
        let mut entries = Vec::new();
        for child in directory.children()? {
            let Some(name) = visible_name(&child?) else {
                continue;
            };
            if !query.show_hidden && name.starts_with('.') {
                continue;
            }
            let child = path.join(&name);
            if let Ok(node) = root.resolve(&child) {
                entries.push(entry(&node, &child, video));
            }
        }
        entries.sort_by(|a, b| {
            a.kind
                .cmp(b.kind)
                .then_with(|| natord::compare_ignore_case(&a.name, &b.name))
                .then_with(|| a.name.cmp(&b.name))
        });
        Ok(Json(Listing {
            path: path.to_string(),
            entries,
        }))
    })
    .await
}

async fn stat(
    State(state): State<AppState>,
    ApiQuery(query): ApiQuery<At>,
) -> Result<Json<FileEntry>> {
    let (loc, path) = locate(&state, &query.path).await?;
    let video = state.0.ffmpeg.is_some();
    blocking(move || {
        let node = loc.open()?.resolve(&path)?;
        Ok(Json(entry(&node, &path, video)))
    })
    .await
}

struct ByteRange {
    start: u64,
    end: u64,
}

impl ByteRange {
    fn len(&self) -> u64 {
        self.end - self.start + 1
    }
}

fn ranges(value: &str, size: u64) -> Option<Vec<ByteRange>> {
    let (unit, values) = value.split_once('=')?;
    if !unit.eq_ignore_ascii_case("bytes") || size == 0 {
        return None;
    }
    let mut ranges = Vec::new();
    for value in values.split(',') {
        if ranges.len() == 16 {
            return None;
        }
        let (start, end) = value.trim().split_once('-')?;
        let (start, end) = if start.is_empty() {
            let suffix: u64 = end.parse().ok()?;
            if suffix == 0 {
                continue;
            }
            (size.saturating_sub(suffix), size - 1)
        } else {
            let start: u64 = start.parse().ok()?;
            let end = if end.is_empty() {
                size - 1
            } else {
                end.parse::<u64>().ok()?.min(size - 1)
            };
            if start >= size || start > end {
                continue;
            }
            (start, end)
        };
        ranges.push(ByteRange { start, end });
    }
    (!ranges.is_empty()).then_some(ranges)
}

fn content_range(range: &ByteRange, size: u64) -> String {
    format!("bytes {}-{}/{size}", range.start, range.end)
}

fn disposition(name: &str) -> String {
    let safe_name: String = name
        .chars()
        .map(|ch| {
            if ch.is_ascii_graphic() && !matches!(ch, '"' | '\\' | '%') || ch == ' ' {
                ch
            } else {
                '_'
            }
        })
        .collect();
    format!(
        "attachment; filename=\"{safe_name}\"; filename*=UTF-8''{}",
        utf8_percent_encode(name, NON_ALPHANUMERIC)
    )
}

fn raw_headers(path: &VirtualPath, download: bool) -> HeaderMap {
    let mut headers = HeaderMap::new();
    let mime = mime_guess::from_path(path.name()).first_or_octet_stream();
    headers.insert(
        header::CONTENT_TYPE,
        HeaderValue::from_str(mime.as_ref()).expect("valid MIME"),
    );
    headers.insert(header::ACCEPT_RANGES, HeaderValue::from_static("bytes"));
    headers.insert(
        header::CACHE_CONTROL,
        HeaderValue::from_static("private, no-cache"),
    );
    if download {
        headers.insert(
            header::CONTENT_DISPOSITION,
            HeaderValue::from_str(&disposition(path.name())).expect("valid filename header"),
        );
    }
    if matches!(
        mime.essence_str(),
        "text/html" | "application/xhtml+xml" | "image/svg+xml" | "text/xml" | "application/xml"
    ) {
        headers.insert(
            header::CONTENT_SECURITY_POLICY,
            HeaderValue::from_static("sandbox; default-src 'none'; style-src 'unsafe-inline'"),
        );
    }
    headers
}

fn byte_stream(
    stream: impl futures_util::Stream<Item = io::Result<Bytes>> + Send + 'static,
) -> Body {
    Body::from_stream(stream)
}

async fn raw(
    State(state): State<AppState>,
    ApiQuery(query): ApiQuery<RawFile>,
    method: Method,
    request: HeaderMap,
) -> Result<Response> {
    if query.download.is_some_and(|download| download > 1) {
        return Err(AppError::invalid("Download must be 0 or 1"));
    }
    let (location, path) = locate(&state, &query.path).await?;
    let file_path = path.clone();
    let (file, size) = blocking(move || {
        let node = location.open()?.resolve(&file_path)?;
        Ok((node.read()?, node.metadata.len()))
    })
    .await?;
    let mut file = tokio::fs::File::from_std(file);
    let mut headers = raw_headers(&path, query.download == Some(1));
    let requested = request
        .get(header::RANGE)
        .filter(|_| !request.contains_key(header::IF_RANGE));
    let partial = if let Some(value) = requested {
        if let Some(ranges) = value.to_str().ok().and_then(|value| ranges(value, size)) {
            Some(ranges)
        } else {
            let mut response = AppError::new(
                StatusCode::RANGE_NOT_SATISFIABLE,
                "invalid_input",
                "Requested byte range is unsatisfiable",
            )
            .into_response();
            response.headers_mut().insert(
                header::CONTENT_RANGE,
                HeaderValue::from_str(&format!("bytes */{size}")).expect("valid content range"),
            );
            response
                .headers_mut()
                .insert(header::ACCEPT_RANGES, HeaderValue::from_static("bytes"));
            return Ok(response);
        }
    } else {
        None
    };
    if method == Method::GET {
        record_recent(&state, &path.to_string()).await?;
    }
    let status = if partial.is_some() {
        StatusCode::PARTIAL_CONTENT
    } else {
        StatusCode::OK
    };
    let body = match partial {
        Some(ranges) if ranges.len() > 1 => {
            let boundary = Uuid::new_v4().simple().to_string();
            let mime = headers[header::CONTENT_TYPE].clone();
            headers.insert(
                header::CONTENT_TYPE,
                HeaderValue::from_str(&format!("multipart/byteranges; boundary={boundary}"))
                    .expect("valid multipart content type"),
            );
            byte_stream(async_stream::try_stream! {
                for range in ranges {
                    let start = format!("--{boundary}\r\nContent-Type: {}\r\nContent-Range: {}\r\n\r\n", mime.to_str().unwrap_or_default(), content_range(&range, size));
                    yield Bytes::from(start);
                    file.seek(std::io::SeekFrom::Start(range.start)).await?;
                    let mut reader = ReaderStream::new((&mut file).take(range.len()));
                    while let Some(chunk) = reader.next().await {
                        yield chunk?;
                    }
                    yield Bytes::from_static(b"\r\n");
                }
                yield Bytes::from(format!("--{boundary}--\r\n"));
                Ok::<(), io::Error>(())?;
            })
        }
        Some(mut ranges) => {
            let range = ranges.pop().expect("parsed range is nonempty");
            headers.insert(
                header::CONTENT_RANGE,
                HeaderValue::from_str(&content_range(&range, size)).expect("valid content range"),
            );
            headers.insert(header::CONTENT_LENGTH, HeaderValue::from(range.len()));
            file.seek(std::io::SeekFrom::Start(range.start)).await?;
            Body::from_stream(ReaderStream::new(file.take(range.len())))
        }
        None => {
            headers.insert(header::CONTENT_LENGTH, HeaderValue::from(size));
            Body::from_stream(ReaderStream::new(file))
        }
    };
    Ok((status, headers, body).into_response())
}

async fn record_recent(state: &AppState, path: &str) -> Result<()> {
    let mut tx = state.0.db.begin().await?;
    sqlx::query("INSERT INTO recents (path, accessed_at) VALUES (?, ?) ON CONFLICT(path) DO UPDATE SET accessed_at = excluded.accessed_at")
        .bind(path).bind(now()).execute(&mut *tx).await?;
    sqlx::query("DELETE FROM recents WHERE path IN (SELECT path FROM recents ORDER BY accessed_at DESC, path LIMIT -1 OFFSET 50)")
        .execute(&mut *tx).await?;
    tx.commit().await?;
    Ok(())
}

async fn thumbnail(
    State(state): State<AppState>,
    ApiQuery(query): ApiQuery<Thumbnail>,
) -> Result<Response> {
    let (location, path) = locate(&state, &query.path).await?;
    let size = query.size.unwrap_or(256);
    if !(1..=1024).contains(&size) {
        return Err(AppError::invalid(
            "Thumbnail size must be between 1 and 1024",
        ));
    }
    let data = state.0.config.data_dir.clone();
    let (node, cached, format, video) = blocking(move || {
        let node = location.open()?.resolve(&path)?;
        node.regular()?;
        let file = FsPath::new(path.name());
        let format = image_format(file);
        let video = video_format(file);
        if format.is_none() && video.is_none() {
            return Err(AppError::not_found("Thumbnail unavailable"));
        }
        let mut hash = Sha256::new();
        hash.update(path.to_string());
        for number in [
            node.metadata.dev(),
            node.metadata.ino(),
            node.metadata.len(),
            node.metadata.mtime() as u64,
            node.metadata.mtime_nsec() as u64,
            u64::from(size),
        ] {
            hash.update(number.to_le_bytes());
        }
        let cached = data
            .join("thumbs")
            .join(format!("{}.webp", hex::encode(hash.finalize())));
        Ok((node, cached, format, video))
    })
    .await?;
    if let Ok(bytes) = tokio::fs::read(&cached).await {
        return Ok(([(header::CONTENT_TYPE, "image/webp")], bytes).into_response());
    }
    let bytes = if let Some(format) = format {
        blocking(move || {
            let mut reader = image::ImageReader::with_format(BufReader::new(node.read()?), format);
            media::limits(&mut reader);
            let image = reader
                .decode()
                .map_err(|_| AppError::not_found("Thumbnail unavailable"))?;
            media::webp(&image.thumbnail(size, size))
        })
        .await?
    } else if let Some((ffmpeg, format)) = state.0.ffmpeg.as_ref().zip(video) {
        let limit = format!("scale={size}:{size}:force_original_aspect_ratio=decrease");
        let output = tokio::time::timeout(
            Duration::from_secs(15),
            tokio::process::Command::new(ffmpeg)
                .args([
                    "-v",
                    "error",
                    "-nostdin",
                    "-protocol_whitelist",
                    "file,pipe",
                    "-f",
                    format,
                    "-i",
                ])
                .arg(node.process_path())
                .args([
                    "-an",
                    "-sn",
                    "-vf",
                    &limit,
                    "-frames:v",
                    "1",
                    "-c:v",
                    "libwebp",
                    "-f",
                    "webp",
                    "pipe:1",
                ])
                .kill_on_drop(true)
                .output(),
        )
        .await;
        match output {
            Ok(Ok(output)) if output.status.success() && !output.stdout.is_empty() => output.stdout,
            _ => return Err(AppError::not_found("Thumbnail unavailable")),
        }
    } else {
        return Err(AppError::not_found("Thumbnail unavailable"));
    };
    let bytes = blocking(move || {
        media::atomic_write(&cached, &bytes)?;
        Ok(bytes)
    })
    .await?;
    Ok(([(header::CONTENT_TYPE, "image/webp")], bytes).into_response())
}

async fn upload(
    State(state): State<AppState>,
    ApiQuery(query): ApiQuery<At>,
    multipart: std::result::Result<Multipart, axum::extract::multipart::MultipartRejection>,
) -> Result<Json<Vec<FileEntry>>> {
    let mut multipart = multipart.map_err(|error| AppError::invalid(error.body_text()))?;
    let (location, target) = locate(&state, &query.path).await?;
    let root = blocking(move || Ok(Arc::new(location.open()?))).await?;
    let base = target.clone();
    let root_ref = root.clone();
    blocking(move || root_ref.resolve(&base)?.dir()).await?;
    let mut uploaded = Vec::new();
    while let Some(mut field) = multipart
        .next_field()
        .await
        .map_err(media::multipart_error)?
    {
        if field.name() != Some("file") {
            continue;
        }
        let filename = field
            .file_name()
            .ok_or_else(|| AppError::invalid("Upload part is missing its filename"))?
            .to_owned();
        paths::upload_parts(&filename)?;
        let _guard = state.0.file_changes.lock().await;
        let root_ref = root.clone();
        let base = target.clone();
        let (virtual_dir, dir, staged, name) = blocking(move || {
            let parts = paths::upload_parts(&filename)?;
            let (name, subdirs) = parts.split_last().expect("validated upload name");
            let (virtual_dir, dir) = root_ref.make_dirs(&base, subdirs)?;
            let staged = paths::temp_file(&dir)?;
            Ok((virtual_dir, dir, staged, (*name).to_owned()))
        })
        .await?;
        let mut file = tokio::fs::File::from_std(staged.reopen()?);
        let mut written = 0u64;
        while let Some(chunk) = field.chunk().await.map_err(media::multipart_error)? {
            written = written.saturating_add(chunk.len() as u64);
            if written > state.0.config.files.max_upload_bytes {
                return Err(media::too_large());
            }
            file.write_all(&chunk).await?;
        }
        file.flush().await?;
        drop(file);
        let video = state.0.ffmpeg.is_some();
        let result = blocking(move || {
            let name = paths::publish_upload(staged, &dir, &name)?;
            let node = dir.child(OsStr::new(&name))?;
            Ok(entry(&node, &virtual_dir.join(&name), video))
        })
        .await?;
        record_recent(&state, &result.path).await?;
        uploaded.push(result);
    }
    if uploaded.is_empty() {
        return Err(AppError::invalid("Missing multipart file field"));
    }
    Ok(Json(uploaded))
}

async fn mkdir(
    State(state): State<AppState>,
    ApiJson(query): ApiJson<At>,
) -> Result<Json<FileEntry>> {
    let _guard = state.0.file_changes.lock().await;
    let (loc, path) = locate(&state, &query.path).await?;
    blocking(move || {
        let root = loc.open()?;
        let (parent, leaf) = root.parent(&path)?;
        paths::mkdir(&parent, &leaf)?;
        Ok(Json(entry(&root.resolve(&path)?, &path, false)))
    })
    .await
}

fn no_mounts(node: &Node) -> Result<()> {
    if node.metadata.is_dir() {
        let path = node.real_path()?;
        if mounts::mount_table()?
            .iter()
            .any(|mount| mount.path.starts_with(&path))
        {
            return Err(AppError::forbidden(
                "Cannot modify a mountpoint or its ancestor",
            ));
        }
    }
    Ok(())
}

async fn rename(
    State(state): State<AppState>,
    ApiJson(data): ApiJson<Rename>,
) -> Result<Json<FileEntry>> {
    paths::valid_component(&data.new_name)?;
    paths::upload_parts(&data.new_name)?;
    let _guard = state.0.file_changes.lock().await;
    let (loc, path) = locate(&state, &data.path).await?;
    let video = state.0.ffmpeg.is_some();
    blocking(move || {
        let root = loc.open()?;
        let node = root.resolve(&path)?;
        let (parent_path, leaf) = path.leaf()?;
        let parent = root.resolve(&parent_path)?;
        if leaf == data.new_name {
            return Ok(Json(entry(&node, &path, video)));
        }
        no_mounts(&node)?;
        paths::rename(
            &parent,
            OsStr::new(leaf),
            &parent,
            OsStr::new(&data.new_name),
        )?;
        // A link can change meaning after relocation. Use the previously validated metadata.
        Ok(Json(entry(&node, &parent_path.join(&data.new_name), video)))
    })
    .await
}

async fn resolve_sources(
    state: &AppState,
    paths: Vec<String>,
) -> Result<Vec<(Location, VirtualPath)>> {
    let mut result = Vec::new();
    let mut unique = HashSet::new();
    for value in paths {
        let (location, path) = locate(state, &value).await?;
        path.leaf()?;
        if unique.insert(path.clone()) {
            result.push((location, path));
        }
    }
    for mut path in unique.iter().cloned() {
        while let Ok((parent, _)) = path.leaf() {
            if unique.contains(&parent) {
                return Err(AppError::invalid(
                    "A folder and its contents cannot both be selected",
                ));
            }
            path = parent;
        }
    }
    Ok(result)
}

async fn transfer(state: AppState, data: Transfer, move_source: bool) -> Result<StatusCode> {
    let _guard = state.0.file_changes.lock().await;
    let (dest_loc, dest_path) = locate(&state, &data.destination).await?;
    let sources = resolve_sources(&state, data.paths).await?;
    blocking(move || {
        let dest = dest_loc.open()?.resolve(&dest_path)?;
        dest.dir()?;
        let mut prepared = Vec::new();
        let mut names = HashSet::new();
        for (location, path) in sources {
            let root = location.open()?;
            let node = root.resolve(&path)?;
            let (parent, name) = root.parent(&path)?;
            if move_source && parent.real_path()? == dest.real_path()? {
                continue;
            }
            paths::ensure_not_inside(&node, &dest)?;
            if move_source {
                no_mounts(&node)?;
            }
            match dest.child(OsStr::new(&name)) {
                Err(error) if error.status == StatusCode::NOT_FOUND => {}
                Err(error) => return Err(error),
                Ok(_) => {
                    return Err(AppError::conflict(
                        "Destination already contains that filename",
                    ));
                }
            }
            if !names.insert(name.clone()) {
                return Err(AppError::conflict("Multiple sources use the same filename"));
            }
            prepared.push((node, parent, name));
        }
        for (node, parent, name) in prepared {
            let name = OsStr::new(&name);
            if move_source {
                paths::move_item(&parent, name, &dest, name)?;
            } else {
                paths::copy_item(&node, &dest, name)?;
            }
        }
        Ok(StatusCode::NO_CONTENT)
    })
    .await
}

async fn copy_paths(
    State(state): State<AppState>,
    ApiJson(data): ApiJson<Transfer>,
) -> Result<StatusCode> {
    transfer(state, data, false).await
}

async fn move_paths(
    State(state): State<AppState>,
    ApiJson(data): ApiJson<Transfer>,
) -> Result<StatusCode> {
    transfer(state, data, true).await
}

fn trash_dir(state: &AppState) -> PathBuf {
    state.0.config.data_dir.join("trash")
}

fn open_trash(path: &FsPath) -> Result<Node> {
    Root::open(path)?.resolve(&VirtualPath::parse("/trash")?)
}

async fn trash(State(state): State<AppState>, ApiJson(data): ApiJson<Paths>) -> Result<StatusCode> {
    let _guard = state.0.file_changes.lock().await;
    let sources = resolve_sources(&state, data.paths).await?;
    let trash_path = trash_dir(&state);
    let (dir, sources) = blocking(move || {
        let mut prepared = Vec::new();
        for (location, path) in sources {
            let root = location.open()?;
            let node = root.resolve(&path)?;
            no_mounts(&node)?;
            let (parent, name) = root.parent(&path)?;
            let item = TrashItem {
                id: Uuid::new_v4().to_string(),
                name,
                original_path: path.to_string(),
                kind: if node.metadata.is_dir() {
                    "dir".into()
                } else {
                    "file".into()
                },
                size: if node.metadata.is_dir() {
                    0
                } else {
                    node.metadata.len() as i64
                },
                deleted_at: now(),
            };
            prepared.push((parent, item));
        }
        Ok((Arc::new(open_trash(&trash_path)?), prepared))
    })
    .await?;
    for (parent, item) in sources {
        sqlx::query("INSERT INTO trash (id, name, original_path, kind, size, deleted_at) VALUES (?, ?, ?, ?, ?, ?)")
            .bind(&item.id).bind(&item.name).bind(&item.original_path).bind(&item.kind)
            .bind(item.size).bind(item.deleted_at).execute(&state.0.db).await?;
        let id = item.id.clone();
        let dest = dir.clone();
        if let Err(error) = blocking(move || {
            paths::move_item(&parent, OsStr::new(&item.name), &dest, OsStr::new(&id))
        })
        .await
        {
            delete_metadata(&state, &item.id).await?;
            return Err(error);
        }
    }
    Ok(StatusCode::NO_CONTENT)
}

async fn delete_metadata(state: &AppState, id: &str) -> Result<()> {
    sqlx::query("DELETE FROM trash WHERE id = ?")
        .bind(id)
        .execute(&state.0.db)
        .await?;
    Ok(())
}

async fn stored_trash(state: &AppState) -> Result<Vec<TrashItem>> {
    Ok(sqlx::query_as("SELECT id, name, original_path, kind, size, deleted_at FROM trash ORDER BY deleted_at DESC, id")
        .fetch_all(&state.0.db).await?)
}

async fn list_trash(State(state): State<AppState>) -> Result<Json<Vec<TrashItem>>> {
    let items = stored_trash(&state).await?;
    let directory = trash_dir(&state);
    blocking(move || {
        let directory = open_trash(&directory)?;
        Ok(Json(
            items
                .into_iter()
                .filter(|item| directory.child(OsStr::new(&item.id)).is_ok())
                .collect(),
        ))
    })
    .await
}

async fn choose_trash(state: &AppState, ids: Option<Vec<String>>) -> Result<Vec<TrashItem>> {
    let items = stored_trash(state).await?;
    if let Some(ids) = ids {
        let ids: HashSet<_> = ids.into_iter().collect();
        let selected: Vec<_> = items
            .into_iter()
            .filter(|item| ids.contains(&item.id))
            .collect();
        if selected.len() != ids.len() {
            return Err(AppError::not_found("Trash item not found"));
        }
        Ok(selected)
    } else {
        Ok(items)
    }
}

async fn restore(State(state): State<AppState>, ApiJson(data): ApiJson<Ids>) -> Result<StatusCode> {
    let _guard = state.0.file_changes.lock().await;
    let items = choose_trash(&state, Some(data.ids)).await?;
    let dir = trash_dir(&state);
    let mut plans = Vec::new();
    for item in items {
        let (loc, path) = locate(&state, &item.original_path).await?;
        plans.push((loc, path, item));
    }
    let (dir, plans) = blocking(move || {
        let dir = Arc::new(open_trash(&dir)?);
        let plans = plans
            .into_iter()
            .map(|(loc, path, item)| {
                let (parent, leaf) = loc.open()?.parent(&path)?;
                dir.child(OsStr::new(&item.id))?;
                match parent.child(OsStr::new(&leaf)) {
                    Ok(_) => return Err(AppError::conflict("Original path is occupied")),
                    Err(error) if error.status == StatusCode::NOT_FOUND => {}
                    Err(error) => return Err(error),
                }
                Ok((parent, leaf, item.id))
            })
            .collect::<Result<Vec<_>>>()?;
        Ok((dir, plans))
    })
    .await?;
    for (parent, name, id) in plans {
        let from = dir.clone();
        let target = id.clone();
        blocking(move || paths::move_item(&from, OsStr::new(&target), &parent, OsStr::new(&name)))
            .await?;
        delete_metadata(&state, &id).await?;
    }
    Ok(StatusCode::NO_CONTENT)
}

async fn delete_trash(
    State(state): State<AppState>,
    request: axum::extract::Request,
) -> Result<StatusCode> {
    let bytes = axum::body::to_bytes(request.into_body(), 6 * 1024 * 1024)
        .await
        .map_err(|_| media::too_large())?;
    let data: DeleteTrash = if bytes.is_empty() {
        DeleteTrash { ids: None }
    } else {
        serde_json::from_slice(&bytes).map_err(|error| AppError::invalid(error.to_string()))?
    };
    let _guard = state.0.file_changes.lock().await;
    let items = choose_trash(&state, data.ids).await?;
    let dir = trash_dir(&state);
    let dir = blocking(move || Ok(Arc::new(open_trash(&dir)?))).await?;
    for item in items {
        let dir = dir.clone();
        let id = item.id.clone();
        blocking(move || {
            let path = dir.path().join(&id);
            match fs::symlink_metadata(&path) {
                Ok(meta) if meta.is_dir() => fs::remove_dir_all(path)?,
                Ok(_) => fs::remove_file(path)?,
                Err(error) if error.kind() == io::ErrorKind::NotFound => {}
                Err(error) => return Err(error.into()),
            }
            Ok(())
        })
        .await?;
        delete_metadata(&state, &item.id).await?;
    }
    Ok(StatusCode::NO_CONTENT)
}

async fn search(
    State(state): State<AppState>,
    ApiQuery(query): ApiQuery<Search>,
) -> Result<Json<Vec<FileEntry>>> {
    let (loc, path) = locate(&state, query.path.as_deref().unwrap_or("/home")).await?;
    let limit = query.limit.unwrap_or(200);
    let video = state.0.ffmpeg.is_some();
    blocking(move || {
        let root = loc.open()?;
        root.resolve(&path)?.dir()?;
        let needle = query.q.to_lowercase();
        let mut entries = Vec::new();
        let mut pending = vec![path];
        let mut visited = HashSet::new();
        while let Some(path) = pending.pop() {
            if entries.len() == limit {
                break;
            }
            let Ok(directory) = root.resolve(&path) else {
                continue;
            };
            if !visited.insert((directory.metadata.dev(), directory.metadata.ino())) {
                continue;
            }
            let Ok(children) = directory.children() else {
                continue;
            };
            for child in children.flatten() {
                let Some(name) = visible_name(&child) else {
                    continue;
                };
                let path = path.join(&name);
                let Ok(node) = root.resolve(&path) else {
                    continue;
                };
                if name.to_lowercase().contains(&needle) {
                    entries.push(entry(&node, &path, video));
                    if entries.len() == limit {
                        break;
                    }
                }
                if node.metadata.is_dir() && child.file_type().is_ok_and(|kind| kind.is_dir()) {
                    pending.push(path);
                }
            }
        }
        Ok(Json(entries))
    })
    .await
}

async fn recents(State(state): State<AppState>) -> Result<Json<Vec<FileEntry>>> {
    let paths: Vec<String> =
        sqlx::query_scalar("SELECT path FROM recents ORDER BY accessed_at DESC, path LIMIT 50")
            .fetch_all(&state.0.db)
            .await?;
    let locations = if paths
        .iter()
        .any(|path| path.starts_with("/usb-") || path.starts_with("/net-"))
    {
        all_locations(&state).await?
    } else {
        configured(&state)
    };
    let video = state.0.ffmpeg.is_some();
    blocking(move || {
        let items = paths
            .into_iter()
            .filter_map(|value| {
                let path = VirtualPath::parse(&value).ok()?;
                let loc = locations.iter().find(|item| item.id == path.id)?;
                let node = loc.open().ok()?.resolve(&path).ok()?;
                Some(entry(&node, &path, video))
            })
            .collect();
        Ok(Json(items))
    })
    .await
}

async fn favorites(State(state): State<AppState>) -> Result<Json<Vec<String>>> {
    let values: Option<String> = sqlx::query_scalar("SELECT paths FROM favorites WHERE id = 1")
        .fetch_optional(&state.0.db)
        .await?;
    Ok(Json(values.map_or(Ok(Vec::new()), |value| {
        serde_json::from_str(&value)
    })?))
}

async fn set_favorites(
    State(state): State<AppState>,
    ApiJson(data): ApiJson<Paths>,
) -> Result<StatusCode> {
    let _guard = state.0.file_changes.lock().await;
    let Json(previous) = favorites(State(state.clone())).await?;
    let previous: HashSet<_> = previous.into_iter().collect();
    let mut unique = HashSet::new();
    let mut favorites = Vec::new();
    for value in data.paths {
        let path = VirtualPath::parse(&value)?;
        let normalized = path.to_string();
        if !unique.insert(normalized.clone()) {
            continue;
        }
        if !previous.contains(&normalized) {
            let location = location(&state, &path.id).await?;
            blocking(move || location.open()?.resolve(&path)?.dir()).await?;
        }
        favorites.push(normalized);
    }
    sqlx::query("INSERT INTO favorites (id, paths) VALUES (1, ?) ON CONFLICT(id) DO UPDATE SET paths = excluded.paths")
        .bind(serde_json::to_string(&favorites)?).execute(&state.0.db).await?;
    Ok(StatusCode::NO_CONTENT)
}

async fn content(
    State(state): State<AppState>,
    ApiJson(data): ApiJson<Content>,
) -> Result<Json<FileEntry>> {
    if data.content.len() > 5 * 1024 * 1024 {
        return Err(media::too_large());
    }
    let _guard = state.0.file_changes.lock().await;
    let (loc, path) = locate(&state, &data.path).await?;
    let video = state.0.ffmpeg.is_some();
    blocking(move || {
        let root = loc.open()?;
        let node = root.write_content(&path, &data.content)?;
        Ok(Json(entry(&node, &path, video)))
    })
    .await
}

async fn zip(State(state): State<AppState>, RawQuery(query): RawQuery) -> Result<Response> {
    let query = query.ok_or_else(|| AppError::invalid("Specify at least one path"))?;
    let fields: Vec<(String, String)> =
        serde_urlencoded::from_str(&query).map_err(|error| AppError::invalid(error.to_string()))?;
    let paths: Vec<_> = fields
        .into_iter()
        .filter_map(|(key, value)| (key == "paths").then_some(value))
        .collect();
    if paths.is_empty() {
        return Err(AppError::invalid("Specify at least one path"));
    }
    let mut sources = Vec::new();
    for value in paths {
        sources.push(locate(&state, &value).await?);
    }
    let nodes = blocking(move || {
        let mut names = HashSet::new();
        let mut nodes = Vec::new();
        for (loc, path) in sources {
            let node = loc.open()?.resolve(&path)?;
            let mut counter = 0;
            let name = loop {
                let name = paths::collision_name(path.name(), counter);
                if names.insert(name.clone()) {
                    break name;
                }
                counter += 1;
            };
            nodes.push((node, name));
        }
        Ok(nodes)
    })
    .await?;
    let (sender, receiver) = tokio::io::duplex(64 * 1024);
    let job = tokio::spawn(write_zip(sender, nodes));
    let stream = async_stream::try_stream! {
        let mut reader = ReaderStream::new(receiver);
        while let Some(chunk) = reader.next().await { yield chunk?; }
        job.await.map_err(io::Error::other)?.map_err(io::Error::other)?;
        Ok::<(), io::Error>(())?;
    };
    Ok((
        [
            (header::CONTENT_TYPE, "application/zip"),
            (
                header::CONTENT_DISPOSITION,
                "attachment; filename=\"hublo-files.zip\"",
            ),
        ],
        byte_stream(stream),
    )
        .into_response())
}

async fn write_zip(
    sender: tokio::io::DuplexStream,
    nodes: Vec<(Node, String)>,
) -> anyhow::Result<()> {
    let mut zip = ZipFileWriter::with_tokio(sender).force_zip64();
    enum ArchiveSource {
        Open(Node),
        Child(Arc<Node>, String),
    }
    let mut stack: Vec<_> = nodes
        .into_iter()
        .rev()
        .map(|(node, name)| (ArchiveSource::Open(node), name))
        .collect();
    let mut dirs = HashSet::new();
    while let Some((source, name)) = stack.pop() {
        let (node, children) = tokio::task::spawn_blocking(move || -> Result<_> {
            let node = match source {
                ArchiveSource::Open(node) => node,
                ArchiveSource::Child(parent, file) => parent.child(OsStr::new(&file))?,
            };
            let children = if node.metadata.is_dir() {
                node.children()?
                    .filter_map(|entry| entry.ok().as_ref().and_then(visible_name))
                    .collect::<Vec<_>>()
            } else {
                Vec::new()
            };
            Ok((node, children))
        })
        .await?
        .map_err(|error| anyhow::anyhow!("{error:?}"))?;
        if node.metadata.is_dir() {
            let builder = ZipEntryBuilder::new(format!("{name}/").into(), Compression::Stored);
            zip.write_entry_whole(builder, &[]).await?;
            if dirs.insert((node.metadata.dev(), node.metadata.ino())) {
                let node = Arc::new(node);
                for file in children.into_iter().rev() {
                    let child_name = format!("{name}/{file}");
                    stack.push((ArchiveSource::Child(node.clone(), file), child_name));
                }
            }
        } else if node.metadata.is_file() {
            let file = node.read().map_err(|error| anyhow::anyhow!("{error:?}"))?;
            let builder = ZipEntryBuilder::new(name.into(), Compression::Deflate);
            let mut entry = zip.write_entry_stream(builder).await?;
            let mut file = tokio::fs::File::from_std(file).compat();
            futures_util::io::copy(&mut file, &mut entry).await?;
            entry.close().await?;
        }
    }
    zip.close().await?;
    Ok(())
}
