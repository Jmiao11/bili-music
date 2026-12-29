//! 桌面关闭请求先交给主窗选择。确定退出后，所有入口都先保存队列，再补同步。
#![cfg_attr(mobile, allow(dead_code))]

use crate::mini_player::main_window;
use std::sync::Mutex;
use std::time::Duration;
use tauri::AppHandle;
use tokio::time::Instant;
use tokio_util::sync::CancellationToken;

#[cfg(target_os = "macos")]
pub(crate) mod macos;

const PAGE_TIMEOUT: Duration = Duration::from_secs(3);
static PHASE: Mutex<Phase> = Mutex::new(Phase::Idle);

#[derive(Clone, Default)]
pub(crate) struct Exit {
    ready: CancellationToken,
    skip_sync: CancellationToken,
}

enum Phase {
    Idle,
    Asking(Instant),
    #[cfg(any(target_os = "macos", test))]
    HidingAfterFullscreen,
    Exiting(Exit),
}

impl Phase {
    #[cfg(any(target_os = "macos", test))]
    fn terminate_now(&self, reason: Option<u32>) -> bool {
        // AERegistry.h：注销、重启和关机由系统控制期限，不能取消。
        matches!(self, Self::Exiting(_))
            || reason.is_some_and(|code| {
                matches!(&code.to_be_bytes(), b"logo" | b"rlgo" | b"rest" | b"shut")
            })
    }

    #[cfg(any(target_os = "macos", test))]
    fn take_pending_hide(&mut self) -> bool {
        if !matches!(self, Self::HidingAfterFullscreen) {
            return false;
        }
        *self = Self::Idle;
        true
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
        let exit = Exit::default();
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
            Phase::HidingAfterFullscreen => return,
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
    let fullscreen = main.is_fullscreen().map_err(|e| e.to_string())?;
    {
        let mut phase = PHASE.lock().unwrap();
        if !phase.acknowledge() {
            return Err("应用正在退出".into());
        }
        #[cfg(target_os = "macos")]
        // 通知安装失败时只退出全屏，允许再次关窗，避免一直等不到通知。
        if fullscreen && macos::observing_fullscreen() {
            *phase = Phase::HidingAfterFullscreen;
        }
    }
    #[cfg(target_os = "macos")]
    if fullscreen {
        return main.set_fullscreen(false).map_err(|error| {
            PHASE.lock().unwrap().take_pending_hide();
            error.to_string()
        });
    }
    hide_main(&main)
}

fn hide_main(main: &tauri::WebviewWindow) -> Result<(), String> {
    main.hide().map_err(|e| e.to_string())?;
    main.eval("window.desktopShell?.refreshHidden()")
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub(crate) fn exit_ready() -> Result<(), String> {
    if let Phase::Exiting(exit) = &*PHASE.lock().unwrap() {
        exit.ready.cancel();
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

    fn quit(self, app: &AppHandle) {
        let app = app.clone();
        tauri::async_runtime::spawn(async move {
            if let Err(error) = self
                .run(&app, || {
                    app.exit(0);
                    Ok(())
                })
                .await
            {
                log_failure!("[desktop] 退出失败：{error}");
            }
        });
    }

    pub(crate) async fn run(
        self,
        app: &AppHandle,
        last: impl FnOnce() -> Result<(), String>,
    ) -> Result<(), String> {
        if let Err(error) = eval(app, "window.desktopShell?.prepareExit()") {
            log_failure!("[desktop] 无法通知页面保存队列：{error}");
        } else if tokio::time::timeout(PAGE_TIMEOUT, self.ready.cancelled())
            .await
            .is_err()
        {
            log_failure!("[desktop] 等待页面保存队列超时。");
        }
        crate::library::sync::before_exit(app, &self.skip_sync).await;
        Self::finish(&PHASE, last)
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
    fn dock_quit_saves_unless_exiting_or_ending_the_system_session() {
        let mut phase = Phase::Asking(Instant::now());
        assert!(!phase.terminate_now(None));
        assert!(!phase.terminate_now(Some(u32::from_be_bytes(*b"quit"))));
        for reason in [b"logo", b"rlgo", b"rest", b"shut"] {
            assert!(phase.terminate_now(Some(u32::from_be_bytes(*reason))));
        }
        let exit = phase.begin().unwrap();
        assert!(phase.terminate_now(None));
        assert!(!exit.skip_sync.is_cancelled());
    }

    #[test]
    fn fullscreen_notification_hides_once_unless_woken_or_quitting() {
        let mut phase = Phase::Idle;
        assert!(!phase.take_pending_hide());
        phase = Phase::HidingAfterFullscreen;
        assert!(phase.acknowledge()); // 页面确认迟到也不能取消隐藏。
        assert!(phase.take_pending_hide());
        assert!(!phase.take_pending_hide());
        phase = Phase::HidingAfterFullscreen;
        phase.begin().unwrap();
        assert!(!phase.take_pending_hide());
        assert!(!phase.acknowledge());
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
