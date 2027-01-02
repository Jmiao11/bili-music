use super::*;
use crate::library::sync::scheduler::{
    should_sync_before_exit, ExitCoordinator, SyncStatusEvent, EXIT_SYNC_TIMEOUT,
};
use std::cell::{Cell, RefCell};
use std::future::{pending, Future};
use std::pin::pin;
use std::task::{Context, Waker};

struct ScheduledDevice {
    device: Device,
    clock: Clock,
    events: RefCell<Vec<Value>>,
}

impl ScheduledDevice {
    fn new(server: &DavServer) -> Self {
        let clock = Clock::manual();
        Self {
            device: Device::with_clock(server, clock.clone()),
            clock,
            events: RefCell::default(),
        }
    }

    fn record(&self, event: SyncStatusEvent) {
        self.events
            .borrow_mut()
            .push(serde_json::to_value(event).unwrap());
    }

    async fn tick(&self, seconds: u64) -> bool {
        self.clock.advance(Duration::from_secs(seconds));
        let device = &self.device;
        device
            .scheduler
            .tick(&device.root, &device.credentials, &device.lock, &|event| {
                self.record(event);
            })
            .await
    }

    fn status(&self) -> Value {
        let device = &self.device;
        serde_json::to_value(
            device
                .scheduler
                .view(&device.root, &device.credentials)
                .unwrap(),
        )
        .unwrap()
    }

    fn toggle(&self, bvid: &str) {
        self.device.toggle_favorite(bvid);
        self.device.scheduler.library_dirty();
    }

    fn settings(&self, auto: bool, minutes: u32) -> Result<config::SyncConfigView, String> {
        let device = &self.device;
        device.scheduler.configure(
            || config::set_auto_settings(&device.root, &device.credentials, auto, minutes),
            false,
            &|event| self.record(event),
        )
    }
}

#[tokio::test]
async fn mobile_sync_runs_once_on_open_and_on_edits_only_while_active() {
    let server = DavServer::start().await;
    let uploader = Device::new(&server);
    uploader.toggle_favorite(A);
    uploader.sync().await.unwrap();
    let device = ScheduledDevice::new(&server);
    let scheduler = &device.device.scheduler;
    scheduler.set_foreground(true);
    assert!(!device.tick(0).await);
    assert!(device.tick(15).await);
    assert_eq!(device.device.favorites(), expected_keys(&[A]));
    assert_eq!(server.state.lock().await.puts.len(), 1);
    assert_eq!(device.status()["nextCheckAt"], Value::Null);
    assert!(!device.tick(3600).await);
    device.toggle(B);
    assert!(!device.tick(29).await);
    assert!(device.tick(1).await);
    scheduler.set_foreground(false);
    device.toggle(B);
    assert!(!device.tick(60).await);
    assert_eq!(server.state.lock().await.puts.len(), 2);
    scheduler.set_foreground(true);
    assert!(device.tick(0).await);
    assert_eq!(server.state.lock().await.puts.len(), 3);
    assert!(!device.tick(3600).await);
}

#[tokio::test]
async fn debounce_waits_thirty_seconds_after_the_last_library_edit() {
    let server = DavServer::start().await;
    let device = ScheduledDevice::new(&server);
    device.device.sync().await.unwrap();
    assert!(device.tick(15).await);
    let initial_requests = server.state.lock().await.requests;
    device.toggle(A);
    assert!(!device.tick(10).await);
    device.toggle(B);
    assert!(!device.tick(10).await);
    device.toggle(A);
    assert!(!device.tick(29).await);
    assert_eq!(server.state.lock().await.requests, initial_requests);
    assert_eq!(device.status()["status"], "dirty");
    assert!(device.tick(1).await);
    assert!(!device.tick(30).await);
    let state = server.state.lock().await;
    assert_eq!(state.requests, initial_requests + 2);
    assert_eq!(state.puts.len(), 2);
    assert_eq!(state.file_probes, 1);
    assert_eq!(device.status()["hasPendingChanges"], false);
    assert!(device
        .events
        .borrow()
        .iter()
        .all(|event| event["libraryUpdated"] == false));
}

#[tokio::test]
async fn unlocking_credentials_resumes_remote_checks_without_local_edits() {
    use std::sync::atomic::{AtomicBool, Ordering};

    struct LockedOnce(AtomicBool);
    impl CredentialStore for LockedOnce {
        fn get_password(&self, _: &str) -> Result<Option<String>, String> {
            if self.0.swap(false, Ordering::Relaxed) {
                return Err("尚未授权".into());
            }
            Ok(Some(PASSWORD.into()))
        }
        fn set_password(&self, _: &str, _: &str) -> Result<(), String> {
            panic!("不能改写凭据")
        }
        fn delete_password(&self, _: &str) -> Result<(), String> {
            panic!("不能删除凭据")
        }
    }

    let server = DavServer::start().await;
    let device = ScheduledDevice::new(&server);
    let d = &device.device;
    let credentials = LockedOnce(AtomicBool::new(true));
    let updated = Notify::new();
    let mut run = pin!(d.scheduler.run(&d.root, &credentials, &d.lock, |event| {
        if event.library_updated {
            updated.notify_one();
        }
    }));
    assert!(run
        .as_mut()
        .poll(&mut Context::from_waker(Waker::noop()))
        .is_pending());
    assert!(!credentials.0.load(Ordering::Relaxed));

    // 重新打开设置，随后只在另一台设备上操作。
    assert!(d.scheduler.view(&d.root, &credentials).unwrap().configured);
    let uploader = Device::new(&server);
    uploader.toggle_favorite(A);
    uploader.sync().await.unwrap();
    device.clock.advance(Duration::from_secs(600));
    tokio::select! {
        _ = &mut run => panic!("自动同步意外停止"),
        result = timeout(WAIT, updated.notified()) => result.unwrap(),
    }
    assert_eq!(d.favorites(), expected_keys(&[A]));
    assert_eq!(server.state.lock().await.puts.len(), 1);
}

#[tokio::test]
async fn unchanged_remote_check_spends_one_propfind_and_uses_the_selected_interval() {
    let server = DavServer::start().await;
    let device = ScheduledDevice::new(&server);
    device.device.sync().await.unwrap();
    assert!(device.tick(15).await);
    device.settings(true, 5).unwrap();
    let before = server.state.lock().await.requests;
    assert!(!device.tick(299).await);
    assert!(device.tick(1).await);
    let state = server.state.lock().await;
    assert_eq!(state.requests, before + 1);
    assert_eq!(state.file_probes, 2);
    assert!(device.status()["nextCheckAt"].is_u64());
    assert_eq!(device.status()["status"], "synced");
}

#[tokio::test]
async fn empty_cursor_downloads_and_emits_a_library_update_only_for_changed_content() {
    let server = DavServer::start().await;
    let uploader = Device::new(&server);
    uploader.toggle_favorite(A);
    uploader.sync().await.unwrap();
    let device = ScheduledDevice::new(&server);
    assert!(device.tick(15).await);
    assert_eq!(
        device.device.favorites(),
        [format!("video:{}", A.to_ascii_lowercase())]
    );
    assert_eq!(server.state.lock().await.file_probes, 1);
    assert_eq!(server.state.lock().await.gets, 2);
    assert!(device.tick(600).await);
    let events = device.events.borrow();
    let changed: Vec<_> = events
        .iter()
        .filter(|event| event["libraryUpdated"] == true)
        .collect();
    assert_eq!(changed.len(), 1);
    assert_eq!(changed[0]["view"]["status"], "synced");
    assert_eq!(server.state.lock().await.gets, 2);
}

#[tokio::test]
async fn manual_sync_notifies_once_if_upload_fails_after_merge() {
    let server = DavServer::start().await;
    let uploader = Device::new(&server);
    uploader.toggle_favorite(A);
    uploader.sync().await.unwrap();
    let scheduled = ScheduledDevice::new(&server);
    scheduled.toggle(B);
    let device = &scheduled.device;
    let record = |event| scheduled.record(event);
    for disconnect in [true, false] {
        server.state.lock().await.disconnect_put = disconnect;
        let result = device
            .scheduler
            .manual(&device.root, &device.credentials, &device.lock, &record)
            .await;
        assert_eq!(result.is_err(), disconnect);
        assert_eq!(device.favorites().len(), 2);
        assert_eq!(
            scheduled
                .events
                .borrow()
                .iter()
                .filter(|e| e["libraryUpdated"] == true)
                .count(),
            1
        );
    }
}

#[tokio::test]
async fn startup_checks_at_fifteen_seconds_and_uploads_pending_changes_from_previous_session() {
    let server = DavServer::start().await;
    let device = ScheduledDevice::new(&server);
    device.device.toggle_favorite(A);
    assert!(!device.tick(14).await);
    assert_eq!(server.state.lock().await.requests, 0);
    assert!(device.tick(1).await);
    assert!(!device.tick(1).await);
    let state = server.state.lock().await;
    assert_eq!(state.file_probes, 1);
    assert_eq!(state.puts.len(), 1);
    assert_eq!(device.status()["hasPendingChanges"], false);
}

#[tokio::test]
async fn missing_remote_file_is_recreated_when_local_data_exists() {
    let server = DavServer::start().await;
    let device = ScheduledDevice::new(&server);
    device.device.toggle_favorite(A);
    device.device.sync().await.unwrap();
    server.state.lock().await.remote = None;
    assert_eq!(device.status()["hasPendingChanges"], false);
    assert!(device.tick(15).await);
    assert!(server.state.lock().await.remote.is_some());
    assert_eq!(
        server.remote_state().await.snapshot.favorites.items.len(),
        1
    );
}

#[tokio::test]
async fn request_failure_backoff_reaches_thirty_minutes_and_success_resets_it() {
    let server = DavServer::start().await;
    let device = ScheduledDevice::new(&server);
    device.device.sync().await.unwrap();
    server.state.lock().await.probe_error = Some(StatusCode::SERVICE_UNAVAILABLE);
    assert!(device.tick(15).await);
    let initial = server.state.lock().await.file_probes;
    for (index, minutes) in [1, 2, 4, 8, 16, 30, 30].into_iter().enumerate() {
        assert_eq!(device.status()["status"], "error");
        assert!(!device.tick(minutes * 60 - 1).await);
        assert_eq!(server.state.lock().await.file_probes, initial + index);
        assert!(device.tick(1).await);
    }
    server.state.lock().await.probe_error = None;
    assert!(device.tick(30 * 60).await);
    assert_eq!(device.status()["status"], "synced");
    assert_eq!(device.status()["lastError"], "");
    server.state.lock().await.probe_error = Some(StatusCode::BAD_GATEWAY);
    assert!(device.tick(600).await);
    assert!(!device.tick(59).await);
    assert!(device.tick(1).await);
}

#[tokio::test]
async fn disconnected_requests_make_only_five_attempts_in_thirty_minutes() {
    let server = DavServer::start().await;
    let device = ScheduledDevice::new(&server);
    server.state.lock().await.disconnect_probe = true;
    assert!(device.tick(15).await);
    let text = device.status()["lastError"].as_str().unwrap().to_owned();
    assert!(text.contains("请检查连接"));
    for minutes in [1, 2, 4, 8] {
        assert!(!device.tick(minutes * 60 - 1).await);
        assert!(device.tick(1).await);
    }
    assert!(!device.tick(15 * 60 - 1).await);
    assert_eq!(server.state.lock().await.requests, 5);
    assert_eq!(device.device.scheduler.budget.request_count(), 5);
}

#[tokio::test]
async fn http_401_pauses_automatic_sync_until_configuration_is_saved() {
    let server = DavServer::start().await;
    let device = ScheduledDevice::new(&server);
    server.state.lock().await.reject = true;
    assert!(device.tick(15).await);
    assert_eq!(device.status()["status"], "paused_auth");
    assert_eq!(
        device.status()["lastError"],
        "账号或密码错误，自动同步已暂停"
    );
    assert!(device.status()["nextCheckAt"].is_null());
    assert!(!device.tick(30 * 60).await);
    assert_eq!(server.state.lock().await.requests, 1);
    server.state.lock().await.reject = false;
    let d = &device.device;
    d.scheduler
        .configure(
            || {
                config::save_config(
                    &d.root,
                    &d.credentials,
                    server.target(),
                    Some(PASSWORD),
                    None,
                    None,
                )
            },
            true,
            &|event| device.record(event),
        )
        .unwrap();
    assert_ne!(device.status()["status"], "paused_auth");
    assert!(device.tick(15).await);
    assert_eq!(device.status()["status"], "synced");
}

#[tokio::test]
async fn http_401_during_a_debounced_sync_pauses_with_the_same_status() {
    let server = DavServer::start().await;
    let device = ScheduledDevice::new(&server);
    device.device.sync().await.unwrap();
    assert!(device.tick(15).await);
    device.toggle(A);
    server.state.lock().await.reject = true;
    let before = server.state.lock().await.requests;
    assert!(device.tick(30).await);
    assert_eq!(device.status()["status"], "paused_auth");
    assert_eq!(
        device.status()["lastError"],
        "账号或密码错误，自动同步已暂停"
    );
    assert_eq!(device.status()["hasPendingChanges"], true);
    assert_eq!(server.state.lock().await.requests, before + 1);
    assert!(!device.tick(5 * 60).await);
}

#[tokio::test]
async fn http_403_pauses_sync_and_only_a_successful_manual_sync_resumes_it() {
    let server = DavServer::start().await;
    let device = ScheduledDevice::new(&server);
    server.state.lock().await.probe_error = Some(StatusCode::FORBIDDEN);
    assert!(device.tick(15).await);
    assert_eq!(device.status()["status"], "paused_auth");
    server.state.lock().await.reject = true;
    assert!(device.device.sync().await.unwrap_err().contains("401"));
    assert_eq!(device.status()["status"], "paused_auth");
    {
        let mut state = server.state.lock().await;
        state.reject = false;
        state.probe_error = None;
    }
    device.device.sync().await.unwrap();
    assert_eq!(device.status()["status"], "synced");
    assert!(device.status()["nextCheckAt"].is_u64());
    assert!(device.tick(600).await);
}

#[tokio::test]
async fn settings_update_clears_auth_pause_and_disabled_automation_stays_idle() {
    let server = DavServer::start().await;
    let device = ScheduledDevice::new(&server);
    server.state.lock().await.reject = true;
    assert!(device.tick(15).await);
    assert_eq!(device.status()["status"], "paused_auth");
    device.settings(false, 30).unwrap();
    assert_ne!(device.status()["status"], "paused_auth");
    assert!(device.status()["nextCheckAt"].is_null());
    device.toggle(A);
    assert!(!device.tick(60 * 60).await);
    assert_eq!(server.state.lock().await.requests, 1);
    server.state.lock().await.reject = false;
    device.settings(true, 30).unwrap();
    assert!(device.tick(15).await);
    assert_eq!(device.status()["status"], "synced");
}

#[tokio::test]
async fn real_requests_fill_budget_manual_sync_can_exceed_it_and_scheduler_resumes() {
    let server = DavServer::start().await;
    let device = ScheduledDevice::new(&server);
    device.device.toggle_favorite(A);
    let budget = &device.device.scheduler.budget;
    let client = server.client().with_budget(budget, false);
    for _ in 0..59 {
        client.probe_directory().await.unwrap();
    }
    assert!(device.tick(15).await);
    assert_eq!(server.state.lock().await.requests, 60);
    assert_eq!(server.state.lock().await.gets, 0);
    assert!(device.status()["nextCheckAt"].is_null());
    assert!(device.device.sync().await.unwrap().uploaded);
    assert_eq!(server.state.lock().await.requests, 63);
    assert_eq!(budget.request_count(), 63);
    assert!(!device.tick(30 * 60 - 16).await);
    assert!(device.status()["nextCheckAt"].is_null());
    assert!(device.tick(1).await);
    assert_eq!(server.state.lock().await.requests, 64);
    assert_eq!(budget.request_count(), 5);
    assert!(device.status()["nextCheckAt"].is_u64());
}

#[tokio::test]
async fn mobile_edits_during_a_slow_manual_upload_are_not_forgotten() {
    let server = DavServer::start().await;
    let device = ScheduledDevice::new(&server);
    device.device.scheduler.set_foreground(true);
    check_slow_upload(&device, &server).await;
    assert!(!device.tick(3600).await);
    let server = DavServer::start().await;
    check_slow_upload(&ScheduledDevice::new(&server), &server).await;
}

async fn check_slow_upload(device: &ScheduledDevice, server: &DavServer) {
    device.toggle(A);
    let gate = server.gate_put().await;
    let started = async {
        gate.arrived.notified().await;
        device.toggle(B);
        assert!(!device.tick(30).await);
        gate.release.notify_one();
    };
    let (result, ()) = tokio::join!(device.device.sync(), started);
    assert!(result.unwrap().uploaded);
    assert!(device.tick(0).await);
    assert_eq!(
        server.remote_state().await.snapshot.favorites.items.len(),
        2
    );
}

#[tokio::test]
async fn automatic_check_skips_the_round_while_manual_sync_holds_the_lock() {
    let server = DavServer::start().await;
    let device = ScheduledDevice::new(&server);
    let gate = server.gate_put().await;
    let started = async {
        gate.arrived.notified().await;
        assert!(device.tick(15).await);
        assert_eq!(server.state.lock().await.file_probes, 0);
        gate.release.notify_one();
    };
    let (result, ()) = tokio::join!(device.device.sync(), started);
    assert!(result.unwrap().uploaded);
    assert!(!device.tick(1).await);
    assert_eq!(server.state.lock().await.file_probes, 0);
}

#[derive(Default)]
struct CloseHarness {
    exit: ExitCoordinator,
    prevented: Cell<usize>,
    notices: RefCell<Vec<bool>>,
    closed: Cell<usize>,
}

impl CloseHarness {
    fn request(&self, eligible: impl FnOnce() -> bool) -> bool {
        self.exit.request_close(
            eligible,
            || self.prevented.set(self.prevented.get() + 1),
            &|active| self.notices.borrow_mut().push(active),
        )
    }

    async fn finish(
        &self,
        clock: &Clock,
        sync: impl Future<Output = Result<(), String>> + Send + 'static,
    ) {
        self.exit
            .finish(
                clock.clone(),
                clock.now() + EXIT_SYNC_TIMEOUT,
                sync,
                |active| self.notices.borrow_mut().push(active),
                || self.closed.set(self.closed.get() + 1),
            )
            .await;
    }
}

#[tokio::test]
async fn exit_waits_at_most_ten_seconds_with_pending_changes() {
    let server = DavServer::start().await;
    let device = ScheduledDevice::new(&server);
    device.toggle(A);
    let d = &device.device;
    let harness = CloseHarness::default();
    assert!(harness
        .request(|| should_sync_before_exit(&d.scheduler.view(&d.root, &d.credentials).unwrap())));
    let mut future = pin!(harness.finish(&device.clock, pending()));
    let mut context = Context::from_waker(Waker::noop());
    assert!(future.as_mut().poll(&mut context).is_pending());
    device.clock.advance(Duration::from_millis(9_999));
    assert!(future.as_mut().poll(&mut context).is_pending());
    assert_eq!(harness.notices.borrow().as_slice(), &[true]);
    assert_eq!(harness.closed.get(), 0);
    device.clock.advance(Duration::from_millis(1));
    assert!(future.as_mut().poll(&mut context).is_ready());
    assert_eq!(harness.notices.borrow().as_slice(), &[true, false]);
    assert_eq!(harness.closed.get(), 1);
    assert!(!harness.request(|| panic!("an allowed close must not read configuration")));
}

#[tokio::test]
async fn second_close_releases_the_window_without_advancing_the_clock() {
    let harness = CloseHarness::default();
    let clock = Clock::manual();
    assert!(harness.request(|| true));
    let mut future = pin!(harness.finish(&clock, pending()));
    let mut context = Context::from_waker(Waker::noop());
    assert!(future.as_mut().poll(&mut context).is_pending());
    assert!(!harness.request(|| panic!("a second close must not read configuration")));
    assert_eq!(harness.notices.borrow().as_slice(), &[true, false]);
    assert_eq!(harness.prevented.get(), 1);
    assert!(future.as_mut().poll(&mut context).is_ready());
    assert_eq!(harness.closed.get(), 0);
}

#[tokio::test]
async fn exit_closes_after_upload_or_webdav_failure() {
    for reject in [false, true] {
        let server = DavServer::start().await;
        server.state.lock().await.reject = reject;
        let clock = Clock::manual();
        let device = Arc::new(Device::with_clock(&server, clock.clone()));
        device.toggle_favorite(A);
        let harness = CloseHarness::default();
        assert!(harness.request(|| should_sync_before_exit(
            &device
                .scheduler
                .view(&device.root, &device.credentials)
                .unwrap()
        )));
        let job = device.clone();
        harness
            .finish(&clock, async move {
                job.scheduler
                    .sync_before_exit(&job.root, &job.credentials, &job.lock)
                    .await
            })
            .await;
        assert_eq!(device.meta().has_pending_changes(), reject);
        assert_eq!(harness.notices.borrow().as_slice(), &[true, false]);
        assert_eq!(harness.closed.get(), 1);
        assert_eq!(server.state.lock().await.remote.is_some(), !reject);
    }
}

#[tokio::test]
async fn exit_closes_after_the_sync_task_panics() {
    let harness = CloseHarness::default();
    assert!(harness.request(|| true));
    harness
        .finish(&Clock::manual(), async { panic!("synthetic sync failure") })
        .await;
    assert_eq!(harness.notices.borrow().as_slice(), &[true, false]);
    assert_eq!(harness.closed.get(), 1);
}

#[tokio::test]
async fn clean_disabled_and_unconfigured_exits_never_start_a_sync_task() {
    let server = DavServer::start().await;
    let device = ScheduledDevice::new(&server);
    let d = &device.device;
    let harness = CloseHarness::default();
    let eligible = || should_sync_before_exit(&d.scheduler.view(&d.root, &d.credentials).unwrap());
    assert!(!harness.request(eligible));
    device.toggle(A);
    device.settings(false, 10).unwrap();
    assert!(!harness.request(eligible));
    config::clear_credentials(&d.root, &d.credentials).unwrap();
    assert!(!harness.request(eligible));
    assert_eq!(harness.prevented.get(), 0);
    assert!(harness.notices.borrow().is_empty());
    assert_eq!(server.state.lock().await.requests, 0);
}

#[tokio::test]
async fn legacy_config_defaults_and_invalid_intervals_leave_the_file_intact() {
    let server = DavServer::start().await;
    let device = ScheduledDevice::new(&server);
    let d = &device.device;
    let mut legacy_config = d.read(SYNC_CONFIG_FILE);
    let object = legacy_config.as_object_mut().unwrap();
    object.remove("autoSync").unwrap();
    object.remove("checkIntervalMinutes").unwrap();
    let legacy = serde_json::to_vec(&legacy_config).unwrap();
    d.write_bytes(SYNC_CONFIG_FILE, &legacy);
    assert_eq!(device.status()["autoSync"], true);
    assert_eq!(device.status()["checkIntervalMinutes"], 10);
    assert!(device
        .settings(false, 7)
        .err()
        .unwrap()
        .contains("5、10 或 30"));
    assert!(config::save_config(
        &d.root,
        &d.credentials,
        server.target(),
        None,
        Some(false),
        Some(3)
    )
    .err()
    .unwrap()
    .contains("5、10 或 30"));
    assert_eq!(d.read_bytes(SYNC_CONFIG_FILE), legacy);
}
