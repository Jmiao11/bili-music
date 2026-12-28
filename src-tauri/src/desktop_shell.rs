//! 桌面关闭请求先交给主窗选择。确定退出后，所有入口都先保存队列，再补同步。
#![cfg_attr(mobile, allow(dead_code))]

use crate::mini_player::main_window;
use std::sync::Mutex;
use std::time::Duration;
use tauri::AppHandle;
use tokio::time::Instant;
use tokio_util::sync::CancellationToken;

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
    Exiting(Exit),
}

impl Phase {
    fn acknowledge(&mut self) -> bool {
        if matches!(self, Self::Exiting(_)) {
            return false;
        }
        *self = Self::Idle;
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

#[cfg(windows)]
const TRAY_ID: &str = "desktop";
#[cfg(windows)]
const TRAY_TITLE: &str = "Bili Music";

#[cfg(windows)]
pub(crate) fn install_tray(app: &tauri::App) -> Result<(), Box<dyn std::error::Error>> {
    use tauri::menu::MenuBuilder;
    use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};

    let icon = app.default_window_icon().ok_or("缺少应用图标")?;
    let menu = MenuBuilder::new(app)
        .text("show", "显示主窗口")
        .text("mini", "小窗")
        .separator()
        .text("play_pause", "播放/暂停")
        .text("previous", "上一首")
        .text("next", "下一首")
        .separator()
        .text("exit", "退出")
        .build()?;
    TrayIconBuilder::with_id(TRAY_ID)
        .icon(icon.clone())
        .tooltip(TRAY_TITLE)
        .menu(&menu)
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
        })
        .on_menu_event(|app, event| match event.id().as_ref() {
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
            _ => {}
        })
        .build(app)?;
    Ok(())
}

#[cfg(windows)]
fn open_mini(app: &AppHandle) -> Result<(), String> {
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

fn has_tray(_app: &AppHandle) -> bool {
    #[cfg(windows)]
    return _app.tray_by_id(TRAY_ID).is_some_and(|tray| {
        // Explorer 未就绪时 tray-icon 仍会返回对象，更新提示文字能确认系统已注册图标。
        tray.set_tooltip(Some(TRAY_TITLE))
            .inspect_err(|error| log_failure!("[tray] 托盘图标不可用：{error}"))
            .is_ok()
    });
    #[cfg(not(windows))]
    false
}

#[cfg(desktop)]
pub(crate) fn on_main_close(app: &AppHandle, api: &tauri::CloseRequestApi) {
    api.prevent_close();
    if !has_tray(app) {
        return quit(app);
    }
    let deadline = Instant::now() + PAGE_TIMEOUT;
    {
        let mut phase = PHASE.lock().unwrap();
        match &*phase {
            Phase::Idle => *phase = Phase::Asking(deadline),
            Phase::Asking(_) => return,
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
    if !has_tray(&app) {
        return Err("系统托盘不可用，无法隐藏主窗口".into());
    }
    if !PHASE.lock().unwrap().acknowledge() {
        return Err("应用正在退出".into());
    }
    let main = main_window(&app)?;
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
