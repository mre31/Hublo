use std::{
    io::{Cursor, Write},
    path::Path,
};

use axum::{
    body::Body,
    extract::{FromRequest, Multipart, Request},
    http::{StatusCode, header},
    response::{IntoResponse, Response},
};
use image::{DynamicImage, ImageDecoder, ImageFormat, ImageReader};

use crate::error::{AppError, Result};

pub struct Upload(Multipart);

impl<S: Send + Sync> FromRequest<S> for Upload {
    type Rejection = AppError;

    async fn from_request(request: Request, state: &S) -> Result<Self> {
        Multipart::from_request(request, state)
            .await
            .map(Self)
            .map_err(|error| AppError::invalid(error.body_text()))
    }
}

pub fn multipart_error(error: axum::extract::multipart::MultipartError) -> AppError {
    AppError::new(error.status(), "invalid_input", error.body_text())
}

pub fn too_large() -> AppError {
    AppError::new(
        StatusCode::PAYLOAD_TOO_LARGE,
        "invalid_input",
        "File exceeds the upload limit",
    )
}

impl Upload {
    pub async fn read(mut self, limit: usize) -> Result<Vec<u8>> {
        while let Some(mut field) = self.0.next_field().await.map_err(multipart_error)? {
            if field.name() != Some("file") {
                continue;
            }
            let mut bytes = Vec::new();
            while let Some(chunk) = field.chunk().await.map_err(multipart_error)? {
                if bytes.len().saturating_add(chunk.len()) > limit {
                    return Err(too_large());
                }
                bytes.extend_from_slice(&chunk);
            }
            return Ok(bytes);
        }
        Err(AppError::invalid("Missing multipart file field"))
    }
}

pub fn decode(bytes: &[u8], format: Option<ImageFormat>) -> Result<DynamicImage> {
    let mut reader = match format {
        Some(format) => ImageReader::with_format(Cursor::new(bytes), format),
        None => ImageReader::new(Cursor::new(bytes)).with_guessed_format()?,
    };
    limits(&mut reader);
    oriented(reader).map_err(|_| AppError::invalid("Invalid or unsupported image"))
}

const MAX_DECODE_BYTES: u64 = 192 * 1024 * 1024;

/// Decodes and applies the EXIF orientation, which phone cameras use instead of rotating pixels.
pub fn oriented<R: std::io::BufRead + std::io::Seek>(
    reader: ImageReader<R>,
) -> image::ImageResult<DynamicImage> {
    let mut decoder = reader.into_decoder()?;
    if decoder.total_bytes() > MAX_DECODE_BYTES {
        return Err(image::ImageError::Limits(
            image::error::LimitError::from_kind(image::error::LimitErrorKind::InsufficientMemory),
        ));
    }
    let orientation = decoder
        .orientation()
        .unwrap_or(image::metadata::Orientation::NoTransforms);
    let mut image = DynamicImage::from_decoder(decoder)?;
    image.apply_orientation(orientation);
    Ok(image)
}

pub fn limits<R: std::io::BufRead + std::io::Seek>(reader: &mut ImageReader<R>) {
    let mut limits = image::Limits::default();
    limits.max_image_width = Some(16384);
    limits.max_image_height = Some(16384);
    limits.max_alloc = Some(MAX_DECODE_BYTES);
    reader.limits(limits);
}

pub fn webp(image: &DynamicImage) -> Result<Vec<u8>> {
    let mut cursor = Cursor::new(Vec::new());
    image
        .write_to(&mut cursor, ImageFormat::WebP)
        .map_err(AppError::internal)?;
    Ok(cursor.into_inner())
}

pub fn accent(image: &DynamicImage) -> String {
    let mut buckets = [(0u32, [0u32; 3]); 4096];
    for pixel in image.thumbnail(96, 96).to_rgba8().pixels() {
        let [r, g, b, a] = pixel.0;
        if a < 128 {
            continue;
        }
        let max = r.max(g).max(b);
        let min = r.min(g).min(b);
        if max < 32 || max - min < 22 {
            continue;
        }
        let index = usize::from(r / 16) * 256 + usize::from(g / 16) * 16 + usize::from(b / 16);
        let (count, sums) = &mut buckets[index];
        *count += 1;
        for (sum, value) in sums.iter_mut().zip([r, g, b]) {
            *sum += u32::from(value);
        }
    }
    let Some((count, sums)) = buckets
        .into_iter()
        .filter(|(count, _)| *count > 0)
        .max_by_key(|(count, sums)| {
            let max = sums.iter().max().copied().unwrap_or(0) / count;
            let min = sums.iter().min().copied().unwrap_or(0) / count;
            count * (max - min)
        })
    else {
        return "#6b7280".into();
    };
    let [r, g, b] = sums.map(|sum| sum / count);
    format!("#{r:02x}{g:02x}{b:02x}")
}

pub fn atomic_write(path: &Path, bytes: &[u8]) -> Result<()> {
    let directory = path
        .parent()
        .ok_or_else(|| AppError::invalid("Missing parent directory"))?;
    let mut temp = tempfile::NamedTempFile::new_in(directory)?;
    temp.write_all(bytes)?;
    temp.persist(path).map_err(|error| error.error)?;
    Ok(())
}

pub fn safe_file(file: &str) -> Result<()> {
    if file.is_empty()
        || file == "."
        || file == ".."
        || !file
            .bytes()
            .all(|ch| ch.is_ascii_alphanumeric() || b"-_.".contains(&ch))
    {
        return Err(AppError::not_found("Image not found"));
    }
    Ok(())
}

pub fn image_response(file: &str, bytes: Vec<u8>) -> Response {
    (
        [
            (
                header::CONTENT_TYPE,
                mime_guess::from_path(file)
                    .first_or_octet_stream()
                    .to_string(),
            ),
            (
                header::CONTENT_SECURITY_POLICY,
                "sandbox; default-src 'none'; style-src 'unsafe-inline'".to_string(),
            ),
            // Uploaded images get a fresh UUID name and built-ins change only with the
            // binary, so the browser need not ask again on every page load.
            (header::CACHE_CONTROL, "private, max-age=604800".to_string()),
        ],
        Body::from(bytes),
    )
        .into_response()
}

pub async fn serve(dir: &Path, file: &str) -> Result<Response> {
    safe_file(file)?;
    Ok(image_response(file, tokio::fs::read(dir.join(file)).await?))
}

#[cfg(test)]
mod tests {
    use super::*;
    use image::{ImageEncoder, RgbImage, codecs::jpeg::JpegEncoder};

    #[test]
    fn decoding_applies_the_camera_orientation() {
        // A little-endian TIFF header with one IFD entry: Orientation = 6 (rotate 90 degrees).
        let exif = [
            b'I', b'I', 42, 0, 8, 0, 0, 0, 1, 0, 0x12, 1, 3, 0, 1, 0, 0, 0, 6, 0, 0, 0, 0, 0, 0, 0,
        ];
        let mut bytes = Vec::new();
        let mut encoder = JpegEncoder::new(&mut bytes);
        encoder.set_exif_metadata(exif.to_vec()).unwrap();
        encoder
            .write_image(&RgbImage::new(4, 2), 4, 2, image::ExtendedColorType::Rgb8)
            .unwrap();
        let image = decode(&bytes, None).unwrap();
        assert_eq!((image.width(), image.height()), (2, 4));
    }
}
