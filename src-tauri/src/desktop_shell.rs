//! 桌面关闭请求先交给主窗选择。确定退出后，普通退出先保存再同步，安装更新先同步再确认保存结果。
#![cfg_attr(mobile, allow(dead_code))]

use crate::mini_player::main_window;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::Duration;
use tauri::AppHandle;
use tokio::time::Instant;
use tokio_util::sync::CancellationToken;

#[cfg(target_os = "macos")]
pub(crate) mod macos;

const PAGE_TIMEOUT: Duration = Duration::from_secs(3);
#[cfg(any(target_os = "macos", test))]
const HIDE_INTERVAL: Duration = Duration::from_secs(3);
#[cfg(any(target_os = "macos", test))]
const HIDE_LIMIT: Duration = Duration::from_secs(15);
static PHASE: Mutex<Phase> = Mutex::new(Phase::Idle);

#[derive(Clone, Default)]
pub(crate) struct Exit {
    id: u64,
    saved: Arc<OnceLock<bool>>,
    ready: CancellationToken,
    skip_sync: CancellationToken,
}

enum Phase {
    Idle,
    Asking(Instant),
    #[cfg(any(target_os = "macos", test))]
    HidingAfterFullscreen(Instant),
    Exiting(Exit),
}

#[cfg(any(target_os = "macos", test))]
#[derive(Debug, PartialEq)]
enum HideCheck {
    Retry,
    Hide,
    Stop,
}

impl Phase {
    #[cfg(any(target_os = "macos", test))]
    fn terminate_now(reason: Option<u32>) -> bool {
        // AERegistry.h：注销、重启和关机由系统控制期限，不能取消。
        reason.is_some_and(|code| {
            matches!(&code.to_be_bytes(), b"logo" | b"rlgo" | b"rest" | b"shut")
        })
    }

    #[cfg(any(target_os = "macos", test))]
    fn take_pending_hide(&mut self) -> bool {
        if !matches!(self, Self::HidingAfterFullscreen(_)) {
            return false;
        }
        *self = Self::Idle;
        true
    }

    #[cfg(any(target_os = "macos", test))]
    fn check_hide(&mut self, deadline: Instant, now: Instant, fullscreen: bool) -> HideCheck {
        if fullscreen
            && now < deadline
            && matches!(self, Self::HidingAfterFullscreen(current) if *current == deadline)
        {
            return HideCheck::Retry;
        }
        if self.hide_timeout(deadline, fullscreen) {
            HideCheck::Hide
        } else {
            HideCheck::Stop
        }
    }

    #[cfg(any(target_os = "macos", test))]
    fn hide_timeout(&mut self, deadline: Instant, fullscreen: bool) -> bool {
        if !matches!(self, Self::HidingAfterFullscreen(current) if *current == deadline) {
            return false;
        }
        *self = Self::Idle;
        !fullscreen
    }

    fn acknowledge(&mut self) -> bool {
        match self {
            Self::Asking(_) => *self = Self::Idle,
            Self::Exiting(_) => return false,
            _ => {}
        }
        true
    }

    fn begin(&mut self) -> Option<Exit> {
        if let Self::Exiting(exit) = self {
            exit.skip_sync.cancel();
            return None;
        }
        static NEXT_ID: AtomicU64 = AtomicU64::new(1);
        let exit = Exit {
            id: NEXT_ID.fetch_add(1, Ordering::Relaxed),
            ..Exit::default()
        };
        *self = Self::Exiting(exit.clone());
        Some(exit)
    }

    fn timeout(&mut self, deadline: Instant) -> Option<Exit> {
        if matches!(self, Self::Asking(current) if *current == deadline) {
            return self.begin();
        }
        None
    }
}

fn eval(app: &AppHandle, script: &str) -> Result<(), String> {
    main_window(app)?.eval(script).map_err(|e| e.to_string())
}

#[cfg(any(windows, target_os = "macos"))]
const TRAY_ID: &str = "desktop";
#[cfg(windows)]
const TRAY_TITLE: &str = "Bili Music";

#[cfg(any(windows, target_os = "macos"))]
pub(crate) fn install_tray(app: &tauri::App) -> Result<(), Box<dyn std::error::Error>> {
    use tauri::menu::MenuBuilder;
    use tauri::tray::TrayIconBuilder;
    #[cfg(windows)]
    use tauri::tray::{MouseButton, MouseButtonState, TrayIconEvent};

    // 应用菜单的退出和设置即使菜单栏图标创建失败也要可用。
    app.on_menu_event(|app, event| match event.id().as_ref() {
        "show" => crate::main_window::wake(app),
        "mini" => {
            if let Err(error) = open_mini(app) {
                log_failure!("[tray] 打开小窗失败：{error}");
            }
        }
        action @ ("play_pause" | "previous" | "next") => {
            crate::taskbar::send_media_control(app, action);
        }
        "exit" => quit(app),
        #[cfg(target_os = "macos")]
        action @ ("settings" | "shortcuts") => macos::open_settings(app, action),
        _ => {}
    });
    #[cfg(windows)]
    let (mini, exit) = ("小窗", "退出");
    #[cfg(target_os = "macos")]
    let (mini, exit) = ("迷你播放器", "退出 Bili Music");
    let menu = MenuBuilder::new(app)
        .text("show", "显示主窗口")
        .text("mini", mini)
        .separator()
        .text("play_pause", "播放/暂停")
        .text("previous", "上一首")
        .text("next", "下一首")
        .separator()
        .text("exit", exit)
        .build()?;
    let tray = TrayIconBuilder::with_id(TRAY_ID).menu(&menu);
    #[cfg(target_os = "macos")]
    let tray = tray
        .icon(tauri::include_image!("icons/menubar.png"))
        .icon_as_template(true)
        .show_menu_on_left_click(true);
    #[cfg(windows)]
    let tray = tray
        .icon(app.default_window_icon().ok_or("缺少应用图标")?.clone())
        .tooltip(TRAY_TITLE)
        .show_menu_on_left_click(false)
        .on_tray_icon_event(|tray, event| {
            if matches!(
                event,
                TrayIconEvent::Click {
                    button: MouseButton::Left,
                    button_state: MouseButtonState::Up,
                    ..
                }
            ) {
                crate::main_window::wake(tray.app_handle());
            }
        });
    tray.build(app)?;
    Ok(())
}

#[cfg(any(windows, target_os = "macos"))]
fn open_mini(app: &AppHandle) -> Result<(), String> {
    #[cfg(target_os = "macos")]
    macos::cancel_pending_hide();
    if !crate::mini_player::show_existing(app)? {
        eval(app, "window.desktopShell?.openMini()")?;
    }
    Ok(())
}

#[cfg(windows)]
pub(crate) fn set_tray_visible(app: &AppHandle, visible: bool) {
    if let Some(tray) = app.tray_by_id(TRAY_ID) {
        if let Err(error) = tray.set_visible(visible) {
            log_failure!("[tray] 设置托盘图标可见性失败（{visible}）：{error}");
        }
    }
}

fn can_hide(_app: &AppHandle) -> bool {
    #[cfg(windows)]
    return _app.tray_by_id(TRAY_ID).is_some_and(|tray| {
        // Explorer 未就绪时 tray-icon 仍会返回对象，更新提示文字能确认系统已注册图标。
        tray.set_tooltip(Some(TRAY_TITLE))
            .inspect_err(|error| log_failure!("[tray] 托盘图标不可用：{error}"))
            .is_ok()
    });
    #[cfg(not(windows))]
    cfg!(target_os = "macos") // 即使菜单栏图标不可用，仍能从程序坞唤回。
}

#[cfg(desktop)]
pub(crate) fn on_main_close(app: &AppHandle, api: &tauri::CloseRequestApi) {
    api.prevent_close();
    if !can_hide(app) {
        return quit(app);
    }
    let deadline = Instant::now() + PAGE_TIMEOUT;
    {
        let mut phase = PHASE.lock().unwrap();
        match &*phase {
            Phase::Idle => *phase = Phase::Asking(deadline),
            Phase::Asking(_) => return,
            #[cfg(any(target_os = "macos", test))]
            Phase::HidingAfterFullscreen(_) => return,
            Phase::Exiting(exit) => return exit.skip_sync.cancel(),
        }
    }
    let sent = eval(app, "window.desktopShell?.closeRequested()");
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        if let Err(error) = sent {
            log_failure!("[desktop] 无法通知页面关闭：{error}");
        } else {
            tokio::time::sleep_until(deadline).await;
        }
        let exit = PHASE.lock().unwrap().timeout(deadline);
        if let Some(exit) = exit {
            exit.quit(&app);
        }
    });
}

#[tauri::command]
pub(crate) fn close_request_seen(app: AppHandle, ask: bool) -> Result<(), String> {
    if PHASE.lock().unwrap().acknowledge() && ask {
        let main = main_window(&app)?;
        if main.is_minimized().map_err(|e| e.to_string())?
            || !main.is_visible().map_err(|e| e.to_string())?
        {
            #[cfg(desktop)]
            crate::main_window::wake(&app);
        }
    }
    Ok(())
}

#[tauri::command]
pub(crate) fn hide_to_tray(app: AppHandle) -> Result<(), String> {
    if !can_hide(&app) {
        return Err("系统托盘不可用，无法隐藏主窗口".into());
    }
    let main = main_window(&app)?;
    #[cfg(target_os = "macos")]
    let hide_deadline = main
        .is_fullscreen()
        .map_err(|e| e.to_string())?
        .then(|| Instant::now() + HIDE_LIMIT);
    {
        let mut phase = PHASE.lock().unwrap();
        if !phase.acknowledge() {
            return Err("应用正在退出".into());
        }
        #[cfg(target_os = "macos")]
        if let Some(deadline) = hide_deadline {
            *phase = Phase::HidingAfterFullscreen(deadline);
        }
    }
    #[cfg(target_os = "macos")]
    if let Some(deadline) = hide_deadline {
        main.set_fullscreen(false).map_err(|error| {
            PHASE.lock().unwrap().hide_timeout(deadline, true);
            error.to_string()
        })?;
        macos::schedule_hide_check(main, deadline);
        return Ok(());
    }
    hide_main(&main)
}

fn hide_main(main: &tauri::WebviewWindow) -> Result<(), String> {
    main.hide().map_err(|e| e.to_string())?;
    main.eval("window.desktopShell?.refreshHidden()")
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub(crate) fn exit_ready(id: u64, saved: bool) -> Result<(), String> {
    if let Phase::Exiting(exit) = &*PHASE.lock().unwrap() {
        exit.confirm(id, saved);
    }
    Ok(())
}

fn quit(app: &AppHandle) {
    if let Some(exit) = Exit::begin() {
        exit.quit(app);
    }
}

#[tauri::command]
pub(crate) fn request_exit(app: AppHandle) -> Result<(), String> {
    quit(&app);
    Ok(())
}

impl Exit {
    pub(crate) fn begin() -> Option<Self> {
        PHASE.lock().unwrap().begin()
    }

    fn confirm(&self, id: u64, saved: bool) {
        if self.id == id && self.saved.set(saved).is_ok() {
            self.ready.cancel();
        }
    }

    async fn wait_saved(&self) -> bool {
        if tokio::time::timeout(PAGE_TIMEOUT, self.ready.cancelled())
            .await
            .is_err()
        {
            log_failure!("[desktop] 等待页面保存队列超时。");
            return false;
        }
        self.saved.get() == Some(&true)
    }

    async fn prepare(&self, app: &AppHandle) -> bool {
        if let Err(error) = eval(
            app,
            &format!("window.desktopShell?.prepareExit({})", self.id),
        ) {
            log_failure!("[desktop] 无法通知页面保存队列：{error}");
            return false;
        }
        self.wait_saved().await
    }

    fn quit(self, app: &AppHandle) {
        let app = app.clone();
        tauri::async_runtime::spawn(async move {
            self.prepare(&app).await;
            crate::library::sync::before_exit(&app, &self.skip_sync).await;
            app.exit(0);
        });
    }

    pub(crate) async fn install(
        self,
        app: &AppHandle,
        force: bool,
        last: impl FnOnce() -> Result<(), String>,
    ) -> Result<bool, String> {
        crate::library::sync::before_exit(app, &self.skip_sync).await;
        let saved = self.prepare(app).await;
        Self::finish_install(&PHASE, saved, force, last)
    }

    fn finish_install(
        phase: &Mutex<Phase>,
        saved: bool,
        force: bool,
        last: impl FnOnce() -> Result<(), String>,
    ) -> Result<bool, String> {
        if !saved && !force {
            *phase.lock().unwrap() = Phase::Idle;
            return Ok(false);
        }
        Self::finish(phase, last).map(|()| true)
    }

    fn finish(
        phase: &Mutex<Phase>,
        last: impl FnOnce() -> Result<(), String>,
    ) -> Result<(), String> {
        last().inspect_err(|_| *phase.lock().unwrap() = Phase::Idle)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn menu_bar_template_has_two_pixels_per_point() {
        let icon = image::load_from_memory(include_bytes!("../icons/menubar.png"))
            .unwrap()
            .to_rgba8();
        assert_eq!(icon.dimensions(), (36, 36));
        assert!(icon.pixels().any(|p| p[3] == 0));
        assert!(icon.pixels().any(|p| p[3] == 255));
        assert!(icon.pixels().all(|p| p[3] == 0 || p.0[..3] == [0; 3]));
    }

    #[test]
    fn dock_quit_only_terminates_immediately_when_ending_the_system_session() {
        let mut phase = Phase::Asking(Instant::now());
        assert!(!Phase::terminate_now(None));
        assert!(!Phase::terminate_now(Some(u32::from_be_bytes(*b"quit"))));
        for reason in [b"logo", b"rlgo", b"rest", b"shut"] {
            assert!(Phase::terminate_now(Some(u32::from_be_bytes(*reason))));
        }
        let exit = phase.begin().unwrap();
        assert!(!Phase::terminate_now(None));
        assert!(!exit.skip_sync.is_cancelled());
        assert!(phase.begin().is_none());
        assert!(exit.skip_sync.is_cancelled());
        assert!(!exit.ready.is_cancelled());
    }

    #[test]
    fn fullscreen_notification_hides_once_unless_woken_or_quitting() {
        let mut phase = Phase::Idle;
        assert!(!phase.take_pending_hide());
        phase = Phase::HidingAfterFullscreen(Instant::now());
        assert!(phase.acknowledge()); // 页面确认迟到也不能取消隐藏。
        assert!(phase.take_pending_hide());
        assert!(!phase.take_pending_hide());
        phase = Phase::HidingAfterFullscreen(Instant::now());
        phase.begin().unwrap();
        assert!(!phase.take_pending_hide());
        assert!(!phase.acknowledge());
    }

    #[test]
    fn slow_fullscreen_close_rechecks_until_exit_or_deadline() {
        let start = Instant::now();
        let deadline = start + HIDE_LIMIT;
        let mut phase = Phase::HidingAfterFullscreen(deadline);
        for round in 1..=4 {
            assert_eq!(
                phase.check_hide(deadline, start + HIDE_INTERVAL * round, true),
                HideCheck::Retry
            );
        }
        assert_eq!(phase.check_hide(deadline, deadline, true), HideCheck::Stop);
        assert!(matches!(phase, Phase::Idle));
        assert!(!phase.take_pending_hide());

        phase = Phase::HidingAfterFullscreen(deadline);
        assert_eq!(
            phase.check_hide(deadline, start + HIDE_INTERVAL, true),
            HideCheck::Retry
        );
        assert_eq!(
            phase.check_hide(deadline, start + HIDE_INTERVAL * 2, false),
            HideCheck::Hide
        );
        assert!(!phase.take_pending_hide());
    }

    #[test]
    fn delayed_fullscreen_checks_cannot_consume_a_new_close_or_override_wake_or_quit() {
        let first = Instant::now() + HIDE_LIMIT;
        let next = first + HIDE_INTERVAL;
        let mut phase = Phase::HidingAfterFullscreen(first);
        assert!(phase.take_pending_hide());
        assert_eq!(phase.check_hide(first, first, false), HideCheck::Stop);
        phase = Phase::HidingAfterFullscreen(next);
        assert_eq!(
            phase.check_hide(first, first - HIDE_INTERVAL, true),
            HideCheck::Stop
        );
        assert_eq!(phase.check_hide(first, first, false), HideCheck::Stop);
        assert_eq!(phase.check_hide(next, first, true), HideCheck::Retry);
        phase.begin().unwrap();
        assert_eq!(phase.check_hide(next, next, false), HideCheck::Stop);
        assert!(matches!(phase, Phase::Exiting(_)));
    }

    #[test]
    fn lost_fullscreen_notification_releases_only_the_matching_hide() {
        let first = Instant::now();
        let next = first + PAGE_TIMEOUT;
        let mut phase = Phase::HidingAfterFullscreen(first);
        assert!(!phase.hide_timeout(first, true));
        assert!(matches!(phase, Phase::Idle));
        phase = Phase::HidingAfterFullscreen(next);
        assert!(!phase.hide_timeout(first, false));
        assert!(phase.hide_timeout(next, false));
        assert!(!phase.take_pending_hide());
        phase = Phase::HidingAfterFullscreen(first);
        assert!(phase.take_pending_hide()); // 唤醒
        assert!(!phase.hide_timeout(first, false));
        phase = Phase::HidingAfterFullscreen(next);
        phase.begin().unwrap();
        assert!(!phase.hide_timeout(next, false));
        assert!(matches!(phase, Phase::Exiting(_)));
    }

    #[tokio::test]
    async fn final_save_failure_or_timeout_blocks_install_and_late_reply_cannot_release_retry() {
        let phase = Mutex::new(Phase::Idle);
        let first = phase.lock().unwrap().begin().unwrap();
        assert!(!first.wait_saved().await);
        assert!(!Exit::finish_install(&phase, false, false, || panic!("超时不能安装")).unwrap());
        let retry = phase.lock().unwrap().begin().unwrap();
        retry.confirm(first.id, true);
        assert!(!retry.ready.is_cancelled());
        retry.confirm(retry.id, false);
        let saved = retry.wait_saved().await;
        assert!(!saved);
        assert!(!Exit::finish_install(&phase, saved, false, || panic!("失败不能安装")).unwrap());
        let force = phase.lock().unwrap().begin().unwrap();
        force.confirm(force.id, false);
        assert!(Exit::finish_install(&phase, force.wait_saved().await, true, || Ok(())).unwrap());
    }

    #[test]
    fn close_timeout_only_starts_the_unanswered_request_once() {
        let first = Instant::now() + PAGE_TIMEOUT;
        let mut phase = Phase::Asking(first);
        assert!(phase.acknowledge());
        assert!(phase.timeout(first).is_none());
        let next = first + Duration::from_millis(1);
        phase = Phase::Asking(next);
        assert!(phase.timeout(first).is_none());
        let exit = phase.timeout(next).unwrap();
        assert!(phase.timeout(next).is_none());
        assert!(!exit.skip_sync.is_cancelled());
        assert!(!phase.acknowledge());
    }

    #[test]
    fn second_request_skips_only_sync_and_failed_last_step_allows_retry() {
        let phase = Mutex::new(Phase::Idle);
        let exit = phase.lock().unwrap().begin().unwrap();
        assert!(phase.lock().unwrap().begin().is_none());
        assert!(exit.skip_sync.is_cancelled());
        assert!(!exit.ready.is_cancelled());
        exit.ready.cancel();
        assert_eq!(
            Exit::finish(&phase, || Err("安装失败".into())),
            Err("安装失败".into())
        );
        let retry = phase.lock().unwrap().begin().unwrap();
        assert!(!retry.skip_sync.is_cancelled());
        assert!(!retry.ready.is_cancelled());
    }
}
