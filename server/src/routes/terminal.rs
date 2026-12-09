use std::{
    io,
    os::fd::{BorrowedFd, OwnedFd},
    time::Duration,
};

use axum::{
    Extension, Router,
    extract::{
        State, WebSocketUpgrade,
        ws::{Message, WebSocket},
    },
    response::Response,
    routing::get,
};
use portable_pty::{Child, CommandBuilder, MasterPty, PtySize, native_pty_system};
use rustix::{
    fs::{OFlags, fcntl_getfl, fcntl_setfl},
    io::fcntl_dupfd_cloexec,
};
use serde::Deserialize;
use tokio::io::unix::AsyncFd;

use crate::{
    AppState,
    auth::Session,
    error::{ApiQuery, AppError, Result, blocking},
};

/// Shells open at once. Each one is a full login shell as the service user.
pub const MAX_TERMINALS: usize = 8;

#[derive(Deserialize)]
struct TerminalQuery {
    cols: Option<u16>,
    rows: Option<u16>,
}

#[derive(Deserialize)]
#[serde(tag = "type", rename_all = "lowercase")]
enum Input {
    Input { data: String },
    Resize { cols: u16, rows: u16 },
}

struct Terminal {
    master: Box<dyn MasterPty + Send>,
    fd: AsyncFd<OwnedFd>,
    child: Option<Box<dyn Child + Send + Sync>>,
}

impl Drop for Terminal {
    fn drop(&mut self) {
        if let Some(mut child) = self.child.take() {
            use rustix::process::{Pid, Signal, kill_process_group};

            // Interactive shells put foreground jobs in a separate process group.
            let foreground = self.master.process_group_leader().and_then(Pid::from_raw);
            let shell = child.process_id().and_then(|pid| Pid::from_raw(pid as i32));
            for group in [foreground.filter(|group| Some(*group) != shell), shell]
                .into_iter()
                .flatten()
            {
                let _ = kill_process_group(group, Signal::KILL);
            }
            tokio::task::spawn_blocking(move || {
                let _ = child.kill();
                let _ = child.wait();
            });
        }
    }
}

pub fn routes() -> Router<AppState> {
    Router::new().route("/terminal", get(open))
}

fn size(cols: u16, rows: u16) -> Result<PtySize> {
    if cols == 0 || rows == 0 {
        return Err(AppError::invalid("Terminal dimensions must be positive"));
    }
    Ok(PtySize {
        cols,
        rows,
        pixel_width: 0,
        pixel_height: 0,
    })
}

fn spawn(size: PtySize) -> Result<Terminal> {
    let pty = native_pty_system()
        .openpty(size)
        .map_err(AppError::internal)?;
    let raw_fd = pty
        .master
        .as_raw_fd()
        .ok_or_else(|| AppError::unsupported("PTY file descriptor unavailable"))?;
    // The portable-pty master owns this descriptor for the lifetime of the borrow.
    let master_fd = unsafe { BorrowedFd::borrow_raw(raw_fd) };
    let fd = fcntl_dupfd_cloexec(master_fd, 0)?;
    fcntl_setfl(&fd, fcntl_getfl(&fd)? | OFlags::NONBLOCK)?;
    // The OwnedFd keeps the same open descriptor until AsyncFd deregisters it.
    let fd = unsafe { AsyncFd::register(fd) }.map_err(AppError::internal)?;
    let shell = std::env::var_os("SHELL")
        .filter(|shell| !shell.is_empty())
        .unwrap_or_else(|| "/bin/bash".into());
    let mut command = CommandBuilder::new(shell);
    command.arg("-l");
    command.env("TERM", "xterm-256color");
    if let Some(home) = std::env::var_os("HOME") {
        command.cwd(home);
    }
    let child = pty
        .slave
        .spawn_command(command)
        .map_err(AppError::internal)?;
    Ok(Terminal {
        master: pty.master,
        fd,
        child: Some(child),
    })
}

async fn open(
    State(state): State<AppState>,
    Extension(session): Extension<Session>,
    ApiQuery(query): ApiQuery<TerminalQuery>,
    ws: WebSocketUpgrade,
) -> Result<Response> {
    let size = size(query.cols.unwrap_or(120), query.rows.unwrap_or(32))?;
    let permit = state
        .0
        .terminal_slots
        .clone()
        .try_acquire_owned()
        .map_err(|_| {
            AppError::new(
                axum::http::StatusCode::TOO_MANY_REQUESTS,
                "terminal_limit",
                "Too many terminals are open. Close one and try again.",
            )
        })?;
    Ok(session.upgrade(
        state,
        ws.max_message_size(1024 * 1024),
        move |mut socket| async move {
            let _permit = permit;
            // Terminals are root-adjacent, so every open and close is recorded.
            let started = std::time::Instant::now();
            if let Ok(terminal) = blocking(move || spawn(size)).await {
                tracing::info!("terminal opened");
                serve(&mut socket, terminal).await;
                tracing::info!(seconds = started.elapsed().as_secs(), "terminal closed");
            }
            let _ = tokio::time::timeout(Duration::from_secs(1), socket.send(Message::Close(None)))
                .await;
        },
    ))
}

async fn read(fd: &AsyncFd<OwnedFd>, buffer: &mut [u8]) -> io::Result<usize> {
    loop {
        let mut ready = fd.readable().await?;
        if let Ok(result) =
            ready.try_io(|fd| rustix::io::read(fd.get_ref(), &mut *buffer).map_err(Into::into))
        {
            return result;
        }
    }
}

async fn serve(socket: &mut WebSocket, terminal: Terminal) {
    let mut buffer = [0; 16384];
    let mut pending = std::collections::VecDeque::<u8>::new();
    loop {
        tokio::select! {
            read = read(&terminal.fd, &mut buffer) => {
                let Ok(count) = read else { return; };
                if count == 0 { return; }
                let send = socket.send(Message::Binary(buffer[..count].to_vec().into()));
                if !matches!(tokio::time::timeout(Duration::from_secs(5), send).await, Ok(Ok(()))) { return; }
            }
            writable = terminal.fd.writable(), if !pending.is_empty() => {
                let Ok(mut ready) = writable else { return; };
                let (first, _) = pending.as_slices();
                if let Ok(written) = ready.try_io(|fd| rustix::io::write(fd.get_ref(), first).map_err(Into::into)) {
                    let Ok(count) = written else { return; };
                    pending.drain(..count);
                }
            }
            message = socket.recv() => match message {
                Some(Ok(Message::Text(text))) => match serde_json::from_str::<Input>(&text) {
                    Ok(Input::Input { data }) => {
                        if pending.len() + data.len() > 1024 * 1024 { return; }
                        pending.extend(data.into_bytes());
                    }
                    Ok(Input::Resize { cols, rows }) => {
                        if let Ok(size) = size(cols, rows) {
                            let _ = terminal.master.resize(size);
                        }
                    }
                    Err(_) => {}
                },
                Some(Ok(Message::Close(_))) | Some(Err(_)) | None => return,
                _ => {}
            }
        }
    }
}
