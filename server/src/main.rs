use std::{
    net::SocketAddr,
    os::fd::{FromRawFd, OwnedFd},
};

use anyhow::{Context, ensure};
use futures_util::{FutureExt, future::try_join_all};
use hublo::{AppState, config::Config, router, tracing_setup};
use rustix::{
    io::{FdFlags, fcntl_setfd},
    net::{AddressFamily, SocketType, sockopt},
};
use tokio::net::TcpListener;

#[tokio::main]
async fn main() -> anyhow::Result<()> {
    let argument = std::env::args_os().nth(1);
    let argument = argument.as_deref().and_then(|argument| argument.to_str());
    if argument == Some("--version") {
        println!("hublo {}", env!("CARGO_PKG_VERSION"));
        return Ok(());
    }
    let config = Config::load()?;
    if argument == Some("--self-update") {
        return hublo::self_update(config.listen, &config.data_dir).await;
    }
    if argument == Some("--print-install-config") {
        config.validate_mdns_name()?;
        let data_dir = config
            .data_dir
            .to_str()
            .context("data_dir must be UTF-8 for the installer")?;
        ensure!(
            !data_dir.contains(['\r', '\n']),
            "data_dir contains a line break"
        );
        println!("{}\n{}\n{}", config.listen, config.mdns_name, data_dir);
        return Ok(());
    }
    let logs = tracing_setup(config.dev);
    let listeners = listeners(config.listen).await?;
    let state = AppState::new(config, logs).await?;
    state.start_background();
    let app = router(state);
    let shutdown = shutdown().shared();
    try_join_all(listeners.into_iter().map(|listener| {
        let app = app.clone();
        let shutdown = shutdown.clone();
        async move {
            tracing::info!(address = %listener.local_addr()?, "Hublo is listening");
            axum::serve(
                listener,
                app.into_make_service_with_connect_info::<SocketAddr>(),
            )
            .with_graceful_shutdown(shutdown)
            .await
        }
    }))
    .await?;
    Ok(())
}

async fn listeners(address: SocketAddr) -> anyhow::Result<Vec<TcpListener>> {
    let pid = std::env::var("LISTEN_PID")
        .ok()
        .and_then(|pid| pid.parse().ok());
    if pid != Some(std::process::id()) {
        return Ok(vec![TcpListener::bind(address).await?]);
    }
    let count: i32 = std::env::var("LISTEN_FDS")
        .context("Missing LISTEN_FDS")?
        .parse()?;
    ensure!((0..=16).contains(&count), "Invalid LISTEN_FDS count");
    if count == 0 {
        return Ok(vec![TcpListener::bind(address).await?]);
    }
    (3..3 + count)
        .map(|fd| {
            let target = std::fs::read_link(format!("/proc/self/fd/{fd}"))
                .with_context(|| format!("Read inherited descriptor {fd}"))?;
            ensure!(
                target
                    .as_os_str()
                    .as_encoded_bytes()
                    .starts_with(b"socket:["),
                "Inherited descriptor {fd} is not a socket"
            );
            // systemd passes owned descriptors beginning at 3. The procfs check above confirms the descriptor is open.
            let fd = unsafe { OwnedFd::from_raw_fd(fd) };
            fcntl_setfd(&fd, FdFlags::CLOEXEC)?;
            ensure!(
                matches!(
                    sockopt::socket_domain(&fd)?,
                    AddressFamily::INET | AddressFamily::INET6
                ) && sockopt::socket_type(&fd)? == SocketType::STREAM
                    && sockopt::socket_acceptconn(&fd)?,
                "Expected an inherited TCP listener"
            );
            let listener = std::net::TcpListener::from(fd);
            listener.set_nonblocking(true)?;
            Ok(TcpListener::from_std(listener)?)
        })
        .collect()
}

async fn shutdown() {
    let mut terminate = tokio::signal::unix::signal(tokio::signal::unix::SignalKind::terminate())
        .expect("install SIGTERM handler");
    tokio::select! {
        _ = tokio::signal::ctrl_c() => {}
        _ = terminate.recv() => {}
    }
}
