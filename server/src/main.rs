use hublo::{AppState, config::Config, router, tracing_setup};

#[tokio::main]
async fn main() -> anyhow::Result<()> {
    let config = Config::load()?;
    let logs = tracing_setup(config.dev);
    let address = config.listen;
    let state = AppState::new(config, logs).await?;
    state.start_background();
    let listener = tokio::net::TcpListener::bind(address).await?;
    tracing::info!(address = %listener.local_addr()?, "Hublo is listening");
    axum::serve(
        listener,
        router(state).into_make_service_with_connect_info::<std::net::SocketAddr>(),
    )
    .with_graceful_shutdown(shutdown())
    .await?;
    Ok(())
}

async fn shutdown() {
    let mut terminate = tokio::signal::unix::signal(tokio::signal::unix::SignalKind::terminate())
        .expect("install SIGTERM handler");
    tokio::select! {
        _ = tokio::signal::ctrl_c() => {}
        _ = terminate.recv() => {}
    }
}
