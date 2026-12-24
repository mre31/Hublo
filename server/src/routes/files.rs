use std::{
    collections::HashSet,
    ffi::OsStr,
    fs,
    io::{self, BufReader, Read},
    os::unix::fs::MetadataExt,
    path::{Path as FsPath, PathBuf},
    sync::{
        Arc,
        atomic::{AtomicBool, Ordering},
    },
    time::Duration,
};

use async_zip::{Compression, ZipEntryBuilder, base::write::ZipFileWriter};
use axum::{
    Json, Router,
    body::{Body, BodyDataStream, Bytes},
    extract::{DefaultBodyLimit, FromRequest, Multipart, RawQuery, Request, State},
    http::{HeaderMap, HeaderValue, Method, StatusCode, header},
    response::{IntoResponse, Response},
    routing::{get, post, put},
};
use chrono::{SecondsFormat, Utc};
use futures_util::StreamExt;
use percent_encoding::{NON_ALPHANUMERIC, utf8_percent_encode};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use tokio::{
    io::{AsyncReadExt, AsyncSeekExt, AsyncWriteExt},
    sync::Mutex,
};
use tokio_util::{compat::TokioAsyncReadCompatExt, io::ReaderStream};
use uuid::Uuid;

use crate::{
    AppState,
    config::FilesConfig,
    error::{ApiJson, ApiQuery, AppError, Result, blocking},
    now,
    security::{MEDIA_CSP, PDF_CSP, RAW_CSP},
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
    version: String,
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
    /// Changes with the file, so a URL that carries it never needs revalidating.
    v: Option<String>,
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

const MAX_SEARCH_RESULTS: usize = 1000;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Search {
    q: String,
    path: Option<String>,
    limit: Option<usize>,
    #[serde(default)]
    show_hidden: bool,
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
        .filter(|format| THUMBNAIL_FORMATS.contains(format))
}

/// The decoders enabled for `image` in Cargo.toml. `ImageFormat::can_read` reports some formats
/// as readable even when their decoder is compiled out, which promised thumbnails that never came.
const THUMBNAIL_FORMATS: [image::ImageFormat; 7] = [
    image::ImageFormat::Jpeg,
    image::ImageFormat::Png,
    image::ImageFormat::WebP,
    image::ImageFormat::Gif,
    image::ImageFormat::Bmp,
    image::ImageFormat::Ico,
    image::ImageFormat::Tiff,
];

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

/// Names one version of a file. The inode tells an atomic replacement apart even when the new file
/// has the same size and time, which filesystems with coarse timestamps make possible.
fn file_version(meta: &fs::Metadata) -> String {
    format!(
        "{:x}-{:x}-{:x}-{:x}",
        meta.ino(),
        meta.len(),
        meta.mtime(),
        meta.mtime_nsec()
    )
}

/// `.ts` and `.mts` name both TypeScript sources and MPEG transport streams. Only a look at the
/// content tells them apart; a transport stream is full of bytes that are not UTF-8 text.
fn is_script(node: &Node, name: &str) -> bool {
    let ambiguous = FsPath::new(name)
        .extension()
        .is_some_and(|ext| ext.eq_ignore_ascii_case("ts") || ext.eq_ignore_ascii_case("mts"));
    if !ambiguous {
        return false;
    }
    let mut sample = Vec::new();
    let Ok(file) = node.read() else {
        return false;
    };
    if file.take(1024).read_to_end(&mut sample).is_err() || sample.contains(&0) {
        return false;
    }
    // The sample may end in the middle of a character; that is not an error.
    std::str::from_utf8(&sample).map_or_else(|error| error.error_len().is_none(), |_| true)
}

fn file_mime(node: &Node, name: &str) -> Option<mime_guess::Mime> {
    if is_script(node, name) {
        return Some(mime_guess::mime::TEXT_PLAIN);
    }
    mime_guess::from_path(name).first()
}

fn entry(node: &Node, path: &VirtualPath, video: bool) -> FileEntry {
    entry_with(node, path, video, true)
}

/// Listings skip `childCount`: counting means reading every subdirectory, which is
/// slow on large trees and network shares, and the list view does not show it.
fn listed_entry(node: &Node, path: &VirtualPath, video: bool) -> FileEntry {
    entry_with(node, path, video, false)
}

fn entry_with(node: &Node, path: &VirtualPath, video: bool, count_children: bool) -> FileEntry {
    let dir = node.metadata.is_dir();
    let name = path.name();
    let file = FsPath::new(name);
    let modified = node.metadata.modified().map_or_else(
        |_| crate::timestamp(0),
        |value| chrono::DateTime::<Utc>::from(value).to_rfc3339_opts(SecondsFormat::Nanos, true),
    );
    let mime = if dir { None } else { file_mime(node, name) };
    let has_thumbnail = !dir
        && (image_format(file).is_some()
            || (video
                && video_format(file).is_some()
                && mime.as_ref().is_none_or(|mime| mime.type_() != "text")));
    FileEntry {
        name: name.to_owned(),
        path: path.to_string(),
        kind: if dir { "dir" } else { "file" },
        size: if dir { 0 } else { node.metadata.len() },
        modified,
        version: file_version(&node.metadata),
        mime: mime.map(|mime| mime.to_string()),
        has_thumbnail,
        child_count: if dir && count_children {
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
                entries.push(listed_entry(&node, &child, video));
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

/// Large enough that the disk read, not the hop to the blocking pool for each chunk, sets the pace.
const STREAM_CHUNK: usize = 256 * 1024;

/// Whether `If-None-Match` shows that the client already holds this exact version.
fn not_modified(request: &HeaderMap, etag: &str) -> bool {
    request
        .get_all(header::IF_NONE_MATCH)
        .iter()
        .filter_map(|value| value.to_str().ok())
        .flat_map(|value| value.split(','))
        .map(str::trim)
        .any(|value| value == "*" || value.strip_prefix("W/").unwrap_or(value) == etag)
}

fn raw_headers(path: &VirtualPath, mime: Option<&mime_guess::Mime>, download: bool) -> HeaderMap {
    let mut headers = HeaderMap::new();
    let mime = mime.map_or("application/octet-stream", |mime| mime.essence_str());
    let pdf = mime == "application/pdf" && !download;
    let raster = matches!(
        mime,
        "image/png"
            | "image/jpeg"
            | "image/gif"
            | "image/webp"
            | "image/avif"
            | "image/bmp"
            | "image/tiff"
            | "image/x-icon"
            | "image/vnd.microsoft.icon"
    );
    let markup = matches!(
        mime,
        "text/html" | "text/xml" | "application/xml" | "message/rfc822"
    ) || mime.ends_with("+xml");
    let text = mime.starts_with("text/")
        || matches!(
            mime,
            "application/json" | "application/javascript" | "application/x-yaml"
        );
    let playable = !download && (mime.starts_with("video/") || mime.starts_with("audio/"));
    let inline = !download && (raster || pdf || playable || (text && !markup));
    let content_type = if text || markup {
        "text/plain; charset=utf-8"
    } else {
        mime
    };
    headers.insert(
        header::CONTENT_TYPE,
        HeaderValue::from_str(content_type).expect("valid MIME"),
    );
    headers.insert(header::ACCEPT_RANGES, HeaderValue::from_static("bytes"));
    headers.insert(
        header::CACHE_CONTROL,
        HeaderValue::from_static("private, no-cache"),
    );
    if !inline {
        headers.insert(
            header::CONTENT_DISPOSITION,
            HeaderValue::from_str(&disposition(path.name())).expect("valid filename header"),
        );
    }
    let csp = if pdf {
        PDF_CSP
    } else if playable {
        MEDIA_CSP
    } else {
        RAW_CSP
    };
    headers.insert(
        header::CONTENT_SECURITY_POLICY,
        HeaderValue::from_static(csp),
    );
    if pdf {
        headers.insert(
            header::X_FRAME_OPTIONS,
            HeaderValue::from_static("SAMEORIGIN"),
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
    let (file, mime, size, etag, modified) = blocking(move || {
        let node = location.open()?.resolve(&file_path)?;
        let meta = &node.metadata;
        let etag = format!("\"{}\"", file_version(meta));
        let modified = chrono::DateTime::from_timestamp(meta.mtime(), 0)
            .map(|time| time.format("%a, %d %b %Y %H:%M:%S GMT").to_string());
        let mime = file_mime(&node, file_path.name());
        Ok((node.read()?, mime, meta.len(), etag, modified))
    })
    .await?;
    let mut file = tokio::fs::File::from_std(file);
    let mut headers = raw_headers(&path, mime.as_ref(), query.download == Some(1));
    headers.insert(
        header::ETAG,
        HeaderValue::from_str(&etag).expect("valid etag"),
    );
    if let Some(value) = modified
        .as_deref()
        .and_then(|value| HeaderValue::from_str(value).ok())
    {
        headers.insert(header::LAST_MODIFIED, value);
    }
    // If-Range: honour Range only while the validator still matches.
    let range_valid = request.get(header::IF_RANGE).is_none_or(|value| {
        value.to_str().is_ok_and(|value| {
            let value = value.trim();
            value == etag || modified.as_deref() == Some(value)
        })
    });
    let requested = request.get(header::RANGE).filter(|_| range_valid);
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
    // Only the start of a playback counts as "recent"; seeks and chunk requests don't.
    let starts_at_zero = partial
        .as_ref()
        .is_none_or(|ranges| ranges.first().is_some_and(|range| range.start == 0));
    if method == Method::GET && starts_at_zero {
        record_recent(&state, &path.to_string()).await?;
    }
    if not_modified(&request, &etag) {
        headers.remove(header::CONTENT_TYPE);
        return Ok((StatusCode::NOT_MODIFIED, headers).into_response());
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
                    let mut reader = ReaderStream::with_capacity((&mut file).take(range.len()), STREAM_CHUNK);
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
            Body::from_stream(ReaderStream::with_capacity(
                file.take(range.len()),
                STREAM_CHUNK,
            ))
        }
        None => {
            headers.insert(header::CONTENT_LENGTH, HeaderValue::from(size));
            Body::from_stream(ReaderStream::with_capacity(file, STREAM_CHUNK))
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
    request: HeaderMap,
) -> Result<Response> {
    let (location, path) = locate(&state, &query.path).await?;
    let size = query.size.unwrap_or(256);
    if !(1..=1024).contains(&size) {
        return Err(AppError::invalid(
            "Thumbnail size must be between 1 and 1024",
        ));
    }
    let data = state.0.config.data_dir.clone();
    let (node, etag, cached, format, video) = blocking(move || {
        let node = location.open()?.resolve(&path)?;
        node.regular()?;
        let file = FsPath::new(path.name());
        let format = image_format(file);
        let video = video_format(file).filter(|_| !is_script(&node, path.name()));
        if format.is_none() && video.is_none() {
            return Err(AppError::not_found("Thumbnail unavailable"));
        }
        let mut hash = Sha256::new();
        // Bump when rendering changes so that stale cached thumbnails are not served.
        hash.update(b"v2");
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
        let hash = hex::encode(hash.finalize());
        let cached = data.join("thumbs").join(format!("{hash}.webp"));
        Ok((node, format!("\"{hash}\""), cached, format, video))
    })
    .await?;
    let caching = [
        (
            header::CACHE_CONTROL,
            if query.v.is_some() {
                "private, max-age=604800"
            } else {
                "private, no-cache"
            }
            .to_owned(),
        ),
        (header::ETAG, etag),
    ];
    if not_modified(&request, &caching[1].1) {
        return Ok((StatusCode::NOT_MODIFIED, caching).into_response());
    }
    if let Ok(bytes) = tokio::fs::read(&cached).await {
        return Ok((caching, [(header::CONTENT_TYPE, "image/webp")], bytes).into_response());
    }
    // A video that failed to render once is remembered so ffmpeg is not rerun on every request.
    let failed = cached.with_extension("fail");
    if video.is_some() && tokio::fs::try_exists(&failed).await.unwrap_or(false) {
        return Err(AppError::not_found("Thumbnail unavailable"));
    }
    let bytes = if let Some(format) = format {
        blocking(move || {
            let mut reader = image::ImageReader::with_format(BufReader::new(node.read()?), format);
            media::limits(&mut reader);
            let image = media::oriented(reader)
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
            _ => {
                let _ = tokio::fs::write(&failed, b"").await;
                return Err(AppError::not_found("Thumbnail unavailable"));
            }
        }
    } else {
        return Err(AppError::not_found("Thumbnail unavailable"));
    };
    // The cache is an optimisation: a failed write must not fail the request.
    let bytes = blocking(move || {
        if let Err(error) = media::atomic_write(&cached, &bytes) {
            tracing::warn!("thumbnail cache write failed: {error:?}");
        }
        Ok(bytes)
    })
    .await?;
    Ok((caching, [(header::CONTENT_TYPE, "image/webp")], bytes).into_response())
}

const UPLOAD_IDLE: Duration = Duration::from_secs(30);
const MAX_UPLOAD_FILES: usize = 256;

struct StagedUpload {
    file: tempfile::NamedTempFile,
    dir: Node,
    path: VirtualPath,
    name: String,
}

fn upload_limit() -> AppError {
    AppError::new(
        StatusCode::PAYLOAD_TOO_LARGE,
        "upload_limit",
        "Upload exceeds the total request size limit",
    )
}

struct UploadStream {
    body: futures_util::stream::Fuse<BodyDataStream>,
    limit: u64,
    read: u64,
    failure: Option<AppError>,
}

impl UploadStream {
    async fn next(&mut self) -> Result<Option<Bytes>> {
        let chunk = tokio::time::timeout(UPLOAD_IDLE, self.body.next())
            .await
            .map_err(|_| {
                AppError::new(
                    StatusCode::REQUEST_TIMEOUT,
                    "upload_timeout",
                    "Upload stalled for 30 seconds",
                )
            })?
            .transpose()
            .map_err(|_| AppError::invalid("Could not read upload body"))?;
        if let Some(data) = &chunk {
            self.read = self.read.saturating_add(data.len() as u64);
            if self.read > self.limit {
                return Err(upload_limit());
            }
        }
        Ok(chunk)
    }
}

async fn upload(
    State(state): State<AppState>,
    ApiQuery(query): ApiQuery<At>,
    request: Request,
) -> Result<Json<Vec<FileEntry>>> {
    let limit = state.0.config.files.max_upload_bytes;
    if request
        .headers()
        .get(header::CONTENT_LENGTH)
        .and_then(|value| value.to_str().ok())
        .and_then(|value| value.parse::<u64>().ok())
        .is_some_and(|length| length > limit)
    {
        return Err(upload_limit());
    }
    let (location, target) = locate(&state, &query.path).await?;
    let root = blocking(move || Ok(Arc::new(location.open()?))).await?;
    let base = target.clone();
    let root_ref = root.clone();
    blocking(move || root_ref.resolve(&base)?.dir()).await?;

    let (parts, body) = request.into_parts();
    let body = Arc::new(Mutex::new(UploadStream {
        body: body.into_data_stream().fuse(),
        limit,
        read: 0,
        failure: None,
    }));
    let source = body.clone();
    let multipart_body = byte_stream(async_stream::try_stream! {
        loop {
            let chunk = {
                let mut source = source.lock().await;
                match source.next().await {
                    Ok(chunk) => Ok(chunk),
                    Err(error) => {
                        source.failure = Some(error);
                        Err(io::Error::other("Upload body rejected"))
                    }
                }
            };
            let Some(chunk) = chunk? else { break };
            yield chunk;
        }
    });
    let mut multipart = Multipart::from_request(Request::from_parts(parts, multipart_body), &state)
        .await
        .map_err(|error| AppError::invalid(error.body_text()))?;
    let multipart_error = |error| async {
        body.lock()
            .await
            .failure
            .take()
            .unwrap_or_else(|| media::multipart_error(error))
    };

    let mut staged = Vec::new();
    loop {
        let mut field = match multipart.next_field().await {
            Ok(Some(field)) => field,
            Ok(None) => break,
            Err(error) => return Err(multipart_error(error).await),
        };
        if field.name() != Some("file") {
            continue;
        }
        if staged.len() == MAX_UPLOAD_FILES {
            return Err(AppError::new(
                StatusCode::PAYLOAD_TOO_LARGE,
                "upload_limit",
                format!("Upload exceeds the limit of {MAX_UPLOAD_FILES} files"),
            ));
        }
        let filename = field
            .file_name()
            .ok_or_else(|| AppError::invalid("Upload part is missing its filename"))?
            .to_owned();
        let root_ref = root.clone();
        let base = target.clone();
        let upload = blocking(move || {
            let parts = paths::upload_parts(&filename)?;
            let (name, subdirs) = parts.split_last().expect("validated upload name");
            let (path, dir) = root_ref.make_dirs(&base, subdirs)?;
            let file = paths::upload_file(&dir)?;
            Ok(StagedUpload {
                file,
                dir,
                path,
                name: (*name).to_owned(),
            })
        })
        .await?;
        let mut file = tokio::fs::File::from_std(upload.file.reopen()?);
        loop {
            match field.chunk().await {
                Ok(Some(chunk)) => file.write_all(&chunk).await?,
                Ok(None) => break,
                Err(error) => return Err(multipart_error(error).await),
            }
        }
        file.flush().await?;
        staged.push(upload);
    }
    drop(multipart);
    // The parser stops at the closing boundary. Count any remaining bytes before publishing.
    let mut body = body.lock().await;
    while body.next().await?.is_some() {}
    drop(body);
    if staged.is_empty() {
        return Err(AppError::invalid("Missing multipart file field"));
    }

    let guard = state.0.file_changes.clone().lock_owned().await;
    let video = state.0.ffmpeg.is_some();
    let uploaded = blocking(move || {
        let _guard = guard;
        for upload in &staged {
            let current = root.resolve(&upload.path)?;
            if current.metadata.dev() != upload.dir.metadata.dev()
                || current.metadata.ino() != upload.dir.metadata.ino()
            {
                return Err(AppError::conflict(
                    "Upload destination changed during transfer",
                ));
            }
        }
        // All files are published or none: remove the earlier ones if a later one fails.
        let mut published = Vec::new();
        let mut entries = Vec::new();
        for StagedUpload {
            file,
            dir,
            path,
            name,
        } in staged
        {
            let result = paths::publish_upload(file, &dir, &name).and_then(|name| {
                let node = dir.child(OsStr::new(&name))?;
                let item = entry(&node, &path.join(&name), video);
                Ok((name, item))
            });
            match result {
                Ok((name, item)) => {
                    entries.push(item);
                    published.push((dir, name));
                }
                Err(error) => {
                    for (dir, name) in published.into_iter().rev() {
                        paths::remove_item(&dir, OsStr::new(&name));
                    }
                    return Err(error);
                }
            }
        }
        Ok(entries)
    })
    .await?;
    for result in &uploaded {
        record_recent(&state, &result.path).await?;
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
    let old_path = path.to_string();
    let video = state.0.ffmpeg.is_some();
    let renamed = blocking(move || {
        let root = loc.open()?;
        let node = root.resolve(&path)?;
        let (parent_path, leaf) = path.leaf()?;
        let parent = root.resolve(&parent_path)?;
        if leaf == data.new_name {
            return Ok(entry(&node, &path, video));
        }
        no_mounts(&node)?;
        paths::rename(
            &parent,
            OsStr::new(leaf),
            &parent,
            OsStr::new(&data.new_name),
        )?;
        // A link can change meaning after relocation. Use the previously validated metadata.
        Ok(entry(&node, &parent_path.join(&data.new_name), video))
    })
    .await?;
    if renamed.kind == "dir" && renamed.path != old_path {
        // The filesystem rename already succeeded; don't tell the client to retry it.
        if let Err(error) = rename_favorites(&state, &old_path, &renamed.path).await {
            tracing::warn!("failed to update favorites after rename: {error:?}");
        }
    }
    Ok(Json(renamed))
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
    let (dest_loc, dest_path) = locate(&state, &data.destination).await?;
    let sources = resolve_sources(&state, data.paths).await?;
    // Copying is slow and invisible until published, so it runs before the global lock is taken.
    // Moves are renames and are prepared under the lock like every other mutation.
    let lock = state.0.file_changes.clone();
    blocking(move || {
        let dest_root = dest_loc.open()?;
        let dest = dest_root.resolve(&dest_path)?;
        dest.dir()?;
        let mut guard = move_source.then(|| lock.blocking_lock());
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
            let staged = if move_source {
                None
            } else {
                Some(paths::stage_copy(&node, &dest)?)
            };
            prepared.push((parent, name, staged));
        }
        if guard.is_none() {
            guard = Some(lock.blocking_lock());
            // The destination may have been renamed or trashed while the copy was staged.
            let current = dest_root.resolve(&dest_path)?;
            if current.metadata.dev() != dest.metadata.dev()
                || current.metadata.ino() != dest.metadata.ino()
            {
                return Err(AppError::conflict(
                    "Copy destination changed during transfer",
                ));
            }
        }
        let _guard = guard;
        // Either every item lands or none does: undo what was already published on failure.
        let mut done: Vec<(&Node, &String)> = Vec::new();
        for (parent, name, staged) in &prepared {
            let os = OsStr::new(name);
            let result = match staged {
                Some(staged) => paths::publish_copy(staged, &dest, os),
                None => paths::move_item(parent, os, &dest, os),
            };
            if let Err(error) = result {
                for (parent, name) in done.into_iter().rev() {
                    let os = OsStr::new(name);
                    if move_source {
                        let _ = paths::move_item(&dest, os, parent, os);
                    } else {
                        paths::remove_item(&dest, os);
                    }
                }
                return Err(error);
            }
            done.push((parent, name));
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

/// Reserved by `TEMP_PREFIX`, so it never appears in listings, searches, ZIPs or copies.
const LOCATION_TRASH: &str = ".hublo-trash";

fn location_trash(root: &Node) -> Result<Node> {
    let dir = root.child(OsStr::new(LOCATION_TRASH))?;
    dir.dir()?;
    Ok(dir)
}

/// Pick a trash directory which needs no copy. Items on other filesystems stay on their own drive.
fn trash_for(location: &Location, parent: &Node, central: &Arc<Node>) -> Arc<Node> {
    if parent.metadata.dev() == central.metadata.dev() {
        return central.clone();
    }
    let local = || -> Result<Node> {
        let root = location.open()?.resolve(&VirtualPath::parse("/root")?)?;
        match paths::mkdir(&root, LOCATION_TRASH) {
            Err(error) if error.status != StatusCode::CONFLICT => return Err(error),
            _ => {}
        }
        let dir = location_trash(&root)?;
        if dir.metadata.dev() != parent.metadata.dev() {
            return Err(AppError::conflict("Trash is on another filesystem"));
        }
        Ok(dir)
    };
    // A read-only location root still allows trashing, by copying to the central trash.
    local().map_or_else(|_| central.clone(), Arc::new)
}

struct Trashed {
    dir: Arc<Node>,
    /// The location holding the item, or `None` for the central trash.
    location: Option<String>,
    item: TrashItem,
}

/// Find items by their unique ID. A USB drive can come back under another location ID.
/// Items on a drive which is not connected are left out.
async fn locate_trash(state: &AppState, items: Vec<TrashItem>) -> Result<Vec<Trashed>> {
    if items.is_empty() {
        return Ok(Vec::new());
    }
    let locations = all_locations(state).await?;
    let central = trash_dir(state);
    blocking(move || {
        let central = Arc::new(open_trash(&central)?);
        let locals: Vec<_> = locations
            .iter()
            .filter_map(|location| {
                let root = location
                    .open()
                    .ok()?
                    .resolve(&VirtualPath::parse("/root").ok()?)
                    .ok()?;
                Some((location.id.clone(), Arc::new(location_trash(&root).ok()?)))
            })
            .collect();
        Ok(items
            .into_iter()
            .filter_map(|item| {
                let name = OsStr::new(&item.id);
                let (location, dir) = if central.child(name).is_ok() {
                    (None, central.clone())
                } else {
                    let (id, dir) = locals.iter().find(|(_, dir)| dir.child(name).is_ok())?;
                    (Some(id.clone()), dir.clone())
                };
                Some(Trashed {
                    dir,
                    location,
                    item,
                })
            })
            .collect())
    })
    .await
}

async fn trash(State(state): State<AppState>, ApiJson(data): ApiJson<Paths>) -> Result<StatusCode> {
    let _guard = state.0.file_changes.lock().await;
    let sources = resolve_sources(&state, data.paths).await?;
    let trash_path = trash_dir(&state);
    let sources = blocking(move || {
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
            prepared.push((location, parent, item));
        }
        let central = Arc::new(open_trash(&trash_path)?);
        Ok(prepared
            .into_iter()
            .map(|(location, parent, item)| {
                let dest = trash_for(&location, &parent, &central);
                (parent, dest, item)
            })
            .collect::<Vec<_>>())
    })
    .await?;
    // Trashing several items is all-or-nothing: on failure, put back what was already moved.
    let mut done: Vec<(Arc<Node>, Arc<Node>, TrashItem)> = Vec::new();
    for (parent, dest, item) in sources {
        let parent = Arc::new(parent);
        let outcome = async {
            sqlx::query("INSERT INTO trash (id, name, original_path, kind, size, deleted_at) VALUES (?, ?, ?, ?, ?, ?)")
                .bind(&item.id).bind(&item.name).bind(&item.original_path).bind(&item.kind)
                .bind(item.size).bind(&item.deleted_at).execute(&state.0.db).await?;
            let (source, target, name, id) =
                (parent.clone(), dest.clone(), item.name.clone(), item.id.clone());
            let moved = blocking(move || {
                paths::move_item(&source, OsStr::new(&name), &target, OsStr::new(&id))
            })
            .await;
            if moved.is_err() {
                delete_metadata(&state, &item.id).await?;
            }
            moved
        }
        .await;
        if let Err(error) = outcome {
            for (parent, dest, item) in done.into_iter().rev() {
                let id = item.id.clone();
                let name = item.name.clone();
                let back = blocking(move || {
                    paths::move_item(&dest, OsStr::new(&id), &parent, OsStr::new(&name))
                })
                .await;
                if back.is_ok() {
                    let _ = delete_metadata(&state, &item.id).await;
                }
            }
            return Err(error);
        }
        done.push((parent, dest, item));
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
    Ok(Json(
        locate_trash(&state, items)
            .await?
            .into_iter()
            .map(|trashed| trashed.item)
            .collect(),
    ))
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
    let wanted = items.len();
    let found = locate_trash(&state, items).await?;
    if found.len() != wanted {
        return Err(AppError::not_found("Trash item not found"));
    }
    let mut plans = Vec::new();
    for trashed in found {
        let mut path = VirtualPath::parse(&trashed.item.original_path)?;
        if let Some(id) = &trashed.location {
            path.id.clone_from(id);
        }
        let location = location(&state, &path.id).await?;
        plans.push((location, path, trashed));
    }
    let plans = blocking(move || {
        plans
            .into_iter()
            .map(|(loc, path, trashed)| {
                let root = loc.open()?;
                // The original parent folder may have been deleted since; recreate it.
                let (parent_path, _) = path.leaf()?;
                if !parent_path.parts.is_empty() {
                    let base = VirtualPath {
                        id: path.id.clone(),
                        parts: Vec::new(),
                    };
                    let names: Vec<&str> = parent_path.parts.iter().map(String::as_str).collect();
                    root.make_dirs(&base, &names)?;
                }
                let (parent, leaf) = root.parent(&path)?;
                match parent.child(OsStr::new(&leaf)) {
                    Ok(_) => return Err(AppError::conflict("Original path is occupied")),
                    Err(error) if error.status == StatusCode::NOT_FOUND => {}
                    Err(error) => return Err(error),
                }
                Ok((trashed.dir, parent, leaf, trashed.item.id))
            })
            .collect::<Result<Vec<_>>>()
    })
    .await?;
    for (dir, parent, name, id) in plans {
        let target = id.clone();
        blocking(move || paths::move_item(&dir, OsStr::new(&target), &parent, OsStr::new(&name)))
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
    // Items on disconnected drives keep their metadata until the drive returns.
    for Trashed { dir, item, .. } in locate_trash(&state, items).await? {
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

struct CancelOnDrop(Arc<AtomicBool>);

impl Drop for CancelOnDrop {
    fn drop(&mut self) {
        self.0.store(true, Ordering::Relaxed);
    }
}

async fn search(
    State(state): State<AppState>,
    ApiQuery(query): ApiQuery<Search>,
) -> Result<Json<Vec<FileEntry>>> {
    let (loc, path) = locate(&state, query.path.as_deref().unwrap_or("/home")).await?;
    let limit = query.limit.unwrap_or(200).clamp(1, MAX_SEARCH_RESULTS);
    let video = state.0.ffmpeg.is_some();
    // The walk runs on a blocking thread, which outlives this future. When the client goes away
    // axum drops the future, and the guard with it, so the walk can stop too.
    let cancelled = Arc::new(AtomicBool::new(false));
    let _guard = CancelOnDrop(cancelled.clone());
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
                if cancelled.load(Ordering::Relaxed) {
                    return Ok(Json(entries));
                }
                let Some(name) = visible_name(&child) else {
                    continue;
                };
                if !query.show_hidden && name.starts_with('.') {
                    continue;
                }
                let path = path.join(&name);
                let Ok(node) = root.resolve(&path) else {
                    continue;
                };
                if name.to_lowercase().contains(&needle) {
                    entries.push(listed_entry(&node, &path, video));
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
                Some(listed_entry(&node, &path, video))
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

async fn rename_favorites(state: &AppState, old: &str, new: &str) -> Result<()> {
    let Json(mut paths) = favorites(State(state.clone())).await?;
    let mut changed = false;
    for path in &mut paths {
        if let Some(suffix) = path.strip_prefix(old)
            && (suffix.is_empty() || suffix.starts_with('/'))
        {
            path.replace_range(..old.len(), new);
            changed = true;
        }
    }
    if changed {
        // A stale favorite may already point at the destination.
        let mut seen = HashSet::new();
        paths.retain(|path| seen.insert(path.clone()));
        save_favorites(state, &paths).await?;
    }
    Ok(())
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
    save_favorites(&state, &favorites).await?;
    Ok(StatusCode::NO_CONTENT)
}

async fn save_favorites(state: &AppState, favorites: &[String]) -> Result<()> {
    sqlx::query("INSERT INTO favorites (id, paths) VALUES (1, ?) ON CONFLICT(id) DO UPDATE SET paths = excluded.paths")
        .bind(serde_json::to_string(favorites)?).execute(&state.0.db).await?;
    Ok(())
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

const MAX_ZIP_PATHS: usize = 256;

async fn zip(State(state): State<AppState>, RawQuery(query): RawQuery) -> Result<Response> {
    let query = query.ok_or_else(|| AppError::invalid("Specify at least one path"))?;
    let fields: Vec<(String, String)> =
        serde_urlencoded::from_str(&query).map_err(|error| AppError::invalid(error.to_string()))?;
    // Lets the browser learn about a limit before it starts a download it cannot inspect.
    let check = fields
        .iter()
        .any(|(key, value)| key == "check" && value == "1");
    let paths: Vec<_> = fields
        .into_iter()
        .filter_map(|(key, value)| (key == "paths").then_some(value))
        .collect();
    if paths.is_empty() {
        return Err(AppError::invalid("Specify at least one path"));
    }
    let limits = state.0.config.files.clone();
    if paths.len() > MAX_ZIP_PATHS {
        return Err(AppError::new(
            StatusCode::PAYLOAD_TOO_LARGE,
            "zip_limit",
            format!("Select at most {MAX_ZIP_PATHS} top-level paths per ZIP download"),
        ));
    }
    if paths.len() > limits.max_zip_entries {
        return Err(zip_entry_limit(&limits));
    }
    let slot = Arc::new(state.0.zip_slots.clone().try_acquire_owned().map_err(|_| {
        AppError::new(
            StatusCode::SERVICE_UNAVAILABLE,
            "zip_busy",
            "All ZIP download slots are in use. Try again shortly.",
        )
    })?);
    let mut sources = Vec::new();
    for value in paths {
        sources.push(locate(&state, &value).await?);
    }
    let worker_slot = slot.clone();
    let plan = blocking(move || {
        let _slot = worker_slot;
        plan_zip(sources, &limits)
    })
    .await?;
    if check {
        return Ok(StatusCode::NO_CONTENT.into_response());
    }
    let (sender, receiver) = tokio::io::duplex(2 * STREAM_CHUNK);
    let worker_slot = slot.clone();
    let job = tokio::spawn(async move {
        let _slot = worker_slot;
        write_zip(sender, plan).await
    });
    let stream = async_stream::try_stream! {
        let _slot = slot;
        let mut reader = ReaderStream::with_capacity(receiver, STREAM_CHUNK);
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

fn zip_entry_limit(limits: &FilesConfig) -> AppError {
    AppError::new(
        StatusCode::PAYLOAD_TOO_LARGE,
        "zip_limit",
        format!(
            "ZIP selection exceeds the limit of {} entries",
            limits.max_zip_entries
        ),
    )
}

struct ZipEntry {
    source: usize,
    relative: Vec<String>,
    name: String,
    size: Option<u64>,
}

struct ZipPlan {
    roots: Vec<Node>,
    entries: Vec<ZipEntry>,
}

fn plan_zip(sources: Vec<(Location, VirtualPath)>, limits: &FilesConfig) -> Result<ZipPlan> {
    let mut names = HashSet::new();
    let mut roots = Vec::new();
    let mut entries = Vec::new();
    let mut dirs = HashSet::new();
    let mut total = 0u64;
    let mut remaining = limits.max_zip_entries;
    for (loc, path) in sources {
        let root = loc.open()?.resolve(&path)?;
        let mut counter = 0;
        let name = loop {
            let name = paths::collision_name(path.name(), counter);
            if names.insert(name.clone()) {
                break name;
            }
            counter += 1;
        };
        let mut pending = vec![(Vec::<String>::new(), name)];
        while let Some((relative, name)) = pending.pop() {
            remaining = remaining
                .checked_sub(1)
                .ok_or_else(|| zip_entry_limit(limits))?;
            let child = zip_node(&root, &relative)?;
            let node = child.as_ref().unwrap_or(&root);
            let size = if node.metadata.is_dir() {
                if dirs.insert((node.metadata.dev(), node.metadata.ino())) {
                    for child in node.children()? {
                        let child = child?;
                        if let Some(file) = visible_name(&child) {
                            if pending.len() == remaining {
                                return Err(zip_entry_limit(limits));
                            }
                            if name.len() + file.len() >= 4096 {
                                return Err(AppError::new(
                                    StatusCode::PAYLOAD_TOO_LARGE,
                                    "zip_limit",
                                    "A path in the ZIP selection exceeds 4096 bytes",
                                ));
                            }
                            let mut child_path = relative.clone();
                            child_path.push(file.clone());
                            pending.push((child_path, format!("{name}/{file}")));
                        }
                    }
                }
                None
            } else if node.metadata.is_file() {
                let size = node.metadata.len();
                total = total
                    .checked_add(size)
                    .filter(|&n| n <= limits.max_zip_bytes)
                    .ok_or_else(|| {
                        AppError::new(
                            StatusCode::PAYLOAD_TOO_LARGE,
                            "zip_limit",
                            format!(
                                "ZIP selection exceeds the limit of {} uncompressed bytes",
                                limits.max_zip_bytes
                            ),
                        )
                    })?;
                Some(size)
            } else {
                continue;
            };
            entries.push(ZipEntry {
                source: roots.len(),
                relative,
                name,
                size,
            });
        }
        roots.push(root);
    }
    Ok(ZipPlan { roots, entries })
}

fn zip_node(root: &Node, relative: &[String]) -> Result<Option<Node>> {
    let mut node = None;
    for component in relative {
        node = Some(node.as_ref().unwrap_or(root).child(OsStr::new(component))?);
    }
    Ok(node)
}

/// Formats that are compressed already: deflating them again costs a lot of CPU and saves nothing.
fn is_compressed(name: &str) -> bool {
    FsPath::new(name)
        .extension()
        .and_then(OsStr::to_str)
        .is_some_and(|ext| {
            matches!(
                ext.to_ascii_lowercase().as_str(),
                "jpg"
                    | "jpeg"
                    | "png"
                    | "gif"
                    | "webp"
                    | "avif"
                    | "heic"
                    | "heif"
                    | "jxl"
                    | "mp4"
                    | "m4v"
                    | "mov"
                    | "mkv"
                    | "webm"
                    | "avi"
                    | "mpg"
                    | "mpeg"
                    | "m2ts"
                    | "wmv"
                    | "flv"
                    | "3gp"
                    | "ogv"
                    | "mp3"
                    | "m4a"
                    | "aac"
                    | "ogg"
                    | "oga"
                    | "opus"
                    | "flac"
                    | "wma"
                    | "zip"
                    | "gz"
                    | "tgz"
                    | "bz2"
                    | "xz"
                    | "txz"
                    | "zst"
                    | "br"
                    | "lz4"
                    | "7z"
                    | "rar"
                    | "jar"
                    | "apk"
                    | "docx"
                    | "xlsx"
                    | "pptx"
                    | "odt"
                    | "ods"
                    | "odp"
                    | "epub"
                    | "woff"
                    | "woff2"
            )
        })
}

async fn write_zip(sender: tokio::io::DuplexStream, plan: ZipPlan) -> anyhow::Result<()> {
    let mut zip = ZipFileWriter::with_tokio(sender).force_zip64();
    let roots = Arc::new(plan.roots);
    for ZipEntry {
        source,
        relative,
        name,
        size,
    } in plan.entries
    {
        if let Some(size) = size {
            let roots = roots.clone();
            let file = blocking(move || {
                let root = &roots[source];
                let child = zip_node(root, &relative)?;
                child.as_ref().unwrap_or(root).read()
            })
            .await
            .map_err(|error| anyhow::anyhow!("{error:?}"))?;
            let builder = if is_compressed(&name) {
                ZipEntryBuilder::new(name.into(), Compression::Stored)
                    .compressed_size(size)
                    .uncompressed_size(size)
            } else {
                ZipEntryBuilder::new(name.into(), Compression::Deflate)
            };
            let mut entry = zip.write_entry_stream(builder).await?;
            let file = futures_util::io::BufReader::with_capacity(
                STREAM_CHUNK,
                tokio::fs::File::from_std(file).take(size).compat(),
            );
            let copied = futures_util::io::copy_buf(file, &mut entry).await?;
            anyhow::ensure!(copied == size, "ZIP input changed during download");
            entry.close().await?;
        } else {
            let builder = ZipEntryBuilder::new(format!("{name}/").into(), Compression::Stored);
            zip.write_entry_whole(builder, &[]).await?;
        }
    }
    zip.close().await?;
    Ok(())
}
