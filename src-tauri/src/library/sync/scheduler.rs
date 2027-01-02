use super::config::{self, SyncConfigView, SyncResult, SyncScheduleStatus};
use super::credentials::CredentialStore;
use super::run::{sync_at, SyncReport, SYNC_BUSY};
use super::webdav::{RemoteMetadata, SyncError, WebDav};
use crate::library::{
    favorites::FavoritesFile, history::PlayHistoryFile, now_millis_u64, playlists::PlaylistsFile,
    FAVORITES_FILE, PLAYLISTS_FILE, PLAY_HISTORY_FILE,
};
use crate::storage;
use serde::Serialize;
use std::collections::VecDeque;
use std::future::Future;
use std::path::Path;
use std::sync::{LazyLock, Mutex};
use std::time::Duration;
use tokio::sync::{Mutex as AsyncMutex, MutexGuard, Notify};
use tokio::time::Instant;

pub(super) const AUTO_SYNC_DEBOUNCE: Duration = Duration::from_secs(30);
pub(super) const STARTUP_SYNC_DELAY: Duration = Duration::from_secs(15);
pub(super) const AUTO_SYNC_BACKOFF_MINUTES: [u64; 6] = [1, 2, 4, 8, 16, 30];
pub(super) const AUTO_SYNC_BUDGET_WINDOW: Duration = Duration::from_secs(30 * 60);
pub(super) const AUTO_SYNC_REQUEST_BUDGET: usize = 60;
pub(super) const EXIT_SYNC_TIMEOUT: Duration = Duration::from_secs(10);
const AUTH_PAUSED: &str = "账号或密码错误，自动同步已暂停";

pub(super) static SCHEDULER: LazyLock<Scheduler> =
    LazyLock::new(|| Scheduler::new(Clock::default()));

#[derive(Clone, Default)]
pub(super) enum Clock {
    #[default]
    Real,
    #[cfg(test)]
    Manual(tokio::sync::watch::Sender<Instant>),
}

impl Clock {
    pub(super) fn now(&self) -> Instant {
        match self {
            Self::Real => Instant::now(),
            #[cfg(test)]
            Self::Manual(clock) => *clock.borrow(),
        }
    }

    async fn sleep_until(&self, deadline: Instant) {
        match self {
            Self::Real => tokio::time::sleep_until(deadline).await,
            #[cfg(test)]
            Self::Manual(clock) => {
                clock
                    .subscribe()
                    .wait_for(|now| *now >= deadline)
                    .await
                    .unwrap();
            }
        }
    }

    #[cfg(test)]
    pub(super) fn manual() -> Self {
        Self::Manual(tokio::sync::watch::Sender::new(Instant::now()))
    }

    #[cfg(test)]
    pub(super) fn advance(&self, duration: Duration) {
        let Self::Manual(clock) = self else {
            panic!("a manual clock is required");
        };
        clock.send_modify(|now| *now += duration);
    }
}

pub(super) struct RequestBudget {
    clock: Clock,
    requests: Mutex<VecDeque<Instant>>,
    filled: Notify,
}

impl RequestBudget {
    fn new(clock: Clock) -> Self {
        Self {
            clock,
            requests: Mutex::default(),
            filled: Notify::new(),
        }
    }

    pub(super) fn charge(&self, limited: bool) -> Result<(), SyncError> {
        let mut requests = self.requests.lock().unwrap();
        let now = self.clock.now();
        Self::expire(&mut requests, now);
        if limited && requests.len() >= AUTO_SYNC_REQUEST_BUDGET {
            return Err(SyncError::BudgetExhausted);
        }
        requests.push_back(now);
        if requests.len() == AUTO_SYNC_REQUEST_BUDGET {
            self.filled.notify_one();
        }
        Ok(())
    }

    fn resumes_at(&self) -> Option<Instant> {
        let mut requests = self.requests.lock().unwrap();
        Self::expire(&mut requests, self.clock.now());
        let index = requests.len().checked_sub(AUTO_SYNC_REQUEST_BUDGET)?;
        Some(requests[index] + AUTO_SYNC_BUDGET_WINDOW)
    }

    #[cfg(test)]
    pub(super) fn request_count(&self) -> usize {
        self.requests.lock().unwrap().len()
    }

    fn expire(requests: &mut VecDeque<Instant>, now: Instant) {
        while requests
            .front()
            .is_some_and(|at| *at + AUTO_SYNC_BUDGET_WINDOW <= now)
        {
            requests.pop_front();
        }
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct SyncStatusEvent {
    pub(super) view: SyncConfigView,
    pub(super) library_updated: bool,
}

struct Schedule {
    // 电脑定时检查，安卓仅在前台打开或资料变化后检查。
    foreground: Option<bool>,
    check_at: Option<Instant>,
    dirty_at: Option<Instant>,
    retry_at: Option<Instant>,
    failures: usize,
    paused_auth: bool,
    waiting_for_config: bool,
    error: Option<String>,
    syncing: bool,
    generation: u64,
    published: Option<SyncConfigView>,
}

impl Schedule {
    fn reset_failure(&mut self) {
        self.retry_at = None;
        self.failures = 0;
        self.paused_auth = false;
        self.error = None;
    }

    fn deadline(&self) -> Option<Instant> {
        self.retry_at
            .or_else(|| self.dirty_at.into_iter().chain(self.check_at).min())
    }

    fn automatic_enabled(&self, view: &SyncConfigView) -> bool {
        self.foreground != Some(false) && view.configured && view.auto_sync && !self.paused_auth
    }

    fn completed(&mut self, now: Instant, result: &Result<(), SyncError>) {
        match result {
            Ok(()) => self.reset_failure(),
            Err(SyncError::BudgetExhausted) => self.retry_at = Some(now),
            Err(error) if error.is_auth() => {
                self.paused_auth = true;
                self.retry_at = None;
            }
            Err(error) => {
                self.error = Some(error.to_string());
                let delay = AUTO_SYNC_BACKOFF_MINUTES[self.failures];
                self.failures = (self.failures + 1).min(AUTO_SYNC_BACKOFF_MINUTES.len() - 1);
                self.retry_at = Some(now + Duration::from_secs(delay * 60));
            }
        }
    }
}

#[derive(Clone, Copy)]
struct Work {
    generation: u64,
    probe: bool,
}

pub(super) struct Scheduler {
    clock: Clock,
    time_origin: (Instant, u64),
    pub(super) budget: RequestBudget,
    schedule: Mutex<Schedule>,
    last_dirty: Mutex<Option<Instant>>,
    foreground_change: Mutex<Option<bool>>,
    changed: Notify,
}

impl Scheduler {
    pub(super) fn new(clock: Clock) -> Self {
        let now = clock.now();
        Self {
            budget: RequestBudget::new(clock.clone()),
            clock,
            time_origin: (now, now_millis_u64()),
            schedule: Mutex::new(Schedule {
                foreground: cfg!(target_os = "android").then_some(true),
                check_at: Some(now + STARTUP_SYNC_DELAY),
                dirty_at: None,
                retry_at: None,
                failures: 0,
                paused_auth: false,
                waiting_for_config: false,
                error: None,
                syncing: false,
                generation: 0,
                published: None,
            }),
            last_dirty: Mutex::default(),
            foreground_change: Mutex::default(),
            changed: Notify::new(),
        }
    }

    pub(super) fn library_dirty(&self) {
        let mut dirty = self.last_dirty.lock().unwrap();
        *dirty = Some(self.clock.now());
        self.changed.notify_one();
    }

    #[cfg(any(target_os = "android", test))]
    pub(super) fn set_foreground(&self, active: bool) {
        // 窗口回调不能等待密钥库或存储锁。
        *self.foreground_change.lock().unwrap() = Some(active);
        self.changed.notify_one();
    }

    fn ingest_changes(&self, schedule: &mut Schedule) {
        if let Some(active) = self.foreground_change.lock().unwrap().take() {
            schedule.foreground = Some(active);
            schedule.check_at = active.then(|| self.clock.now() + STARTUP_SYNC_DELAY);
        }
        if let Some(dirty) = self.last_dirty.lock().unwrap().take() {
            schedule.dirty_at = Some(dirty + AUTO_SYNC_DEBOUNCE);
        }
    }

    fn project(&self, mut view: SyncConfigView, schedule: &mut Schedule) -> SyncConfigView {
        if !view.has_pending_changes {
            schedule.dirty_at = None;
        }
        view.status = if !view.configured {
            SyncScheduleStatus::Unconfigured
        } else if schedule.syncing {
            SyncScheduleStatus::Syncing
        } else if schedule.paused_auth {
            view.last_error = AUTH_PAUSED.to_owned();
            view.last_result = SyncResult::Error;
            SyncScheduleStatus::PausedAuth
        } else if let Some(error) = &schedule.error {
            view.last_error.clone_from(error);
            view.last_result = SyncResult::Error;
            SyncScheduleStatus::Error
        } else if view.last_result == SyncResult::Error {
            SyncScheduleStatus::Error
        } else if view.has_pending_changes {
            SyncScheduleStatus::Dirty
        } else {
            SyncScheduleStatus::Synced
        };
        if schedule.automatic_enabled(&view) && self.budget.resumes_at().is_none() {
            let (origin, wall_ms) = self.time_origin;
            view.next_check_at = schedule.deadline().map(|deadline| {
                wall_ms + deadline.saturating_duration_since(origin).as_millis() as u64
            });
        }
        view
    }

    fn publish(
        schedule: &mut Schedule,
        view: &SyncConfigView,
        library_updated: bool,
        emit: &impl Fn(SyncStatusEvent),
    ) {
        if library_updated || schedule.published.as_ref() != Some(view) {
            schedule.published = Some(view.clone());
            emit(SyncStatusEvent {
                view: view.clone(),
                library_updated,
            });
        }
    }

    pub(super) fn view(
        &self,
        root: &Path,
        credentials: &dyn CredentialStore,
    ) -> Result<SyncConfigView, String> {
        let mut schedule = self.schedule.lock().unwrap();
        let view = self.current_view(root, credentials, &mut schedule)?;
        // 调度器读不到凭据时没有下一次定时唤醒。设置重读成功后恢复原有计划。
        if std::mem::take(&mut schedule.waiting_for_config) {
            self.changed.notify_one();
        }
        Ok(view)
    }

    pub(super) fn configure(
        &self,
        save: impl FnOnce() -> Result<SyncConfigView, String>,
        check_soon: bool,
        emit: &impl Fn(SyncStatusEvent),
    ) -> Result<SyncConfigView, String> {
        let mut schedule = self.schedule.lock().unwrap();
        self.ingest_changes(&mut schedule);
        let view = save()?;
        let startup = check_soon
            || schedule.paused_auth
            || !schedule
                .published
                .as_ref()
                .is_some_and(|old| old.configured && old.auto_sync);
        schedule.reset_failure();
        schedule.generation += 1;
        schedule.check_at = Some(
            self.clock.now()
                + if startup || schedule.foreground.is_some() {
                    STARTUP_SYNC_DELAY
                } else {
                    interval(&view)
                },
        );
        let view = self.project(view, &mut schedule);
        Self::publish(&mut schedule, &view, false, emit);
        self.changed.notify_one();
        Ok(view)
    }

    fn prepare(
        &self,
        root: &Path,
        credentials: &dyn CredentialStore,
        emit: &impl Fn(SyncStatusEvent),
    ) -> Result<(Option<Work>, Option<Instant>), String> {
        let mut schedule = self.schedule.lock().unwrap();
        let view = self.current_view(root, credentials, &mut schedule);
        schedule.waiting_for_config = view.is_err();
        let view = view?;
        Self::publish(&mut schedule, &view, false, emit);
        // 安卓没有定时轮询。手动上传期间保留新修改的到期时间，等上传结束再处理。
        if !schedule.automatic_enabled(&view) || (schedule.foreground.is_some() && schedule.syncing)
        {
            return Ok((None, None));
        }
        let Some(deadline) = schedule.deadline() else {
            return Ok((None, None));
        };
        let deadline = self
            .budget
            .resumes_at()
            .map_or(deadline, |resume| deadline.max(resume));
        let now = self.clock.now();
        if now < deadline {
            return Ok((None, Some(deadline)));
        }
        let direct = schedule.dirty_at.is_some_and(|dirty| dirty <= now);
        if direct && schedule.syncing {
            return Ok((None, None));
        }
        if direct {
            schedule.dirty_at = None;
        }
        schedule.check_at = schedule.foreground.is_none().then(|| now + interval(&view));
        schedule.retry_at = None;
        Ok((
            Some(Work {
                generation: schedule.generation,
                probe: !direct && schedule.foreground.is_none(),
            }),
            None,
        ))
    }

    #[cfg(test)]
    pub(super) async fn tick(
        &self,
        root: &Path,
        credentials: &dyn CredentialStore,
        lock: &AsyncMutex<()>,
        emit: &impl Fn(SyncStatusEvent),
    ) -> bool {
        let (work, _) = self.prepare(root, credentials, emit).unwrap();
        if let Some(work) = work {
            self.automatic(root, credentials, lock, work, emit).await;
        }
        work.is_some()
    }

    pub(super) async fn run(
        &self,
        root: &Path,
        credentials: &dyn CredentialStore,
        lock: &AsyncMutex<()>,
        emit: impl Fn(SyncStatusEvent),
    ) {
        loop {
            let deadline = match self.prepare(root, credentials, &emit) {
                Ok((Some(work), _)) => {
                    self.automatic(root, credentials, lock, work, &emit).await;
                    continue;
                }
                Ok((None, deadline)) => deadline,
                Err(_) => {
                    log_failure!("[sync] 无法读取自动同步配置。");
                    None
                }
            };
            tokio::select! {
                _ = self.changed.notified() => {},
                _ = self.budget.filled.notified() => {},
                _ = async {
                    match deadline {
                        Some(at) => self.clock.sleep_until(at).await,
                        None => std::future::pending().await,
                    }
                } => {},
            }
        }
    }

    async fn automatic(
        &self,
        root: &Path,
        credentials: &dyn CredentialStore,
        lock: &AsyncMutex<()>,
        work: Work,
        emit: &impl Fn(SyncStatusEvent),
    ) {
        let Ok(lock) = lock.try_lock() else { return };
        let mut updated = false;
        let result = self
            .check_and_sync(root, credentials, &lock, work, &mut updated, emit)
            .await;
        let mut schedule = self.schedule.lock().unwrap();
        schedule.syncing = false;
        if schedule.generation == work.generation {
            schedule.completed(self.clock.now(), &result);
        }
        self.publish_current(root, credentials, &mut schedule, updated, emit);
    }

    async fn check_and_sync(
        &self,
        root: &Path,
        credentials: &dyn CredentialStore,
        lock: &MutexGuard<'_, ()>,
        work: Work,
        updated: &mut bool,
        emit: &impl Fn(SyncStatusEvent),
    ) -> Result<(), SyncError> {
        let changed = work.probe && self.remote_changed(root, credentials, work).await?;
        let account_id = {
            let mut schedule = self.schedule.lock().unwrap();
            let mut view = self.current_view(root, credentials, &mut schedule)?;
            if schedule.generation != work.generation || !schedule.automatic_enabled(&view) {
                return Ok(());
            }
            if schedule.dirty_at.is_some_and(|at| at > self.clock.now())
                || (schedule.foreground.is_none() && !changed && !view.has_pending_changes)
            {
                return Ok(());
            }
            schedule.syncing = true;
            view.status = SyncScheduleStatus::Syncing;
            Self::publish(&mut schedule, &view, false, emit);
            view.account_id
        };
        sync_at(
            root,
            credentials,
            lock,
            &self.budget,
            true,
            updated,
            Some(&account_id),
        )
        .await?;
        Ok(())
    }

    async fn remote_changed(
        &self,
        root: &Path,
        credentials: &dyn CredentialStore,
        work: Work,
    ) -> Result<bool, SyncError> {
        let (cursor, remote) = {
            let schedule = self.schedule.lock().unwrap();
            if schedule.generation != work.generation {
                return Ok(false);
            }
            let guard = storage::lock_storage()?;
            let config =
                config::read_config(&guard, root)?.ok_or_else(|| "请先配置 WebDAV。".to_owned())?;
            let target = config.target()?;
            let password = credentials
                .get_password(&target.keyring_account())?
                .ok_or_else(|| config::REENTER_PASSWORD.to_owned())?;
            let cursor = RemoteMetadata {
                etag: config.remote_etag,
                last_modified: config.remote_last_modified,
                size: config.remote_size,
            };
            (
                cursor,
                WebDav::new(target, password)?.with_budget(&self.budget, true),
            )
        };
        let metadata = remote.probe().await?;
        if cursor == RemoteMetadata::default() {
            return Ok(true);
        }
        match metadata {
            Some(metadata) => Ok(remote.redact_cursor(metadata) != cursor),
            None => Ok(has_local_data(root)?),
        }
    }

    pub(super) async fn manual(
        &self,
        root: &Path,
        credentials: &dyn CredentialStore,
        lock: &AsyncMutex<()>,
        emit: &impl Fn(SyncStatusEvent),
    ) -> Result<SyncReport, String> {
        let lock = lock.try_lock().map_err(|_| SYNC_BUSY.to_owned())?;
        let generation = {
            let mut schedule = self.schedule.lock().unwrap();
            schedule.syncing = true;
            self.publish_current(root, credentials, &mut schedule, false, emit);
            schedule.generation
        };
        let mut updated = false;
        let result = sync_at(
            root,
            credentials,
            &lock,
            &self.budget,
            false,
            &mut updated,
            None,
        )
        .await;
        let mut schedule = self.schedule.lock().unwrap();
        schedule.syncing = false;
        if result.is_ok() && schedule.generation == generation {
            schedule.reset_failure();
        }
        // 手动成功由前端主动刷新，上传失败时本地合并也可能已提交。
        let refresh = updated && result.is_err();
        self.publish_current(root, credentials, &mut schedule, refresh, emit);
        drop(lock);
        self.changed.notify_one();
        result.map_err(|error| error.to_string())
    }

    fn publish_current(
        &self,
        root: &Path,
        credentials: &dyn CredentialStore,
        schedule: &mut Schedule,
        updated: bool,
        emit: &impl Fn(SyncStatusEvent),
    ) {
        match self.current_view(root, credentials, schedule) {
            Ok(view) => {
                Self::publish(schedule, &view, updated, emit);
            }
            Err(_) => log_failure!("[sync] 无法读取同步状态。"),
        }
    }

    fn current_view(
        &self,
        root: &Path,
        credentials: &dyn CredentialStore,
        schedule: &mut Schedule,
    ) -> Result<SyncConfigView, String> {
        self.ingest_changes(schedule);
        Ok(self.project(config::get_config(root, credentials)?, schedule))
    }

    pub(super) async fn sync_before_exit(
        &self,
        root: &Path,
        credentials: &dyn CredentialStore,
        lock: &AsyncMutex<()>,
    ) -> Result<(), String> {
        let lock = lock.lock().await;
        let view = self.view(root, credentials)?;
        if should_sync_before_exit(&view)
            && view.status != SyncScheduleStatus::PausedAuth
            && self.budget.resumes_at().is_none()
        {
            sync_at(
                root,
                credentials,
                &lock,
                &self.budget,
                true,
                &mut false,
                Some(&view.account_id),
            )
            .await
            .map_err(|error| error.to_string())?;
        }
        Ok(())
    }
}

fn interval(view: &SyncConfigView) -> Duration {
    Duration::from_secs(u64::from(view.check_interval_minutes) * 60)
}

fn has_local_data(root: &Path) -> Result<bool, String> {
    let guard = storage::lock_storage()?;
    Ok(
        !storage::read_json_or_default::<FavoritesFile>(&guard, &root.join(FAVORITES_FILE))?
            .items
            .is_empty()
            || !storage::read_json_or_default::<PlaylistsFile>(&guard, &root.join(PLAYLISTS_FILE))?
                .playlists
                .is_empty()
            || !storage::read_json_or_default::<PlayHistoryFile>(
                &guard,
                &root.join(PLAY_HISTORY_FILE),
            )?
            .items
            .is_empty(),
    )
}

pub(super) fn should_sync_before_exit(view: &SyncConfigView) -> bool {
    view.configured && view.auto_sync && view.has_pending_changes
}

#[derive(Default)]
enum ExitStage {
    #[default]
    Idle,
    Waiting,
    Allowed,
}

#[derive(Default)]
pub(super) struct ExitCoordinator {
    stage: Mutex<ExitStage>,
    cancel: Notify,
}

impl ExitCoordinator {
    pub(super) fn request_close(
        &self,
        eligible: impl FnOnce() -> bool,
        prevent_close: impl FnOnce(),
        notice: &impl Fn(bool),
    ) -> bool {
        let mut stage = self.stage.lock().unwrap();
        match *stage {
            ExitStage::Idle if eligible() => {
                prevent_close();
                *stage = ExitStage::Waiting;
                notice(true);
                true
            }
            ExitStage::Waiting => {
                *stage = ExitStage::Allowed;
                notice(false);
                self.cancel.notify_one();
                false
            }
            _ => false,
        }
    }

    pub(super) async fn finish(
        &self,
        clock: Clock,
        deadline: Instant,
        sync: impl Future<Output = Result<(), String>> + Send + 'static,
        notice: impl Fn(bool),
        close: impl FnOnce(),
    ) {
        let mut task = tokio::spawn(sync);
        tokio::select! {
            result = &mut task => match result {
                Ok(Ok(())) => {},
                Ok(Err(_)) => log_failure!("[sync] 退出前同步失败。"),
                Err(_) => log_failure!("[sync] 退出前同步任务异常结束。"),
            },
            _ = clock.sleep_until(deadline) => task.abort(),
            _ = self.cancel.notified() => task.abort(),
        }
        {
            let mut stage = self.stage.lock().unwrap();
            if !matches!(*stage, ExitStage::Waiting) {
                return;
            }
            *stage = ExitStage::Allowed;
            notice(false);
        }
        close();
    }
}
