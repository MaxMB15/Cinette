// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 Max Boksem. See NOTICE for additional terms under GPLv3 section 7.

//! The task that runs this device as a remote-control target.
//!
//! One task owns the core's [`Target`], so nothing else touches it and it
//! needs no lock. Everything that happens reaches it through its inbox:
//! new connections, frames, the user's answers, settings, the player's
//! state. It carries out the [`Action`]s the core returns, and calls
//! [`Target::tick`] when the core's next deadline comes.
//!
//! What it can't do itself goes to a [`TargetHost`]: showing the dialog,
//! applying commands to the player, reading the catalog and advertising.
//! The app's host does that through Tauri; tests use a fake one.

use super::clock;
use super::conn::{self, Backlogged, Read, Writer};
use super::local::is_local_peer;
use crate::discovery::{Registration, Txt};
use mvp_core::remote::catalog::{CatalogItem, CatalogQuery};
use mvp_core::remote::consent::{Answer, RequestId};
use mvp_core::remote::identity::{DeviceId, DeviceKey};
use mvp_core::remote::library::{self, LibraryCall, LibraryChange};
use mvp_core::remote::message::{Command, DeviceType, ErrorCode, PlaybackSnapshot, RequestKind};
use mvp_core::remote::settings::RemoteSettings;
use mvp_core::remote::target::{
    Action, BlockedDevice, ConsentPrompt, DiscoveryRecord, SessionInfo, Target, SERVICE_TYPE,
};
use mvp_core::remote::transfer::flow::{Progress, ProviderSettings, Saved, ServiceKey};
use mvp_core::remote::transfer::merge::Report;
use mvp_core::remote::transfer::refs::Salt;
use mvp_core::remote::transfer::{Export, What};
use mvp_core::remote::ConnId;
use serde::Serialize;
use std::collections::{HashMap, HashSet};
use std::net::IpAddr;
use std::sync::atomic::{AtomicU16, Ordering};
use std::sync::Arc;
use std::time::{Duration, Instant};
use tokio::net::{TcpListener, TcpStream};
use tokio::sync::{mpsc, oneshot};

/// How long the player has to carry out a command before the controller
/// hears `failed`.
pub const COMMAND_TIMEOUT: Duration = Duration::from_secs(10);
/// The most connections one address may have open, so one device can't
/// take every slot the core has. All of an IPv6 /64 counts as one address.
const MAX_PER_ADDRESS: usize = 4;
/// The most catalog queries answered at once, over all connections. Each
/// takes a blocking thread, and an episodes query asks the provider.
const MAX_CATALOG_JOBS: usize = 4;

/// The shortest time between two loads from controllers. A quicker one is
/// refused, so a controller can't make this device switch streams many
/// times a second and hammer the provider's server.
const MIN_LOAD_GAP: Duration = Duration::from_secs(1);

/// One run of the core [`Target`]. A new identity starts a new one, whose
/// connection and request numbers start again, so anything still on its way
/// from the old one is told apart by this.
type Epoch = u64;
/// The longest the task sleeps without looking at the clock. Timers don't
/// count time asleep, so after a wake this is how soon the deadlines that
/// passed during the sleep are seen.
const MAX_NAP: Duration = Duration::from_secs(2);
/// How long quitting waits for the last frames to be written.
const SHUTDOWN_GRACE: Duration = Duration::from_millis(500);

/// A catalog answer: a page of items and the cursor for the next one.
pub type CatalogPage = Result<(Vec<CatalogItem>, Option<String>), ErrorCode>;

/// What the target task asks of the app.
pub trait TargetHost: Send + Sync + 'static {
    /// Show this consent dialog, in place of any other.
    fn show_consent(&self, prompt: &ConsentPrompt);
    /// Take this request's dialog off screen.
    fn hide_consent(&self, request: RequestId);
    /// The controllers changed.
    fn sessions_changed(&self, sessions: &[SessionInfo]);
    /// The blocked devices changed: save them for the next start.
    fn blocked_changed(&self, _blocked: &[BlockedDevice]) {}
    /// Carry out a command on the player, then call
    /// [`TargetHandle::finish_command`] with `token`.
    fn apply(&self, token: u64, command: &Command);
    /// Answer a catalog query. Runs on a blocking thread.
    fn catalog(&self, query: CatalogQuery) -> CatalogPage;
    /// Answer a library call with the JSON this device's own screens get.
    /// Runs on a blocking thread. A host without a library answers
    /// `unsupported`.
    fn library(&self, _call: LibraryCall) -> Result<Vec<u8>, ErrorCode> {
        Err(ErrorCode::Unsupported)
    }
    /// Advertise this, in place of anything advertised before, or stop.
    fn advertise(&self, registration: Option<Registration>);
    /// Save providers and API keys the device named `from` sent, as this
    /// device's own, then call `done` with what became of each. It mustn't
    /// block: the host does the work on a task of its own. A host that can't
    /// save them answers that none were.
    fn save_providers(
        &self,
        from: String,
        providers: Vec<ProviderSettings>,
        keys: Vec<ServiceKey>,
        done: SavedProviders,
    ) {
        drop((from, providers, keys));
        done(Saved::default());
    }
    /// A transfer with a controller moved along.
    fn transfer(&self, _event: &TransferEvent) {}
    /// A controller is importing this device's history: save the player's
    /// position, export the history under `salt` with only `what`, and call
    /// `done`. It mustn't block. A host that can't answers `unsupported`.
    fn export_history(&self, _salt: Salt, _what: What, done: Exported) {
        done(Err(ErrorCode::Unsupported));
    }
    /// The device named `from` sent its history: match and write it here,
    /// then call `done`. It mustn't block. A host that can't answers
    /// `unsupported`.
    fn import_history(&self, _from: String, _salt: Salt, _export: Export, done: Imported) {
        done(Err(ErrorCode::Unsupported));
    }
}

/// Hands an export back to the target.
pub type Exported = Box<dyn FnOnce(Result<Export, ErrorCode>) + Send>;
/// Hands what an import did back to the target.
pub type Imported = Box<dyn FnOnce(Result<Report, ErrorCode>) + Send>;

/// Hands the results of [`TargetHost::save_providers`] back to the target.
pub type SavedProviders = Box<dyn FnOnce(Saved) + Send>;

/// How a transfer with a controller is going, as `remote://transfer-target`
/// carries it.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TransferEvent {
    pub device_id: String,
    pub name: String,
    pub transfer: String,
    pub kind: RequestKind,
    pub progress: Progress,
}

enum Input {
    Accepted(TcpStream, IpAddr),
    Answer(RequestId, Answer),
    Disconnect(String),
    Unblock(DeviceId),
    Settings(RemoteSettings),
    ResetIdentity(DeviceKey),
    State(Box<PlaybackSnapshot>),
    LibraryChanged(LibraryChange),
    Finished(u64, Result<(), ErrorCode>),
    CatalogDone(Epoch, ConnId, u64, CatalogPage),
    LibraryDone(Epoch, ConnId, u64, Result<Vec<u8>, ErrorCode>),
    ProvidersSaved(Epoch, ConnId, String, Saved),
    Exported(Epoch, ConnId, String, Box<Result<Export, ErrorCode>>),
    Imported(Epoch, ConnId, String, Box<Result<Report, ErrorCode>>),
    Sessions(oneshot::Sender<Vec<SessionInfo>>),
    Blocked(oneshot::Sender<Vec<BlockedDevice>>),
    // Only the mobile apps go to the background.
    #[cfg_attr(not(mobile), allow(dead_code))]
    Background(oneshot::Sender<()>),
    Foreground(TcpListener),
    AppOpen(bool),
    Shutdown(oneshot::Sender<()>),
}

/// Talks to the running target task. Cheap to clone.
#[derive(Clone)]
pub struct TargetHandle {
    inbox: mpsc::UnboundedSender<Input>,
    port: Arc<AtomicU16>,
}

impl TargetHandle {
    /// The TCP port the target listens on, or last listened on while in the
    /// background.
    pub fn port(&self) -> u16 {
        self.port.load(Ordering::Relaxed)
    }

    fn send(&self, input: Input) {
        // After shutdown there's no one to tell, and nothing to do.
        let _ = self.inbox.send(input);
    }

    pub fn answer(&self, request: RequestId, answer: Answer) {
        self.send(Input::Answer(request, answer));
    }

    pub fn disconnect(&self, session_id: String) {
        self.send(Input::Disconnect(session_id));
    }

    pub fn update_settings(&self, settings: RemoteSettings) {
        self.send(Input::Settings(settings));
    }

    /// Lets a device the user denied ask again.
    pub fn unblock(&self, device: DeviceId) {
        self.send(Input::Unblock(device));
    }

    /// Ends every session and starts again with this key.
    pub fn reset_identity(&self, key: DeviceKey) {
        self.send(Input::ResetIdentity(key));
    }

    pub fn set_state(&self, state: PlaybackSnapshot) {
        self.send(Input::State(Box::new(state)));
    }

    /// Tells the controllers in a session that this device's library changed.
    pub fn library_changed(&self, change: LibraryChange) {
        self.send(Input::LibraryChanged(change));
    }

    pub fn finish_command(&self, token: u64, result: Result<(), ErrorCode>) {
        self.send(Input::Finished(token, result));
    }

    /// The controllers, connected or waiting to resume.
    pub async fn sessions(&self) -> Vec<SessionInfo> {
        let (tx, rx) = oneshot::channel();
        self.send(Input::Sessions(tx));
        rx.await.unwrap_or_default()
    }

    /// The devices the user denied, oldest first.
    pub async fn blocked(&self) -> Vec<BlockedDevice> {
        let (tx, rx) = oneshot::channel();
        self.send(Input::Blocked(tx));
        rx.await.unwrap_or_default()
    }

    /// Stops advertising and closes the listener, for an app that went to
    /// the background. Open connections and sessions carry on for as long as
    /// the system lets the app run. Returns once the listener is closed, so
    /// its port is free to bind again.
    // Only the mobile apps go to the background.
    #[cfg_attr(not(mobile), allow(dead_code))]
    pub async fn background(&self) {
        let (tx, rx) = oneshot::channel();
        self.send(Input::Background(tx));
        let _ = rx.await;
    }

    /// Listens on `listener` and advertises again, for an app back in the
    /// foreground.
    // Only the mobile apps go to the background.
    #[cfg_attr(not(mobile), allow(dead_code))]
    pub fn foreground(&self, listener: TcpListener) -> std::io::Result<()> {
        self.port.store(listener.local_addr()?.port(), Ordering::Relaxed);
        self.send(Input::Foreground(listener));
        Ok(())
    }

    /// Tells the controllers in a session whether Cinette is on this
    /// device's screen.
    pub fn set_open(&self, open: bool) {
        self.send(Input::AppOpen(open));
    }

    /// Closes every connection with `shutdown`, stops advertising, and
    /// waits a moment for the last frames to go out.
    pub async fn shutdown(&self) {
        let (tx, rx) = oneshot::channel();
        self.send(Input::Shutdown(tx));
        let _ = rx.await;
    }
}

/// Binds the port remote control listens on: [`DEFAULT_PORT`] on every
/// address when it's free, any free port otherwise. One socket on `[::]`
/// takes IPv4 too, even where the system makes IPv6 sockets IPv6 only;
/// where that fails, `0.0.0.0`.
pub async fn bind_default() -> std::io::Result<TcpListener> {
    let mut last = None;
    for port in [DEFAULT_PORT, 0] {
        if let Ok(listener) = bind_dual_stack(port) {
            return TcpListener::from_std(listener);
        }
        match TcpListener::bind((std::net::Ipv4Addr::UNSPECIFIED, port)).await {
            Ok(listener) => return Ok(listener),
            Err(e) => last = Some(e),
        }
    }
    Err(last.unwrap_or_else(|| std::io::Error::other("no address to bind")))
}

/// A listener on `[::]:port` that takes IPv4 connections as well.
fn bind_dual_stack(port: u16) -> std::io::Result<std::net::TcpListener> {
    use socket2::{Domain, Protocol, Socket, Type};
    let socket = Socket::new(Domain::IPV6, Type::STREAM, Some(Protocol::TCP))?;
    socket.set_only_v6(false)?;
    // As tokio's own bind does, so a restart can take the port at once.
    socket.set_reuse_address(true)?;
    socket.bind(&std::net::SocketAddr::from((std::net::Ipv6Addr::UNSPECIFIED, port)).into())?;
    socket.listen(1024)?;
    socket.set_nonblocking(true)?;
    Ok(socket.into())
}

/// A target that offers what this device carries out, history transfers
/// and receiving providers and API keys, under this device's default name, with
/// `blocked` refused.
fn new_target(
    key: DeviceKey,
    device_type: DeviceType,
    settings: RemoteSettings,
    blocked: Vec<BlockedDevice>,
) -> Target {
    let mut target = Target::new(key, device_type, settings);
    target.offer(true, true);
    target.name_by_default(super::device::default_name());
    target.block(blocked);
    target
}

/// The port remote control uses when it's free, so a firewall rule can name it.
pub const DEFAULT_PORT: u16 = 47130;

/// Starts the target on `listener`, within `limits`, with the devices the
/// user denied before blocked.
pub(crate) fn start_with(
    listener: TcpListener,
    key: DeviceKey,
    device_type: DeviceType,
    settings: RemoteSettings,
    blocked: Vec<BlockedDevice>,
    host: Arc<dyn TargetHost>,
    limits: Limits,
) -> std::io::Result<TargetHandle> {
    let port = listener.local_addr()?.port();
    let (inbox, rx) = mpsc::unbounded_channel();
    let accept = spawn_accept(listener, inbox.clone());
    let (reads, read_rx) = mpsc::unbounded_channel();
    let task = Task {
        target: new_target(key.clone(), device_type, settings, blocked),
        key,
        device_type,
        host,
        port,
        inbox: inbox.clone(),
        epoch: 0,
        writers: HashMap::new(),
        peers: HashMap::new(),
        catalog_jobs: HashSet::new(),
        reads,
        pending: HashMap::new(),
        next_token: 0,
        last_load: None,
        limits,
        accept: Some(accept),
    };
    tokio::spawn(task.run(rx, read_rx));
    Ok(TargetHandle {
        inbox,
        port: Arc::new(AtomicU16::new(port)),
    })
}

/// Takes connections on `listener` and hands them to the target's inbox,
/// until it's aborted or the target has gone.
fn spawn_accept(
    listener: TcpListener,
    inbox: mpsc::UnboundedSender<Input>,
) -> tokio::task::JoinHandle<()> {
    tokio::spawn(async move {
        loop {
            match listener.accept().await {
                Ok((stream, from)) => {
                    if inbox.send(Input::Accepted(stream, from.ip())).is_err() {
                        break;
                    }
                }
                // Too many open files and the like pass; don't spin on them.
                Err(e) => {
                    tracing::warn!("[remote] accept failed: {e}");
                    tokio::time::sleep(Duration::from_millis(100)).await;
                }
            }
        }
    })
}

struct Pending {
    conn: ConnId,
    request: u64,
    /// The command's [`Command::name`].
    name: &'static str,
    deadline: Instant,
}

struct Task {
    target: Target,
    key: DeviceKey,
    device_type: DeviceType,
    host: Arc<dyn TargetHost>,
    port: u16,
    inbox: mpsc::UnboundedSender<Input>,
    epoch: Epoch,
    writers: HashMap<ConnId, Writer>,
    /// Where each open connection comes from.
    peers: HashMap<ConnId, IpAddr>,
    /// The connections with a catalog query being answered, which may be
    /// from an earlier epoch.
    catalog_jobs: HashSet<(Epoch, ConnId)>,
    reads: mpsc::UnboundedSender<((Epoch, ConnId), Read)>,
    /// Commands the player hasn't finished, by token.
    pending: HashMap<u64, Pending>,
    next_token: u64,
    /// When a controller's load last went to the player.
    last_load: Option<Instant>,
    limits: Limits,
    /// The task taking new connections, while the app is in the foreground.
    accept: Option<tokio::task::JoinHandle<()>>,
}

/// What the target allows. The app uses [`Limits::STANDARD`]; tests change it.
#[derive(Debug, Clone, Copy)]
pub(crate) struct Limits {
    /// The time the player has for each command.
    pub(crate) command_timeout: Duration,
    /// See [`MAX_PER_ADDRESS`].
    pub(crate) per_address: usize,
    /// Whether a peer is on the local network. Anyone else is turned away.
    pub(crate) local: fn(IpAddr) -> bool,
    /// See [`MIN_LOAD_GAP`].
    pub(crate) load_gap: Duration,
}

impl Limits {
    pub(crate) const STANDARD: Self = Self {
        command_timeout: COMMAND_TIMEOUT,
        per_address: MAX_PER_ADDRESS,
        local: is_local_peer,
        load_gap: MIN_LOAD_GAP,
    };
}

impl Task {
    async fn run(
        mut self,
        mut inbox: mpsc::UnboundedReceiver<Input>,
        mut reads: mpsc::UnboundedReceiver<((Epoch, ConnId), Read)>,
    ) {
        self.advertise(self.target.discovery_record());
        loop {
            let nap = self
                .next_deadline()
                .map_or(MAX_NAP, |at| at.saturating_duration_since(clock::now()))
                .min(MAX_NAP);
            tokio::select! {
                input = inbox.recv() => match input {
                    Some(Input::Shutdown(done)) => {
                        self.stop_accepting();
                        let actions = self.target.shutdown();
                        self.carry_out(actions);
                        self.writers.clear();
                        self.host.advertise(None);
                        tokio::time::sleep(SHUTDOWN_GRACE).await;
                        let _ = done.send(());
                        return;
                    }
                    Some(input) => self.handle(input),
                    None => {
                        self.stop_accepting();
                        return;
                    }
                },
                Some(((epoch, conn), read)) = reads.recv() => {
                    if epoch != self.epoch {
                        // A connection from before a new identity.
                        continue;
                    }
                    let now = clock::now();
                    let actions = match read {
                        Read::Frame(frame) => self.target.receive(conn, &frame, now),
                        Read::Gone => {
                            self.writers.remove(&conn);
                            self.peers.remove(&conn);
                            self.target.disconnected(conn, now)
                        }
                    };
                    self.carry_out(actions);
                }
                () = tokio::time::sleep(nap) => self.tick(),
            }
        }
    }

    fn next_deadline(&self) -> Option<Instant> {
        let commands = self.pending.values().map(|p| p.deadline).min();
        [self.target.next_deadline(), commands]
            .into_iter()
            .flatten()
            .min()
    }

    fn tick(&mut self) {
        let now = clock::now();
        let actions = self.target.tick(now);
        self.carry_out(actions);
        let late: Vec<u64> = self
            .pending
            .iter()
            .filter(|(_, p)| p.deadline <= now)
            .map(|(&token, _)| token)
            .collect();
        for token in late {
            tracing::warn!("[remote] the player didn't finish command {token} in time");
            self.finish(token, Err(ErrorCode::Failed));
        }
    }

    /// Hands a new connection to the core, unless `from` isn't on the local
    /// network, this device is hidden with no session to resume, or `from`
    /// has enough open already. Dropping the stream closes it before the
    /// core says who this is.
    fn accept(&mut self, stream: TcpStream, from: IpAddr, now: Instant) {
        if !(self.limits.local)(from) {
            tracing::info!("[remote] turned away a connection from outside the local network");
            return;
        }
        if !self.target.settings().discoverable && self.target.sessions().is_empty() {
            tracing::info!("[remote] not discoverable; turned a connection away");
            return;
        }
        let from = address_group(from);
        let open = self.peers.values().filter(|&&ip| ip == from).count();
        if open >= self.limits.per_address {
            tracing::info!(
                "[remote] {} connections from one address; turned one away",
                self.limits.per_address
            );
            return;
        }
        // The core makes room for this one by closing the oldest that
        // hasn't asked yet; that close comes from its next tick.
        if let Some(conn) = self.target.accept(now) {
            let writer = conn::spawn(stream, (self.epoch, conn), self.reads.clone());
            self.writers.insert(conn, writer);
            self.peers.insert(conn, from);
        }
    }

    fn finish(&mut self, token: u64, result: Result<(), ErrorCode>) {
        if let Some(p) = self.pending.remove(&token) {
            if let Err(code) = result {
                tracing::info!("[remote] {} failed: {code:?}", p.name);
            }
            let actions = self.target.finish_command(p.conn, p.request, result);
            self.carry_out(actions);
        }
    }

    fn handle(&mut self, input: Input) {
        let now = clock::now();
        let actions = match input {
            Input::Accepted(stream, from) => {
                self.accept(stream, from, now);
                Vec::new()
            }
            Input::Answer(request, answer) => match core_request(self.epoch, request) {
                Some(request) => self.target.answer(request, answer, now),
                // Asked before a new identity.
                None => Vec::new(),
            },
            Input::Disconnect(session_id) => self.target.disconnect(&session_id),
            Input::Unblock(device) => self.target.unblock(&device),
            Input::Settings(settings) => self.target.update_settings(settings, now),
            Input::ResetIdentity(key) => {
                // The old target's goodbyes and hidden dialogs go out under
                // its own epoch.
                let goodbye = self.target.shutdown();
                self.carry_out(goodbye);
                let settings = self.target.settings().clone();
                // The devices the user denied stay blocked under a new identity.
                let blocked = self.target.blocked().to_vec();
                self.key = key;
                self.target = new_target(self.key.clone(), self.device_type, settings, blocked);
                self.epoch += 1;
                self.pending.clear();
                vec![
                    Action::Advertise(self.target.discovery_record()),
                    Action::SessionsChanged(Vec::new()),
                ]
            }
            Input::State(state) => self.target.set_state(*state, now),
            Input::LibraryChanged(change) => self.target.library_changed(change),
            Input::Finished(token, result) => {
                self.finish(token, result);
                Vec::new()
            }
            Input::CatalogDone(epoch, conn, request, page) => {
                self.catalog_jobs.remove(&(epoch, conn));
                if epoch == self.epoch {
                    self.target.finish_catalog(conn, request, page)
                } else {
                    Vec::new()
                }
            }
            Input::LibraryDone(epoch, conn, request, answer) => {
                if epoch == self.epoch {
                    self.target.finish_library(conn, request, answer)
                } else {
                    Vec::new()
                }
            }
            Input::ProvidersSaved(epoch, conn, grant, saved) => {
                if epoch == self.epoch {
                    self.target.providers_saved(conn, &grant, saved)
                } else {
                    Vec::new()
                }
            }
            Input::Exported(epoch, conn, transfer, export) => {
                if epoch == self.epoch {
                    self.target.exported(conn, &transfer, *export, now)
                } else {
                    Vec::new()
                }
            }
            Input::Imported(epoch, conn, transfer, result) => {
                if epoch == self.epoch {
                    self.target.imported(conn, &transfer, *result)
                } else {
                    Vec::new()
                }
            }
            Input::Sessions(reply) => {
                let _ = reply.send(self.target.sessions());
                Vec::new()
            }
            Input::Blocked(reply) => {
                let _ = reply.send(self.target.blocked().to_vec());
                Vec::new()
            }
            Input::Background(done) => {
                let accept = self.accept.take();
                self.host.advertise(None);
                // The listener closes when its task has stopped, which an
                // abort only asks for.
                tokio::spawn(async move {
                    if let Some(accept) = accept {
                        accept.abort();
                        let _ = accept.await;
                    }
                    let _ = done.send(());
                });
                Vec::new()
            }
            Input::Foreground(listener) => {
                self.stop_accepting();
                // Checked by the handle before it sent this.
                if let Ok(addr) = listener.local_addr() {
                    self.port = addr.port();
                }
                self.accept = Some(spawn_accept(listener, self.inbox.clone()));
                vec![Action::Advertise(self.target.discovery_record())]
            }
            Input::AppOpen(open) => self.target.set_open(open),
            Input::Shutdown(_) => unreachable!("run handles Shutdown"),
        };
        self.carry_out(actions);
    }

    fn carry_out(&mut self, actions: Vec<Action>) {
        for action in actions {
            match action {
                Action::Send { conn, bytes } => {
                    let sent = self.writers.get(&conn).map(|w| w.send(bytes));
                    if sent == Some(Err(Backlogged)) {
                        tracing::info!("[remote] a controller reads too slowly; closing it");
                        self.writers.remove(&conn);
                        self.peers.remove(&conn);
                        let actions = self.target.disconnected(conn, clock::now());
                        self.carry_out(actions);
                    }
                }
                Action::Close { conn } => {
                    // The writer flushes what's queued, then closes.
                    self.writers.remove(&conn);
                    self.peers.remove(&conn);
                    self.pending.retain(|_, p| p.conn != conn);
                }
                Action::ShowConsent(prompt) => self.host.show_consent(&ConsentPrompt {
                    request: app_request(self.epoch, prompt.request),
                    ..prompt
                }),
                Action::HideConsent(request) => {
                    self.host.hide_consent(app_request(self.epoch, request))
                }
                Action::SessionsChanged(sessions) => self.host.sessions_changed(&sessions),
                Action::Apply {
                    conn,
                    request,
                    command,
                } => {
                    if matches!(command, Command::Load { .. }) {
                        let now = clock::now();
                        if self
                            .last_load
                            // mutants: skip BinaryOperator: < and <= differ only at one instant of a clock that never stops
                            .is_some_and(|at| now.saturating_duration_since(at) < self.limits.load_gap)
                        {
                            tracing::info!("[remote] refused load: too soon after the last one");
                            let actions = self.target.finish_command(
                                conn,
                                request,
                                Err(ErrorCode::RateLimited),
                            );
                            self.carry_out(actions);
                            continue;
                        }
                        self.last_load = Some(now);
                    }
                    self.next_token += 1;
                    let token = self.next_token;
                    self.pending.insert(
                        token,
                        Pending {
                            conn,
                            request,
                            name: command.name(),
                            deadline: clock::now() + self.limits.command_timeout,
                        },
                    );
                    self.host.apply(token, &command);
                }
                Action::Catalog {
                    conn,
                    request,
                    query,
                } => {
                    let job = (self.epoch, conn);
                    if self.catalog_jobs.contains(&job)
                        || self.catalog_jobs.len() >= MAX_CATALOG_JOBS
                    {
                        let actions =
                            self.target
                                .finish_catalog(conn, request, Err(ErrorCode::RateLimited));
                        self.carry_out(actions);
                        continue;
                    }
                    self.catalog_jobs.insert(job);
                    let host = self.host.clone();
                    let inbox = self.inbox.clone();
                    let epoch = self.epoch;
                    tokio::task::spawn_blocking(move || {
                        let page = host.catalog(query);
                        let _ = inbox.send(Input::CatalogDone(epoch, conn, request, page));
                    });
                }
                Action::Library {
                    conn,
                    request,
                    call,
                } => {
                    // The core runs one call per connection at a time.
                    let host = self.host.clone();
                    let inbox = self.inbox.clone();
                    let epoch = self.epoch;
                    tokio::task::spawn_blocking(move || {
                        let answer = host.library(call).map(|json| library::pack(&json));
                        let _ = inbox.send(Input::LibraryDone(epoch, conn, request, answer));
                    });
                }
                Action::SaveProviders {
                    conn,
                    grant,
                    from,
                    providers,
                    keys,
                } => {
                    let inbox = self.inbox.clone();
                    let epoch = self.epoch;
                    self.host.save_providers(
                        from,
                        providers,
                        keys,
                        Box::new(move |saved| {
                            let _ = inbox.send(Input::ProvidersSaved(epoch, conn, grant, saved));
                        }),
                    );
                }
                Action::TransferProgress {
                    device_id,
                    name,
                    transfer,
                    kind,
                    progress,
                    ..
                } => self.host.transfer(&TransferEvent {
                    device_id: device_id.to_string(),
                    name,
                    transfer,
                    kind,
                    progress,
                }),
                Action::ExportHistory {
                    conn,
                    transfer,
                    salt,
                    what,
                } => {
                    let inbox = self.inbox.clone();
                    let epoch = self.epoch;
                    self.host.export_history(
                        salt,
                        what,
                        Box::new(move |export| {
                            let _ = inbox.send(Input::Exported(
                                epoch,
                                conn,
                                transfer,
                                Box::new(export),
                            ));
                        }),
                    );
                }
                Action::ImportHistory {
                    conn,
                    transfer,
                    from,
                    salt,
                    export,
                } => {
                    let inbox = self.inbox.clone();
                    let epoch = self.epoch;
                    self.host.import_history(
                        from,
                        salt,
                        *export,
                        Box::new(move |result| {
                            let _ = inbox.send(Input::Imported(
                                epoch,
                                conn,
                                transfer,
                                Box::new(result),
                            ));
                        }),
                    );
                }
                Action::Advertise(record) => self.advertise(record),
                Action::BlockedChanged(blocked) => self.host.blocked_changed(&blocked),
            }
        }
    }

    /// Closes the listener, if one is open.
    fn stop_accepting(&mut self) {
        if let Some(accept) = self.accept.take() {
            accept.abort();
        }
    }

    /// Advertises `record`, or stops. In the background, with no listener,
    /// nothing is advertised whatever the settings say.
    fn advertise(&self, record: Option<DiscoveryRecord>) {
        let record = record.filter(|_| self.accept.is_some());
        self.host
            .advertise(record.map(|r| registration(r, &self.key, self.port)));
    }
}

/// The id the webview knows a consent request by: the core's, with the
/// epoch on top, so an answer from before a new identity can't answer a
/// request of the new one.
fn app_request(epoch: Epoch, request: RequestId) -> RequestId {
    // mutants: skip BinaryOperator: the two halves share no bits, so | and ^ give the same.
    (epoch << 32) | (request & u64::from(u32::MAX))
}

/// The core's id for a request the webview names, if it's from `epoch`.
fn core_request(epoch: Epoch, request: RequestId) -> Option<RequestId> {
    (request >> 32 == epoch).then_some(request & u64::from(u32::MAX))
}

/// What the per-address limit counts as one address: an IPv4 address, or
/// the /64 an IPv6 address is in, since one host can take any address in it.
fn address_group(ip: IpAddr) -> IpAddr {
    match ip {
        IpAddr::V4(_) => ip,
        IpAddr::V6(v6) => match v6.to_ipv4_mapped() {
            Some(v4) => IpAddr::V4(v4),
            None => {
                let s = v6.segments();
                IpAddr::V6(std::net::Ipv6Addr::new(s[0], s[1], s[2], s[3], 0, 0, 0, 0))
            }
        },
    }
}

/// The DNS-SD registration for the core's record. The SRV host is the
/// device id, so the machine's own host name isn't published.
fn registration(record: DiscoveryRecord, key: &DeviceKey, port: u16) -> Registration {
    Registration {
        service_type: SERVICE_TYPE.to_owned(),
        instance: record.instance,
        host_label: key.device_id().to_string(),
        port,
        txt: Txt::new(record.txt),
    }
}

#[cfg(test)]
#[path = "target_tests.rs"]
mod tests;
