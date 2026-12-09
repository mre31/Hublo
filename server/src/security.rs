use std::net::{IpAddr, SocketAddr};

use axum::{
    extract::{ConnectInfo, Request, State},
    http::{HeaderMap, HeaderValue, header, uri::Authority},
    middleware::Next,
    response::{IntoResponse, Response},
};

use crate::{AppState, error::AppError};

const SPA_CSP: &str = "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob: https: http:; font-src 'self'; media-src 'self' blob:; frame-src 'self'; connect-src 'self'; object-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'";
pub const RAW_CSP: &str =
    "sandbox; default-src 'none'; style-src 'unsafe-inline'; img-src 'self'; media-src 'self'";
// Chromium's standalone media document reloads its source with crossorigin="anonymous".
pub const MEDIA_CSP: &str = "sandbox allow-same-origin; default-src 'none'; style-src 'unsafe-inline'; img-src 'self'; media-src 'self'; frame-ancestors 'none'";
pub const PDF_CSP: &str = "default-src 'none'; object-src 'self'; frame-ancestors 'self'";

fn host(headers: &HeaderMap) -> Option<Authority> {
    let mut values = headers.get_all(header::HOST).iter();
    let value = values.next()?.to_str().ok()?;
    if values.next().is_some() || value.contains('@') || value.contains('%') {
        return None;
    }
    let authority: Authority = value.parse().ok()?;
    if authority.as_str() != authority.host() && authority.port_u16().is_none() {
        return None;
    }
    Some(authority)
}

pub async fn guard(State(state): State<AppState>, request: Request, next: Next) -> Response {
    let allowed = host(request.headers()).is_some_and(|authority| {
        let host = authority.host();
        let name = host.strip_suffix('.').unwrap_or(host).to_ascii_lowercase();
        let ip = if let Some(literal) = host.strip_prefix('[').and_then(|s| s.strip_suffix(']')) {
            literal.parse::<std::net::Ipv6Addr>().is_ok()
        } else {
            host.parse::<std::net::Ipv4Addr>().is_ok()
        };
        ip || state.0.allowed_hosts.contains(&name)
    });
    if allowed {
        next.run(request).await
    } else {
        AppError::forbidden(
            "Host is not allowed. Use Hublo's local address or configure allowed_hosts.",
        )
        .into_response()
    }
}

pub async fn headers(State(state): State<AppState>, request: Request, next: Next) -> Response {
    let raw = request.uri().path() == "/api/files/raw";
    let https = secure(&state, peer(&request), request.headers());
    let mut response = next.run(request).await;
    let headers = response.headers_mut();
    if https {
        // Only a request that really arrived over HTTPS (via a trusted proxy) may say so.
        headers
            .entry(header::STRICT_TRANSPORT_SECURITY)
            .or_insert(HeaderValue::from_static("max-age=31536000"));
    }
    for (name, value) in [
        (
            header::CONTENT_SECURITY_POLICY,
            if raw { RAW_CSP } else { SPA_CSP },
        ),
        (header::X_FRAME_OPTIONS, "DENY"),
        (header::REFERRER_POLICY, "no-referrer"),
        (header::X_CONTENT_TYPE_OPTIONS, "nosniff"),
    ] {
        headers
            .entry(name)
            .or_insert(HeaderValue::from_static(value));
    }
    response
}

pub fn peer(request: &Request) -> Option<IpAddr> {
    request
        .extensions()
        .get::<ConnectInfo<SocketAddr>>()
        .map(|info| info.0.ip().to_canonical())
}

fn trusted_proxy(state: &AppState, peer: Option<IpAddr>) -> bool {
    peer.is_some_and(|ip| {
        state
            .0
            .config
            .trusted_proxies
            .iter()
            .any(|proxy| proxy.contains(ip))
    })
}

pub fn client_ip(state: &AppState, peer: Option<IpAddr>, headers: &HeaderMap) -> Option<IpAddr> {
    if trusted_proxy(state, peer) {
        for value in headers.get_all("x-forwarded-for").iter().rev() {
            let Ok(value) = value.to_str() else {
                return peer;
            };
            for item in value.rsplit(',') {
                let Ok(ip) = item.trim().parse::<IpAddr>() else {
                    return peer;
                };
                let ip = ip.to_canonical();
                if !trusted_proxy(state, Some(ip)) {
                    return Some(ip);
                }
            }
        }
    }
    peer
}

pub fn secure(state: &AppState, peer: Option<IpAddr>, headers: &HeaderMap) -> bool {
    trusted_proxy(state, peer)
        && headers
            .get("x-forwarded-proto")
            .is_some_and(|v| v == "https")
}

pub fn websocket_origin(request: &Request, secure: bool) -> bool {
    let (scheme, default) = if secure {
        ("https://", 443)
    } else {
        ("http://", 80)
    };
    let mut origins = request.headers().get_all(header::ORIGIN).iter();
    let Some(origin) = origins.next().and_then(|value| value.to_str().ok()) else {
        return false;
    };
    if origins.next().is_some() {
        return false;
    }
    let Some(authority) = origin.strip_prefix(scheme) else {
        return false;
    };
    let Ok(origin_authority) = authority.parse::<Authority>() else {
        return false;
    };
    if authority.contains(['@', '%'])
        || (origin_authority.as_str() != origin_authority.host()
            && origin_authority.port_u16().is_none())
    {
        return false;
    }
    let Some(host) = host(request.headers()) else {
        return false;
    };
    host.host().eq_ignore_ascii_case(origin_authority.host())
        && host.port_u16().unwrap_or(default) == origin_authority.port_u16().unwrap_or(default)
}
