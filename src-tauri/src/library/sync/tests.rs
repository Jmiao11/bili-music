use super::bundle::{states_equivalent, SyncBundle, MAX_SYNC_BODY_BYTES, REMOTE_SYNC_FILE};
use super::config::{self, SyncTarget, SYNC_CONFIG_FILE};
use super::credentials::{CredentialStore, MemoryCredentialStore};
use super::merge::{SyncSnapshot, SyncState};
use super::meta::{fav_entry_key, fav_pos_key, read_sync_meta_at, SyncMetaFile};
use super::run::SyncReport;
use super::scheduler::{Clock, Scheduler};
use super::webdav::{PutCondition, WebDav};
use crate::library::entries::{
    CollectionSnapshot, CollectionSourceStatus, LibraryCollection, LibraryEntry,
};
use crate::library::{
    now_millis_u64, TrackSnapshot, TrackSnapshotInput, FAVORITES_FILE, PLAYLISTS_FILE,
    PLAY_HISTORY_FILE, SYNC_META_FILE,
};
use crate::storage::{lock_storage, read_json_or_default, staged_commit};
use axum::body::{to_bytes, Body};
use axum::extract::{Request, State};
use axum::http::header::{
    AUTHORIZATION, CONTENT_LENGTH, ETAG, IF_MATCH, IF_NONE_MATCH, LAST_MODIFIED, LOCATION,
};
use axum::http::{Method, StatusCode};
use axum::response::{IntoResponse, Response};
use base64::Engine;
use serde_json::{json, Value};
use std::collections::VecDeque;
use std::io::{Cursor, Read, Write};
use std::path::PathBuf;
use std::sync::Arc;
use std::time::Duration;
use tokio::io::AsyncWriteExt;
use tokio::net::TcpListener;
use tokio::sync::{Mutex, Notify};
use tokio::task::JoinHandle;
use tokio::time::timeout;
use tokio_util::io::ReaderStream;
use uuid::Uuid;

#[path = "scheduler_tests.rs"]
mod scheduler_tests;
#[path = "upgrade_tests.rs"]
mod upgrade_tests;

const USER: &str = "test@example.test";
const PASSWORD: &str = "synthetic-webdav-secret";
const DIRECTORY: &str = "sync";
const LAST_CHANGE: &str = "Wed, 21 Oct 2015 07:28:00 GMT";
const A: &str = "BV1rW4y1Q7o7";
const B: &str = "BV1GF4X6MEb1";
const WAIT: Duration = Duration::from_secs(10);

#[derive(Default)]
struct PutGate {
    arrived: Notify,
    release: Notify,
}

impl PutGate {
    async fn wait(&self) {
        timeout(WAIT, self.arrived.notified()).await.unwrap();
    }
}

#[derive(Debug)]
struct SeenPut {
    if_match: Option<String>,
    if_none_match: Option<String>,
}

#[derive(Default)]
struct DavState {
    remote: Option<Vec<u8>>,
    revision: u64,
    omit_etag: bool,
    propfind_not_found: bool,
    file_probes: usize,
    requests: usize,
    probe_error: Option<StatusCode>,
    disconnect_probe: bool,
    gets: usize,
    puts: Vec<SeenPut>,
    mkcols: Vec<String>,
    conflicts: usize,
    gates: VecDeque<Arc<PutGate>>,
    disconnect_put: bool,
    reject: bool,
    redirect: Option<String>,
    oversize: Option<(&'static str, bool)>,
}

struct DavServer {
    url: String,
    state: Arc<Mutex<DavState>>,
    task: JoinHandle<()>,
}

impl DavServer {
    async fn start() -> Self {
        let state = Arc::new(Mutex::new(DavState::default()));
        let app = axum::Router::new()
            .fallback(handle_dav)
            .with_state(state.clone());
        let (url, task) = serve(app).await;
        Self { url, state, task }
    }

    fn target(&self) -> SyncTarget {
        SyncTarget::loopback(&self.url, DIRECTORY, USER).unwrap()
    }

    fn client(&self) -> WebDav<'_> {
        WebDav::new(self.target(), PASSWORD.to_owned()).unwrap()
    }

    async fn gate_put(&self) -> Arc<PutGate> {
        let gate = Arc::new(PutGate::default());
        self.state.lock().await.gates.push_back(gate.clone());
        gate
    }

    async fn remote_state(&self) -> SyncState {
        let state = self.state.lock().await;
        SyncBundle::decode(state.remote.as_ref().unwrap())
            .unwrap()
            .0
    }
}

impl Drop for DavServer {
    fn drop(&mut self) {
        self.task.abort();
    }
}

async fn serve(app: axum::Router) -> (String, JoinHandle<()>) {
    let listener = TcpListener::bind(("127.0.0.1", 0)).await.unwrap();
    let url = format!("http://{}", listener.local_addr().unwrap());
    let task = tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
    (url, task)
}

async fn handle_dav(State(shared): State<Arc<Mutex<DavState>>>, request: Request) -> Response {
    let (parts, body) = request.into_parts();
    let mut state = shared.lock().await;
    state.requests += 1;
    let auth = format!(
        "Basic {}",
        base64::engine::general_purpose::STANDARD.encode(format!("{USER}:{PASSWORD}")),
    );
    if state.reject
        || parts
            .headers
            .get(AUTHORIZATION)
            .and_then(|value| value.to_str().ok())
            != Some(auth.as_str())
    {
        return (StatusCode::UNAUTHORIZED, PASSWORD).into_response();
    }
    if let Some(location) = &state.redirect {
        return (
            StatusCode::TEMPORARY_REDIRECT,
            [(LOCATION, location.as_str())],
            PASSWORD,
        )
            .into_response();
    }
    if let Some((method, with_length)) = state.oversize {
        if parts.method.as_str() == method {
            return oversized_response(with_length);
        }
    }
    let path = parts.uri.path();
    let remote_file = format!("/{DIRECTORY}/{REMOTE_SYNC_FILE}");

    match parts.method.as_str() {
        "PROPFIND" => {
            assert_eq!(parts.headers.get("Depth").unwrap(), "0");
            if path == remote_file {
                state.file_probes += 1;
                if state.disconnect_probe {
                    return interrupted_response().await;
                }
                if let Some(error) = state.probe_error {
                    return error.into_response();
                }
                let Some(bytes) = &state.remote else {
                    return StatusCode::NOT_FOUND.into_response();
                };
                let etag = if state.omit_etag {
                    String::new()
                } else {
                    format!("<getetag>{}</getetag>", remote_etag(&state))
                };
                let xml = format!(
                    "<multistatus xmlns=\"DAV:\"><response><propstat><prop>{etag}<getlastmodified>{LAST_CHANGE}</getlastmodified><getcontentlength>{}</getcontentlength></prop></propstat></response></multistatus>",
                    bytes.len()
                );
                return (StatusCode::MULTI_STATUS, xml).into_response();
            }
            if state.propfind_not_found {
                return StatusCode::NOT_FOUND.into_response();
            }
            let xml = format!(
                "<multistatus xmlns=\"DAV:\" xmlns:d=\"DAV:\" xmlns:D=\"DAV:\"><response>+                 <propstat><prop><!-- <getetag>bad</getetag> -->+                 <getetag>&quot;probe-tag&quot;</getetag><d:getlastmodified>{LAST_CHANGE}</d:getlastmodified>+                 <D:getContentLength>123</D:getContentLength></prop></propstat></response></multistatus>"
            );
            (StatusCode::MULTI_STATUS, xml).into_response()
        }
        "GET" => {
            assert_eq!(path, remote_file);
            state.gets += 1;
            let Some(bytes) = state.remote.clone() else {
                return StatusCode::NOT_FOUND.into_response();
            };
            response_with_cursor(&state, (StatusCode::OK, bytes).into_response())
        }
        "MKCOL" => {
            state.mkcols.push(path.to_owned());
            StatusCode::METHOD_NOT_ALLOWED.into_response()
        }
        "PUT" => {
            assert_eq!(path, remote_file);
            let condition = SeenPut {
                if_match: parts
                    .headers
                    .get(IF_MATCH)
                    .map(|value| value.to_str().unwrap().to_owned()),
                if_none_match: parts
                    .headers
                    .get(IF_NONE_MATCH)
                    .map(|value| value.to_str().unwrap().to_owned()),
            };
            let gate = state.gates.pop_front();
            drop(state);
            let bytes = to_bytes(body, MAX_SYNC_BODY_BYTES).await.unwrap();
            if let Some(gate) = gate {
                gate.arrived.notify_one();
                gate.release.notified().await;
            }
            let mut state = shared.lock().await;
            let mismatch = condition
                .if_match
                .as_ref()
                .is_some_and(|tag| *tag != remote_etag(&state))
                || condition.if_none_match.as_deref() == Some("*") && state.remote.is_some();
            state.puts.push(condition);
            if state.disconnect_put {
                return interrupted_response().await;
            }
            if state.conflicts > 0 {
                state.conflicts -= 1;
                return StatusCode::PRECONDITION_FAILED.into_response();
            }
            if mismatch {
                return StatusCode::PRECONDITION_FAILED.into_response();
            }
            state.remote = Some(bytes.to_vec());
            state.revision += 1;
            response_with_cursor(&state, StatusCode::NO_CONTENT.into_response())
        }
        _ => StatusCode::METHOD_NOT_ALLOWED.into_response(),
    }
}

fn remote_etag(state: &DavState) -> String {
    format!("\"rev-{}\"", state.revision)
}

fn response_with_cursor(state: &DavState, mut reply: Response) -> Response {
    if !state.omit_etag {
        reply
            .headers_mut()
            .insert(ETAG, remote_etag(state).parse().unwrap());
    }
    reply
        .headers_mut()
        .insert(LAST_MODIFIED, LAST_CHANGE.parse().unwrap());
    reply
}

fn oversized_response(with_length: bool) -> Response {
    let (mut writer, reader) = tokio::io::duplex(64 * 1024);
    tokio::spawn(async move {
        let block = vec![b'x'; 64 * 1024];
        // Never finish the response, so an unchecked client would wait until timeout.
        while writer.write_all(&block).await.is_ok() {}
    });
    let mut response = Response::new(Body::from_stream(ReaderStream::new(reader)));
    if with_length {
        response
            .headers_mut()
            .insert(CONTENT_LENGTH, (MAX_SYNC_BODY_BYTES + 1).into());
    }
    response
}

async fn interrupted_response() -> Response {
    let (mut writer, reader) = tokio::io::duplex(8);
    writer.write_all(b"x").await.unwrap();
    drop(writer);
    Response::builder()
        .status(StatusCode::OK)
        .header(CONTENT_LENGTH, 100)
        .body(Body::from_stream(ReaderStream::new(reader)))
        .unwrap()
}

struct Device {
    root: PathBuf,
    credentials: MemoryCredentialStore,
    lock: Mutex<()>,
    scheduler: Scheduler,
}

impl Device {
    fn new(server: &DavServer) -> Self {
        Self::with_clock(server, Clock::Real)
    }

    fn with_clock(server: &DavServer, clock: Clock) -> Self {
        let root = std::env::temp_dir().join(format!("bili-music-webdav-test-{}", Uuid::new_v4()));
        std::fs::create_dir(&root).unwrap();
        let device = Self {
            root,
            credentials: MemoryCredentialStore::default(),
            lock: Mutex::new(()),
            scheduler: Scheduler::new(clock),
        };
        device.save(server.target(), Some(PASSWORD)).unwrap();
        device
    }

    fn save(&self, target: SyncTarget, password: Option<&str>) -> Result<Value, String> {
        config::save_config(&self.root, &self.credentials, target, password, None, None)
            .map(|view| serde_json::to_value(view).unwrap())
    }

    fn view(&self) -> Value {
        serde_json::to_value(config::get_config(&self.root, &self.credentials).unwrap()).unwrap()
    }

    fn read(&self, name: &str) -> Value {
        serde_json::from_slice(&self.read_bytes(name)).unwrap()
    }

    fn read_bytes(&self, name: &str) -> Vec<u8> {
        crate::storage::read(&lock_storage().unwrap(), self.root.join(name)).unwrap()
    }

    fn write_bytes(&self, name: &str, bytes: &[u8]) {
        let guard = lock_storage().unwrap();
        crate::storage::create_file(&guard, self.root.join(name))
            .unwrap()
            .write_all(bytes)
            .unwrap();
    }

    fn library_bytes(&self) -> [Vec<u8>; 4] {
        let guard = lock_storage().unwrap();
        [
            FAVORITES_FILE,
            PLAYLISTS_FILE,
            PLAY_HISTORY_FILE,
            SYNC_META_FILE,
        ]
        .map(|file| crate::storage::read(&guard, self.root.join(file)).unwrap())
    }

    fn cursor(&self) -> [Value; 3] {
        let config = self.read(SYNC_CONFIG_FILE);
        [
            config["remoteEtag"].clone(),
            config["remoteLastModified"].clone(),
            config["remoteSize"].clone(),
        ]
    }

    fn meta(&self) -> SyncMetaFile {
        read_sync_meta_at(&lock_storage().unwrap(), &self.root.join(SYNC_META_FILE)).unwrap()
    }

    async fn sync(&self) -> Result<SyncReport, String> {
        self.scheduler
            .manual(&self.root, &self.credentials, &self.lock, &|_| {})
            .await
    }

    fn favorites(&self) -> Vec<String> {
        let guard = lock_storage().unwrap();
        let favorites: crate::library::favorites::FavoritesFile =
            read_json_or_default(&guard, &self.root.join(FAVORITES_FILE)).unwrap();
        favorites.items.iter().map(|item| item.key()).collect()
    }

    fn toggle_favorite(&self, bvid: &str) {
        crate::storage::set_test_root(self.root.clone());
        crate::library::favorites::toggle_favorite(TrackSnapshotInput {
            bvid: bvid.to_owned(),
            title: bvid.to_owned(),
            uploader: "test".to_owned(),
            music_metadata: None,
            thumbnail_url: String::new(),
            duration_seconds: 0,
        })
        .unwrap();
    }

    fn write_snapshot(&self, state: &SyncState, clock: u64) {
        let snapshot = &state.snapshot;
        let meta = SyncMetaFile {
            clock,
            tombstones: state.tombstones.clone(),
            ..Default::default()
        };
        let files = [
            (
                FAVORITES_FILE.to_owned(),
                serde_json::to_vec(&snapshot.favorites).unwrap(),
            ),
            (
                PLAYLISTS_FILE.to_owned(),
                serde_json::to_vec(&snapshot.playlists).unwrap(),
            ),
            (
                PLAY_HISTORY_FILE.to_owned(),
                serde_json::to_vec(&snapshot.history).unwrap(),
            ),
            (
                SYNC_META_FILE.to_owned(),
                serde_json::to_vec(&meta).unwrap(),
            ),
        ];
        staged_commit(&lock_storage().unwrap(), &self.root, &files).unwrap();
    }
}

impl Drop for Device {
    fn drop(&mut self) {
        std::fs::remove_dir_all(&self.root).unwrap();
    }
}

fn one_favorite(bvid: &str, title: String, clock: u64) -> SyncState {
    let mut state = SyncState::default();
    let item: LibraryEntry = TrackSnapshot {
        bvid: bvid.to_owned(),
        title,
        uploader: "test".to_owned(),
        music_metadata: None,
        thumbnail_url: String::new(),
        duration_seconds: 0,
        added_at: clock.to_string(),
    }
    .into();
    let key = item.key();
    state.snapshot.favorites.items.push(item);
    state
        .snapshot
        .favorites
        .times
        .insert(fav_entry_key(&key), clock);
    state
        .snapshot
        .favorites
        .times
        .insert(fav_pos_key(&key), clock);
    state
        .snapshot
        .favorites
        .positions
        .insert(key, "A000".to_owned());
    state
}

fn remote_bvids(state: &SyncState) -> Vec<String> {
    let mut keys: Vec<_> = state
        .snapshot
        .favorites
        .items
        .iter()
        .map(LibraryEntry::key)
        .collect();
    keys.sort();
    keys
}

fn expected_keys(bvids: &[&str]) -> Vec<String> {
    let mut result: Vec<_> = bvids
        .iter()
        .map(|key| format!("video:{}", key.to_ascii_lowercase()))
        .collect();
    result.sort();
    result
}

#[test]
fn bad_remote_position_must_not_panic_on_merge() {
    let now = now_millis_u64();
    let mut remote = one_favorite(A, "one".into(), now);
    *remote
        .snapshot
        .favorites
        .positions
        .values_mut()
        .next()
        .unwrap() = "!".into();
    remote
        .snapshot
        .favorites
        .items
        .extend(one_favorite(B, "two".into(), now).snapshot.favorites.items);
    let bytes = SyncBundle::encode(remote, "test", now, now).unwrap();
    let (decoded, _) = SyncBundle::decode(&bytes).unwrap();
    assert!(decoded.snapshot.favorites.positions.is_empty());
    let merged = super::merge::merge(&SyncState::default(), &decoded);
    assert_eq!(merged.snapshot.favorites.items.len(), 2);
}

#[tokio::test]
async fn html_put_does_not_mark_favorites_synced() {
    let app = axum::Router::new().fallback(|method: Method| async move {
        match method {
            Method::GET => StatusCode::NOT_FOUND.into_response(),
            Method::PUT => axum::response::Html("<html>Login</html>").into_response(),
            _ => StatusCode::METHOD_NOT_ALLOWED.into_response(),
        }
    });
    let (url, task) = serve(app).await;
    let server = DavServer {
        url,
        task,
        state: Default::default(),
    };
    let device = Device::new(&server);
    device.toggle_favorite(A);
    let result = device.sync().await;
    let meta = device.meta();
    assert_eq!(
        (
            result.is_err(),
            meta.last_synced_at.is_none(),
            meta.has_pending_changes()
        ),
        (true, true, true)
    );
}

#[tokio::test]
async fn undo_history_survives_already_uploaded_delete() {
    let server = DavServer::start().await;
    let device = Device::new(&server);
    crate::storage::set_test_root(device.root.clone());
    let history = json!({"version":1,"items":[{
        "bvid": A, "title":"song","uploader":"u","thumbnailUrl":"",
        "durationSeconds":10,"lastPlayedAt":"1700000000000","count":4
    }]});
    device.write_bytes(PLAY_HISTORY_FILE, history.to_string().as_bytes());
    let items = crate::library::history::get_play_history().unwrap();
    crate::library::history::delete_play_history(vec![A.to_owned()]).unwrap();
    device.sync().await.unwrap();
    let deleted = server.remote_state().await;
    assert_eq!(deleted.tombstones.len(), 1);
    assert_eq!(
        crate::library::history::restore_play_history(items)
            .unwrap()
            .len(),
        1
    );
    device.sync().await.unwrap();
    assert_eq!(
        device.read(PLAY_HISTORY_FILE)["items"]
            .as_array()
            .unwrap()
            .len(),
        1
    );
    let restored = server.remote_state().await;
    let key = super::meta::hist_entry_key(A);
    let at = restored.snapshot.history.times[&key];
    assert!(at > deleted.tombstones[0].at);
    assert_eq!(
        restored.snapshot.history.items[0].last_played_at,
        "1700000000000"
    );
    assert_eq!(restored.snapshot.history.items[0].count, 4);
    let mut later = deleted;
    later.tombstones[0].at = at + 1;
    let removed = super::merge::merge(&restored, &later);
    assert!(removed.snapshot.history.items.is_empty());
    assert!(!removed.snapshot.history.times.contains_key(&key));
}

#[test]
fn missing_or_exhausted_clock_rejects_invalid_date() {
    let mut meta = SyncMetaFile::default();
    assert!(meta.checked_tick_at(0).is_err());
    assert_eq!(meta.clock, 0);
    meta.clock = super::meta::MAX_VALID_TS_MS - 1;
    assert!(meta.checked_tick_at(now_millis_u64()).is_err());
    assert_eq!(meta.clock, super::meta::MAX_VALID_TS_MS - 1);
}

#[test]
fn out_of_range_wall_time_keeps_deletion_pending() {
    let mut meta = SyncMetaFile {
        clock: 1_790_000_000_000,
        last_synced_at: Some(1_790_000_000_000),
        ..Default::default()
    };
    let at = meta.checked_tick_at(super::meta::MAX_VALID_TS_MS).unwrap();
    let remote = one_favorite(A, "song".into(), 1_790_000_000_000);
    meta.record_tombstone(fav_entry_key(&remote.snapshot.favorites.items[0].key()), at);
    let local = SyncState {
        tombstones: meta.tombstones.clone(),
        ..Default::default()
    };
    let merged = super::merge::merge(&local, &remote);
    assert_eq!(
        (
            meta.has_pending_changes(),
            merged.snapshot.favorites.items.len()
        ),
        (true, 0)
    );
}

#[tokio::test]
async fn favorite_added_while_put_is_paused_is_uploaded_next_time() {
    let server = DavServer::start().await;
    let device = Arc::new(Device::new(&server));
    let now = now_millis_u64();
    device.write_snapshot(&SyncState::default(), now);
    let previous = device.sync().await.unwrap();
    device.toggle_favorite(A);
    let snapshot_clock = device.meta().clock;
    let gate = server.gate_put().await;
    let running = tokio::spawn({
        let device = device.clone();
        async move { device.sync().await }
    });
    gate.wait().await;
    assert!(device.sync().await.unwrap_err().contains("正在同步"));
    device.toggle_favorite(B);
    let after_edit = device.meta();
    assert_eq!(after_edit.last_synced_at, Some(previous.last_synced_at));
    assert!(after_edit.clock > snapshot_clock);
    timeout(WAIT, async {
        while now_millis_u64() <= after_edit.clock {
            tokio::time::sleep(Duration::from_millis(1)).await;
        }
    })
    .await
    .unwrap();
    gate.release.notify_one();
    let first = running.await.unwrap().unwrap();
    assert_eq!(first.last_synced_at, snapshot_clock);
    assert_eq!(device.meta().last_synced_at, Some(snapshot_clock));
    assert_eq!(device.meta().clock, after_edit.clock);
    assert_eq!(
        server.state.lock().await.puts[1].if_match.as_deref(),
        Some("\"rev-1\"")
    );
    assert_eq!(
        remote_bvids(&server.remote_state().await),
        expected_keys(&[A])
    );
    let second = device.sync().await.unwrap();
    assert!(second.uploaded);
    let remote = server.remote_state().await;
    assert_eq!(remote_bvids(&remote), expected_keys(&[A, B]));
    assert!(remote.tombstones.is_empty());
}

#[tokio::test]
async fn concurrent_clients_without_etag_eventually_converge() {
    let server = DavServer::start().await;
    server.state.lock().await.omit_etag = true;
    let a = Arc::new(Device::new(&server));
    let b = Arc::new(Device::new(&server));
    let now = now_millis_u64();
    a.write_snapshot(&SyncState::default(), now);
    a.sync().await.unwrap();
    b.sync().await.unwrap();
    a.toggle_favorite(A);
    b.toggle_favorite(B);
    server.state.lock().await.puts.clear();
    let a_gate = server.gate_put().await;
    let b_gate = server.gate_put().await;
    let a_round = tokio::spawn({
        let a = a.clone();
        async move { a.sync().await }
    });
    a_gate.wait().await;
    let b_round = tokio::spawn({
        let b = b.clone();
        async move { b.sync().await }
    });
    b_gate.wait().await;
    a_gate.release.notify_one();
    a_round.await.unwrap().unwrap();
    b_gate.release.notify_one();
    b_round.await.unwrap().unwrap();
    for request in &server.state.lock().await.puts {
        assert!(request.if_match.is_none() && request.if_none_match.is_none());
    }
    a.sync().await.unwrap();
    b.sync().await.unwrap();
    assert_eq!(
        remote_bvids(&server.remote_state().await),
        expected_keys(&[A, B])
    );
    for device in [&a, &b] {
        let mut favorites = device.favorites();
        favorites.sort();
        assert_eq!(favorites, expected_keys(&[A, B]));
    }
    b.toggle_favorite(B);
    assert!(b.sync().await.unwrap().uploaded);
    a.sync().await.unwrap();
    assert_eq!(a.favorites(), expected_keys(&[A]));
    assert_eq!(server.remote_state().await.tombstones.len(), 1);
}

#[tokio::test]
async fn missing_remote_file_is_recreated_without_inferring_deletions() {
    let server = DavServer::start().await;
    let device = Device::new(&server);
    let now = now_millis_u64();
    device.write_snapshot(&one_favorite(A, "A".to_owned(), now), now);
    device.sync().await.unwrap();
    server.state.lock().await.remote = None;
    let report = device.sync().await.unwrap();
    assert!(!report.downloaded && report.uploaded);
    assert_eq!(device.favorites(), expected_keys(&[A]));
    let remote = server.remote_state().await;
    assert_eq!(remote_bvids(&remote), expected_keys(&[A]));
    assert!(remote.tombstones.is_empty());
    assert_eq!(
        server.state.lock().await.puts[1].if_none_match.as_deref(),
        Some("*")
    );
}

#[tokio::test]
async fn long_offline_device_keeps_items_the_remote_lacks_without_a_tombstone() {
    let server = DavServer::start().await;
    let device = Device::new(&server);
    let day = 24 * 60 * 60 * 1000;
    let now = now_millis_u64();
    let added = now - 200 * day;
    device.write_snapshot(&one_favorite(A, "A".to_owned(), added), added);
    let mut meta = device.meta();
    meta.last_synced_at = Some(now - 181 * day);
    device.write_bytes(SYNC_META_FILE, &serde_json::to_vec(&meta).unwrap());
    server.state.lock().await.remote = Some(
        SyncBundle::encode(
            one_favorite(B, "B".to_owned(), now),
            "other-device",
            now,
            now,
        )
        .unwrap(),
    );
    assert!(device.sync().await.unwrap().downloaded);
    let mut favorites = device.favorites();
    favorites.sort();
    assert_eq!(favorites, expected_keys(&[A, B]));
    let remote = server.remote_state().await;
    assert_eq!(remote_bvids(&remote), expected_keys(&[A, B]));
    assert!(remote.tombstones.is_empty());
}

async fn wait_past_clock(device: &Device) {
    let clock = device.meta().clock;
    timeout(WAIT, async {
        while now_millis_u64() <= clock {
            tokio::time::sleep(Duration::from_millis(1)).await;
        }
    })
    .await
    .unwrap();
}

#[tokio::test]
async fn older_offline_additions_survive_a_newer_sync_from_another_device() {
    use crate::library::playlists::{
        add_to_playlist, create_playlist, delete_playlist, list_playlists, remove_from_playlist,
    };
    let track = |bvid: &str| TrackSnapshotInput {
        bvid: bvid.to_owned(),
        title: bvid.to_owned(),
        uploader: "test".to_owned(),
        music_metadata: None,
        thumbnail_url: String::new(),
        duration_seconds: 0,
    };
    let server = DavServer::start().await;
    let (a, b) = (Device::new(&server), Device::new(&server));
    let names = |device: &Device| {
        crate::storage::set_test_root(device.root.clone());
        let mut names: Vec<_> = list_playlists()
            .unwrap()
            .into_iter()
            .map(|playlist| (playlist.name, playlist.items.len()))
            .collect();
        names.sort();
        names
    };
    a.write_snapshot(&SyncState::default(), now_millis_u64());
    crate::storage::set_test_root(a.root.clone());
    let shared = create_playlist("共享".into()).unwrap()[0].id.clone();
    a.sync().await.unwrap();
    b.sync().await.unwrap();

    b.toggle_favorite(B);
    add_to_playlist(shared.clone(), track(B)).unwrap();
    let offline = create_playlist("离线新建".into()).unwrap()[1].id.clone();
    wait_past_clock(&b).await;
    a.toggle_favorite(A);
    a.sync().await.unwrap();
    for device in [&b, &a, &b] {
        device.sync().await.unwrap();
    }
    for device in [&a, &b] {
        let mut favorites = device.favorites();
        favorites.sort();
        assert_eq!(favorites, expected_keys(&[A, B]));
        assert_eq!(
            names(device),
            [("共享".to_owned(), 1), ("离线新建".to_owned(), 0)]
        );
    }

    // 真正的删除仍靠墓碑传播。
    a.toggle_favorite(B);
    remove_from_playlist(shared, B.into()).unwrap();
    delete_playlist(offline).unwrap();
    a.sync().await.unwrap();
    b.sync().await.unwrap();
    assert_eq!(b.favorites(), expected_keys(&[A]));
    assert_eq!(names(&b), [("共享".to_owned(), 0)]);
}

#[tokio::test]
async fn cloud_file_rebuilt_by_a_new_device_does_not_delete_existing_items() {
    let server = DavServer::start().await;
    let a = Device::new(&server);
    let now = now_millis_u64();
    a.write_snapshot(&one_favorite(A, "A".to_owned(), now), now);
    a.sync().await.unwrap();
    server.state.lock().await.remote = None;
    let c = Device::new(&server);
    c.write_snapshot(&one_favorite(B, "B".to_owned(), now), now);
    c.sync().await.unwrap();
    a.sync().await.unwrap();
    let mut favorites = a.favorites();
    favorites.sort();
    assert_eq!(favorites, expected_keys(&[A, B]));
}

#[tokio::test]
async fn thirty_equal_syncs_skip_every_put() {
    let server = DavServer::start().await;
    let device = Device::new(&server);
    let now = now_millis_u64();
    let state = one_favorite(A, "A".to_owned(), now);
    let merged = super::merge::merge(&state, &state);
    server.state.lock().await.remote =
        Some(SyncBundle::encode(merged, "different-device", now + 1, now + 2).unwrap());
    for _ in 0..30 {
        assert!(!device.sync().await.unwrap().uploaded);
    }
    let state = server.state.lock().await;
    assert_eq!(state.gets, 30);
    assert!(state.puts.is_empty());
}

#[tokio::test]
async fn first_sync_on_new_device_downloads_all_library_types() {
    let server = DavServer::start().await;
    let device = Device::new(&server);
    let now = now_millis_u64();
    let mut original = one_favorite(A, "track".to_owned(), now);
    original
        .snapshot
        .playlists
        .playlists
        .push(crate::library::playlists::Playlist {
            id: "playlist-1".to_owned(),
            name: "test list".to_owned(),
            created_at: now.to_string(),
            items: original.snapshot.favorites.items.clone(),
            linked_source: None,
            source: None,
        });
    original
        .snapshot
        .history
        .items
        .push(crate::library::history::PlayHistoryItem {
            bvid: A.to_owned(),
            title: "track".to_owned(),
            uploader: "test".to_owned(),
            music_metadata: None,
            thumbnail_url: String::new(),
            duration_seconds: 0,
            last_played_at: now.to_string(),
            count: 3,
            last_cid: Some(12),
            last_page: Some(2),
            last_part_name: None,
        });
    let original = super::merge::merge(&original, &original);
    let wire = SyncBundle::encode(original.clone(), "remote-device", now, now + 17).unwrap();
    let json: Value = serde_json::from_slice(&wire).unwrap();
    assert_eq!(json["format"], "bili-music-sync");
    assert_eq!(json["deviceId"], "remote-device");
    assert_eq!(json["generatedAt"], now);
    assert!(json.get("snapshot").is_none());
    server.state.lock().await.remote = Some(wire);
    let report = device.sync().await.unwrap();
    assert!(report.downloaded && !report.uploaded);
    assert_eq!(
        (report.favorites, report.playlists, report.history),
        (1, 1, 1)
    );
    assert_eq!(report.last_synced_at, now + 17);
    let disk = SyncState {
        snapshot: SyncSnapshot {
            favorites: serde_json::from_value(device.read(FAVORITES_FILE)).unwrap(),
            playlists: serde_json::from_value(device.read(PLAYLISTS_FILE)).unwrap(),
            history: serde_json::from_value(device.read(PLAY_HISTORY_FILE)).unwrap(),
        },
        tombstones: device.meta().tombstones,
    };
    assert!(states_equivalent(&original, &disk));
}

#[tokio::test]
async fn cloud_collection_upgrade_requires_valid_v1_backups() {
    let server = DavServer::start().await;
    let device = Device::new(&server);
    let now = now_millis_u64();
    let local = one_favorite(A, "local".to_owned(), now);
    device.write_snapshot(&local, now);
    let favorite_backup = "favorites.v1.bak.json";
    let playlist_backup = "playlists.v1.bak.json";
    let original = device.library_bytes();
    let track = local.snapshot.favorites.items[0].video().unwrap().clone();
    let collection = LibraryEntry::new_collection_at(
        LibraryCollection {
            collection_id: 7,
            anchor_bvid: A.to_owned(),
            title: "collection".to_owned(),
            thumbnail_url: String::new(),
            video_count: 1,
            added_at: now.to_string(),
            snapshot: CollectionSnapshot {
                fetched_at: now.to_string(),
                items: vec![track],
            },
            source_status: CollectionSourceStatus::Active,
        },
        now.to_string(),
    )
    .unwrap();
    let mut remote = SyncState::default();
    remote.snapshot.favorites.items.push(collection.clone());
    remote
        .snapshot
        .playlists
        .playlists
        .push(crate::library::playlists::Playlist {
            id: "remote-playlist".to_owned(),
            name: "collection playlist".to_owned(),
            created_at: now.to_string(),
            items: vec![collection],
            linked_source: None,
            source: None,
        });
    server.state.lock().await.remote =
        Some(SyncBundle::encode(remote, "remote", now, now).unwrap());

    device.write_bytes(favorite_backup, b"invalid backup");
    assert!(device.sync().await.unwrap_err().contains("v1 自动备份无效"));
    assert_eq!(device.library_bytes(), original);
    assert_eq!(device.read_bytes(favorite_backup), b"invalid backup");
    assert!(server.state.lock().await.puts.is_empty());
    crate::storage::remove_file(&lock_storage().unwrap(), device.root.join(favorite_backup))
        .unwrap();

    device.sync().await.unwrap();
    assert_eq!(device.read(FAVORITES_FILE)["version"], 2);
    assert_eq!(device.read(PLAYLISTS_FILE)["version"], 2);
    assert_eq!(device.read_bytes(favorite_backup), original[0]);
    assert_eq!(device.read_bytes(playlist_backup), original[1]);
}

#[tokio::test]
async fn put_412_retries_from_get_and_succeeds_in_round_two() {
    let server = DavServer::start().await;
    let device = Device::new(&server);
    server.state.lock().await.conflicts = 1;
    let report = device.sync().await.unwrap();
    assert!(report.uploaded);
    let state = server.state.lock().await;
    assert_eq!(state.gets, 2);
    assert_eq!(state.puts.len(), 2);
    assert_eq!(state.mkcols, ["/sync", "/sync"]);
    for put in &state.puts {
        assert_eq!(put.if_none_match.as_deref(), Some("*"));
        assert!(put.if_match.is_none());
    }
}

#[tokio::test]
async fn put_412_exhausts_three_rounds_without_advancing_the_cursor() {
    let server = DavServer::start().await;
    let device = Device::new(&server);
    device.sync().await.unwrap();
    device.toggle_favorite(A);
    let old = device.meta().last_synced_at;
    let cursor = device.cursor();
    {
        let mut state = server.state.lock().await;
        state.conflicts = 4;
        state.gets = 0;
        state.puts.clear();
    }
    assert!(device.sync().await.unwrap_err().contains("连续发生冲突"));
    let state = server.state.lock().await;
    assert_eq!(state.gets, 3);
    assert_eq!(state.puts.len(), 3);
    assert!(state
        .puts
        .iter()
        .all(|put| put.if_match.as_deref() == Some("\"rev-1\"")));
    assert_eq!(device.meta().last_synced_at, old);
    assert_eq!(device.cursor(), cursor);
}

#[tokio::test]
async fn journal_is_counted_once_across_interrupted_first_sync_and_restart() {
    use bili_playback::{pages::VideoPage, queue::Track, store};

    let server = DavServer::start().await;
    let desktop = Device::new(&server);
    desktop.toggle_favorite(A);
    desktop.sync().await.unwrap();
    let mobile = Device::new(&server);
    let now = now_millis_u64();
    let (mut service, _) = store::Service::open(&mobile.root, now).unwrap();
    service.record(
        store::Change::Played {
            track: Track {
                bvid: B.into(),
                ..Default::default()
            },
            page: VideoPage {
                page: 1,
                cid: 2,
                ..Default::default()
            },
        },
        now,
    );
    service.save(&mobile.root).unwrap();
    server.state.lock().await.disconnect_put = true;
    assert!(mobile.sync().await.is_err());
    assert_eq!(mobile.favorites(), expected_keys(&[A]));
    assert_eq!(mobile.meta().last_synced_at, None);
    assert_eq!(mobile.read(PLAY_HISTORY_FILE)["items"][0]["count"], 1);
    assert!(server
        .remote_state()
        .await
        .snapshot
        .history
        .items
        .is_empty());

    server.state.lock().await.disconnect_put = false;
    Scheduler::new(Clock::Real)
        .manual(&mobile.root, &mobile.credentials, &mobile.lock, &|_| {})
        .await
        .unwrap();
    assert_eq!(crate::playback_android::merge(&mobile.root).unwrap(), 0);
    desktop.sync().await.unwrap();
    assert_eq!(desktop.read(PLAY_HISTORY_FILE)["items"][0]["count"], 1);
    assert_eq!(desktop.favorites(), expected_keys(&[A]));
}

#[tokio::test]
async fn interrupted_upload_keeps_merged_local_data_and_previous_cursor() {
    let server = DavServer::start().await;
    let device = Device::new(&server);
    device.sync().await.unwrap();
    let old = device.meta().last_synced_at.unwrap();
    let cursor = device.cursor();
    device.toggle_favorite(A);
    {
        let mut state = server.state.lock().await;
        let remote = one_favorite(B, "B".to_owned(), old + 1);
        state.remote = Some(SyncBundle::encode(remote, "other-device", old + 1, old + 1).unwrap());
        state.revision += 1;
        state.disconnect_put = true;
    }
    assert!(device.sync().await.unwrap_err().contains("WebDAV 请求失败"));
    let mut favorites = device.favorites();
    favorites.sort();
    assert_eq!(favorites, expected_keys(&[A, B]));
    assert_eq!(device.meta().last_synced_at, Some(old));
    assert_eq!(device.cursor(), cursor);
    assert_eq!(device.view()["lastResult"], "error");
}

#[test]
fn production_url_validation_rejects_http_and_userinfo() {
    for url in [
        "http://127.0.0.1",
        "http://localhost",
        "http://[::1]",
        "ftp://host.test",
    ] {
        assert!(config::validate_webdav_url(url).is_err());
    }
    for url in [
        "https://user:synthetic-webdav-secret@host.test",
        "https://@host.test",
    ] {
        let error = config::validate_webdav_url(url).unwrap_err();
        assert!(error.contains("用户名或密码"));
        assert!(!error.contains(PASSWORD));
    }
    for url in ["http://127.0.0.1", "http://localhost", "http://[::1]"] {
        assert!(SyncTarget::loopback(url, DIRECTORY, USER).is_ok());
    }
    assert!(SyncTarget::loopback("http://host.test", DIRECTORY, USER).is_err());
    let url = config::validate_webdav_url("HTTPS://HOST.test:443/dav///").unwrap();
    assert_eq!(url.as_str(), "https://host.test/dav");
}

#[tokio::test]
async fn redirect_never_forwards_authorization_or_put_body() {
    let server = DavServer::start().await;
    let received = Arc::new(Mutex::new(Vec::new()));
    let receiver = axum::Router::new().fallback({
        let received = received.clone();
        move |request: Request| {
            let received = received.clone();
            async move {
                let (parts, body) = request.into_parts();
                let body = to_bytes(body, 1024).await.unwrap();
                received
                    .lock()
                    .await
                    .push((parts.method, parts.headers, body));
                StatusCode::OK
            }
        }
    });
    let (location, task) = serve(receiver).await;
    server.state.lock().await.redirect = Some(location);
    let client = server.client();
    let error = client
        .put(b"private library".to_vec(), PutCondition::IfNoneMatch)
        .await
        .err()
        .unwrap();
    for error in [
        error,
        client.get().await.err().unwrap(),
        client.probe().await.err().unwrap(),
    ] {
        let error = error.to_string();
        assert!(error.contains("重定向") && error.contains("307"));
        assert!(!error.contains(PASSWORD) && !error.contains("private library"));
    }
    task.abort();
    assert!(received.lock().await.is_empty());
}

#[tokio::test]
async fn get_and_propfind_reject_both_advertised_and_streamed_oversize_bodies() {
    let server = DavServer::start().await;
    let client = server.client();
    for with_length in [true, false] {
        server.state.lock().await.oversize = Some((Method::GET.as_str(), with_length));
        let error = timeout(WAIT, client.get()).await.unwrap().err().unwrap();
        let error = error.to_string();
        assert!(error.contains("超过 8 MB"));
        server.state.lock().await.oversize = Some(("PROPFIND", with_length));
        let error = timeout(WAIT, client.probe()).await.unwrap().err().unwrap();
        let error = error.to_string();
        assert!(error.contains("超过 8 MB"));
    }
}

#[tokio::test]
async fn failed_config_commit_preserves_previous_and_missing_credentials() {
    let server = DavServer::start().await;
    let device = Device::new(&server);
    let before = device.read_bytes(SYNC_CONFIG_FILE);
    std::fs::create_dir(device.root.join(".staged-commit.manifest.tmp")).unwrap();
    for user in [USER, "other-user"] {
        let target = SyncTarget::loopback(&server.url, "new-directory", user).unwrap();
        let key = target.keyring_account();
        let original = device.credentials.get_password(&key).unwrap();
        assert!(device.save(target, Some("replacement")).is_err());
        assert_eq!(device.read_bytes(SYNC_CONFIG_FILE), before);
        assert!(device.credentials.get_password(&key).unwrap() == original);
    }
}

#[cfg(windows)]
#[tokio::test]
async fn password_follows_rollback_or_pending_config_when_the_file_is_busy() {
    let server = DavServer::start().await;
    let device = Device::new(&server);
    let path = device.root.join(SYNC_CONFIG_FILE);
    let permissions = std::fs::metadata(&path).unwrap().permissions();
    let mut readonly = permissions.clone();
    readonly.set_readonly(true);
    std::fs::set_permissions(&path, readonly).unwrap();
    let key = server.target().keyring_account();
    let save = || {
        device
            .save(
                SyncTarget::loopback(&server.url, "different", USER).unwrap(),
                Some("replacement"),
            )
            .unwrap_err()
    };
    assert!(save().contains("已回滚"));
    assert!(device.credentials.get_password(&key).unwrap().as_deref() == Some(PASSWORD));
    let blocked = device.root.join(".staged-rollback.tmp");
    std::fs::create_dir(&blocked).unwrap();
    assert!(save().contains("稍后会自动完成"));
    std::fs::set_permissions(path, permissions).unwrap();
    std::fs::remove_dir(blocked).unwrap();
    crate::storage::recover_staged_commit(&lock_storage().unwrap(), &device.root).unwrap();
    assert_eq!(device.view()["remoteDir"], "different");
    assert!(device.credentials.get_password(&key).unwrap().as_deref() == Some("replacement"));
}

#[tokio::test]
async fn changing_address_or_username_requires_password_and_switch_resets_cursor() {
    let server = DavServer::start().await;
    let new_server = DavServer::start().await;
    let device = Device::new(&server);
    device.sync().await.unwrap();
    let device_id = device.view()["deviceId"].clone();
    let old = device.meta().last_synced_at;
    let cursor = device.cursor();
    let same_host_new_path =
        SyncTarget::loopback(&format!("{}/new", server.url), DIRECTORY, USER).unwrap();
    assert!(device
        .save(same_host_new_path, None)
        .unwrap_err()
        .contains("请重新输入密码"));
    let different_user = SyncTarget::loopback(&server.url, DIRECTORY, "other-user").unwrap();
    assert!(device
        .save(different_user, Some(" "))
        .unwrap_err()
        .contains("请重新输入密码"));
    assert!(device
        .save(new_server.target(), None)
        .unwrap_err()
        .contains("请重新输入密码"));
    assert_eq!(device.meta().last_synced_at, old);
    assert_eq!(device.cursor(), cursor);
    let draft = SyncTarget::loopback(&server.url, "different-dir", USER).unwrap();
    let error = super::test_connection_at(
        &device.root,
        &device.credentials,
        draft,
        None,
        &device.scheduler.budget,
    )
    .await
    .unwrap_err();
    assert!(error.contains("请重新输入密码"));
    let switched = device.save(new_server.target(), Some(PASSWORD)).unwrap();
    assert_eq!(switched["deviceId"], device_id);
    assert_eq!(switched["lastResult"], "idle");
    assert!(switched["lastSyncedAt"].is_null());
    assert_eq!(switched["lastError"], "");
    assert_eq!(device.meta().last_synced_at, None);
    assert_eq!(device.cursor(), [Value::Null, Value::Null, Value::Null]);
}

#[tokio::test]
async fn changing_config_while_put_is_paused_leaves_new_config_untouched() {
    let server = DavServer::start().await;
    let next = DavServer::start().await;
    let device = Arc::new(Device::new(&server));
    let gate = server.gate_put().await;
    let task = tokio::spawn({
        let device = device.clone();
        async move { device.sync().await }
    });
    gate.wait().await;
    let saved = device.save(next.target(), Some(PASSWORD)).unwrap();
    let cursor = device.cursor();
    gate.release.notify_one();
    assert!(task.await.unwrap().unwrap().uploaded);
    assert_eq!(device.view(), saved);
    assert_eq!(device.cursor(), cursor);
    assert!(device.meta().last_synced_at.is_none());
}

#[tokio::test]
async fn corrupt_config_is_reported_and_never_overwritten() {
    let server = DavServer::start().await;
    let device = Device::new(&server);
    let damaged = format!("{{\"unexpected\":\"{PASSWORD}\"");
    device.write_bytes(SYNC_CONFIG_FILE, damaged.as_bytes());
    for error in [
        config::get_config(&device.root, &device.credentials)
            .err()
            .unwrap(),
        device.save(server.target(), Some(PASSWORD)).unwrap_err(),
        device.sync().await.unwrap_err(),
        config::clear_credentials(&device.root, &device.credentials)
            .err()
            .unwrap(),
    ] {
        assert!(error.contains("配置损坏"));
        assert!(!error.contains(PASSWORD));
    }
    assert_eq!(device.read_bytes(SYNC_CONFIG_FILE), damaged.as_bytes());
}

#[tokio::test]
async fn unknown_format_or_version_cannot_change_local_library() {
    let server = DavServer::start().await;
    let device = Device::new(&server);
    let now = now_millis_u64();
    let state = one_favorite(A, "local".to_owned(), now);
    device.write_snapshot(&state, now);
    let original = device.library_bytes();
    for (key, value) in [("format", json!("different-format")), ("version", json!(2))] {
        let remote = one_favorite(B, "remote".to_owned(), now);
        let bytes = SyncBundle::encode(remote, "remote", now, now).unwrap();
        let mut wire: Value = serde_json::from_slice(&bytes).unwrap();
        wire[key] = value;
        server.state.lock().await.remote = Some(serde_json::to_vec(&wire).unwrap());
        assert!(device
            .sync()
            .await
            .unwrap_err()
            .contains("格式或版本不受支持"));
        assert_eq!(device.library_bytes(), original);
    }
    assert!(server.state.lock().await.puts.is_empty());
}

#[tokio::test]
async fn backup_config_and_error_messages_exclude_credentials() {
    let server = DavServer::start().await;
    let device = Device::new(&server);
    device.sync().await.unwrap();
    server.state.lock().await.reject = true;
    let error = device.sync().await.unwrap_err();
    assert!(error.contains("401"));
    assert!(!error.contains(PASSWORD));
    assert_eq!(device.view()["lastError"], error);
    let config = device.read(SYNC_CONFIG_FILE);
    assert!(config.get("password").is_none());
    assert!(!config.to_string().contains(PASSWORD));
    for suffix in [".tmp", ".bak", ".obscure-copy", ".stage-bak"] {
        device.write_bytes(&format!("{SYNC_CONFIG_FILE}{suffix}"), PASSWORD.as_bytes());
    }
    let zip =
        crate::library::backup::export_data_at(&device.root, Cursor::new(Vec::new())).unwrap();
    let mut archive = zip::ZipArchive::new(zip).unwrap();
    assert!(archive.file_names().any(|name| name == FAVORITES_FILE));
    for index in 0..archive.len() {
        let mut file = archive.by_index(index).unwrap();
        assert!(!file.name().starts_with(SYNC_CONFIG_FILE));
        let mut bytes = String::new();
        file.read_to_string(&mut bytes).unwrap();
        assert!(!bytes.contains(PASSWORD));
    }
}

#[tokio::test]
async fn credential_store_round_trip_and_clear_removes_connection_password() {
    let server = DavServer::start().await;
    let device = Device::new(&server);
    let account = server.target().keyring_account();
    assert_eq!(
        device
            .credentials
            .get_password(&account)
            .unwrap()
            .as_deref(),
        Some(PASSWORD)
    );
    device
        .credentials
        .set_password("another-account", "another-secret")
        .unwrap();
    assert_eq!(
        device
            .credentials
            .get_password("another-account")
            .unwrap()
            .as_deref(),
        Some("another-secret")
    );
    assert!(
        super::test_connection_at(
            &device.root,
            &device.credentials,
            server.target(),
            None,
            &device.scheduler.budget
        )
        .await
        .unwrap()
        .ok
    );
    let cleared = config::clear_credentials(&device.root, &device.credentials).unwrap();
    assert_eq!(serde_json::to_value(cleared).unwrap()["hasPassword"], false);
    assert!(!device.root.join(SYNC_CONFIG_FILE).exists());
    assert!(device.credentials.get_password(&account).unwrap().is_none());
    assert!(device
        .credentials
        .get_password("another-account")
        .unwrap()
        .is_some());
    let error = super::test_connection_at(
        &device.root,
        &device.credentials,
        server.target(),
        None,
        &device.scheduler.budget,
    )
    .await
    .unwrap_err();
    assert!(error.contains("请重新输入密码"));
    assert!(device.sync().await.unwrap_err().contains("重新输入密码"));
}

#[tokio::test]
async fn propfind_reads_default_namespace_and_mixed_case_properties() {
    let server = DavServer::start().await;
    let metadata = server.client().probe_directory().await.unwrap().unwrap();
    assert_eq!(metadata.etag.as_deref(), Some("\"probe-tag\""));
    assert_eq!(metadata.last_modified.as_deref(), Some(LAST_CHANGE));
    assert_eq!(metadata.size, Some(123));
}

#[tokio::test]
async fn upload_over_eight_megabytes_is_rejected_before_sending_a_put() {
    let server = DavServer::start().await;
    let device = Device::new(&server);
    let now = now_millis_u64();
    let state = one_favorite(A, "x".repeat(MAX_SYNC_BODY_BYTES), now);
    device.write_snapshot(&state, now);
    assert!(device
        .sync()
        .await
        .unwrap_err()
        .contains("同步文件超过 8 MB"));
    let state = server.state.lock().await;
    assert!(state.puts.is_empty() && state.mkcols.is_empty());
    assert_eq!(device.favorites(), expected_keys(&[A]));
    assert!(device.meta().last_synced_at.is_none());
}

#[tokio::test]
async fn test_connection_creates_missing_remote_directory() {
    let server = DavServer::start().await;
    server.state.lock().await.propfind_not_found = true;
    let device = Device::new(&server);
    let result = super::test_connection_at(
        &device.root,
        &device.credentials,
        server.target(),
        None,
        &device.scheduler.budget,
    )
    .await
    .unwrap();
    assert!(result.ok);
    assert!(result.message.contains("已创建远端目录"));
    assert_eq!(
        server.state.lock().await.mkcols,
        vec![format!("/{DIRECTORY}")]
    );
}

#[tokio::test]
async fn new_password_can_be_saved_when_the_old_one_is_unreadable() {
    struct WriteOnly<'a>(&'a MemoryCredentialStore);
    impl CredentialStore for WriteOnly<'_> {
        fn get_password(&self, _: &str) -> Result<Option<String>, String> {
            Err("密码暂时无法读取".into())
        }
        fn set_password(&self, account: &str, password: &str) -> Result<(), String> {
            self.0.set_password(account, password)
        }
        fn delete_password(&self, _: &str) -> Result<(), String> {
            panic!("旧值未知，不能删除凭据")
        }
    }
    let server = DavServer::start().await;
    let device = Device::new(&server);
    let save = |password| {
        config::save_config(
            &device.root,
            &WriteOnly(&device.credentials),
            server.target(),
            Some(password),
            None,
            None,
        )
    };
    assert!(save("replacement").unwrap().configured);
    let key = server.target().keyring_account();
    assert!(device.credentials.get_password(&key).unwrap().as_deref() == Some("replacement"));
    std::fs::create_dir(device.root.join(".staged-commit.manifest.tmp")).unwrap();
    assert!(save("another").err().unwrap().contains("请重新输入密码"));
}

#[tokio::test]
async fn unreadable_password_keeps_config_and_never_changes_credentials() {
    struct Locked;
    impl CredentialStore for Locked {
        fn get_password(&self, _: &str) -> Result<Option<String>, String> {
            Err("密码暂时无法读取".into())
        }
        fn set_password(&self, _: &str, _: &str) -> Result<(), String> {
            panic!("不可覆盖密码")
        }
        fn delete_password(&self, _: &str) -> Result<(), String> {
            panic!("不可删除密码")
        }
    }
    let server = DavServer::start().await;
    let device = Device::new(&server);
    let before = device.read_bytes(SYNC_CONFIG_FILE);
    assert!(config::get_config(&device.root, &Locked).is_err());
    assert!(config::save_config(&device.root, &Locked, server.target(), None, None, None).is_err());
    assert!(device
        .scheduler
        .manual(&device.root, &Locked, &device.lock, &|_| panic!(
            "不可发布未启用状态"
        ))
        .await
        .is_err());
    assert_eq!(device.read_bytes(SYNC_CONFIG_FILE), before);
    assert_eq!(device.view()["configured"], true);
}
