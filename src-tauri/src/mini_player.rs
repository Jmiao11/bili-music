//! 桌面小窗。手机上没有，创建窗口的代码不参与编译。
#![cfg_attr(mobile, allow(dead_code))]

use tauri::{AppHandle, Manager, WebviewWindow};
#[cfg(desktop)]
use tauri::{WebviewUrl, WebviewWindowBuilder};

pub const MINI_WINDOW_LABEL: &str = "mini";
const MAIN_WINDOW_LABEL: &str = "main";
const MINI_WINDOW_WIDTH: f64 = 360.0;
const MINI_WINDOW_HEIGHT: f64 = 92.0;
// 可以拖动调大小的范围，和 ui/mini/window-controller.ts 的 MINI_SIZE_LIMITS 一致。
const MINI_MIN_SIZE: (f64, f64) = (280.0, 76.0);
const MINI_MAX_SIZE: (f64, f64) = (720.0, 150.0);
// 应用命令默认对所有窗口开放；迷你窗只放行自己调用的这几个。
const MINI_COMMANDS: [&str; 3] = [
    "exit_mini_player",
    "mini_player_ready",
    "record_frontend_error",
];

fn command_allowed(window: &str, command: &str) -> bool {
    window != MINI_WINDOW_LABEL || MINI_COMMANDS.contains(&command)
}

pub fn restrict_mini_commands<R: tauri::Runtime>(
    handler: impl Fn(tauri::ipc::Invoke<R>) -> bool + Send + Sync + 'static,
) -> impl Fn(tauri::ipc::Invoke<R>) -> bool + Send + Sync + 'static {
    move |invoke| {
        let message = &invoke.message;
        if command_allowed(message.webview_ref().label(), message.command()) {
            return handler(invoke);
        }
        invoke
            .resolver
            .reject("command is not available in this window");
        true
    }
}

pub(crate) fn main_window(app: &AppHandle) -> Result<WebviewWindow, String> {
    app.get_webview_window(MAIN_WINDOW_LABEL)
        .ok_or_else(|| "main window is unavailable".to_owned())
}

fn mini_window(app: &AppHandle) -> Result<WebviewWindow, String> {
    app.get_webview_window(MINI_WINDOW_LABEL)
        .ok_or_else(|| "mini player window is unavailable".to_owned())
}

fn initial_mini_position(main: &WebviewWindow) -> Option<(f64, f64)> {
    // 隐藏或最小化时让系统选位置，Windows 可能报告 (-32000, -32000)。
    if !main.is_visible().ok()? || main.is_minimized().ok()? {
        return None;
    }
    let scale_factor = main.scale_factor().ok()?;
    let main_position = main.outer_position().ok()?.to_logical::<f64>(scale_factor);
    let main_size = main.outer_size().ok()?.to_logical::<f64>(scale_factor);
    Some((
        main_position.x + main_size.width - MINI_WINDOW_WIDTH - 24.0,
        main_position.y + main_size.height - MINI_WINDOW_HEIGHT - 48.0,
    ))
}

#[tauri::command]
pub async fn open_mini_player(app: AppHandle) -> Result<(), String> {
    #[cfg(desktop)]
    return create_mini_window(app);
    #[cfg(mobile)]
    {
        let _ = app;
        Err("手机上没有小窗".to_owned())
    }
}

#[cfg(desktop)]
pub(crate) fn show_existing(app: &AppHandle) -> Result<bool, String> {
    if let Some(existing) = app.get_webview_window(MINI_WINDOW_LABEL) {
        existing.unminimize().map_err(|error| error.to_string())?;
        existing.show().map_err(|error| error.to_string())?;
        existing.set_focus().map_err(|error| error.to_string())?;
        return Ok(true);
    }
    Ok(false)
}

#[cfg(desktop)]
fn create_mini_window(app: AppHandle) -> Result<(), String> {
    if show_existing(&app)? {
        return Ok(());
    }

    let builder =
        WebviewWindowBuilder::new(&app, MINI_WINDOW_LABEL, WebviewUrl::App("mini.html".into()))
            .title("Bili Music Mini")
            .inner_size(MINI_WINDOW_WIDTH, MINI_WINDOW_HEIGHT)
            .min_inner_size(MINI_MIN_SIZE.0, MINI_MIN_SIZE.1)
            .max_inner_size(MINI_MAX_SIZE.0, MINI_MAX_SIZE.1)
            .resizable(true)
            .maximizable(false)
            .decorations(false)
            .always_on_top(true)
            .visible(false);

    #[cfg(any(target_os = "windows", target_os = "macos"))]
    let builder = builder.transparent(true);

    #[cfg(target_os = "windows")]
    let builder = builder.skip_taskbar(true).shadow(true);

    let builder = if let Some((x, y)) = main_window(&app)
        .ok()
        .and_then(|main| initial_mini_position(&main))
    {
        builder.position(x, y)
    } else {
        builder
    };

    let mini = builder
        .build()
        .map_err(|error| format!("failed to create mini player window: {error}"))?;
    #[cfg(target_os = "macos")]
    crate::mini_hover::watch(&mini);
    #[cfg(not(target_os = "macos"))]
    let _ = mini;
    Ok(())
}

#[tauri::command]
pub fn mini_player_ready(app: AppHandle) -> Result<(), String> {
    let mini = mini_window(&app)?;
    let main = main_window(&app)?;
    mini.show().map_err(|error| error.to_string())?;
    mini.set_focus().map_err(|error| error.to_string())?;
    main.hide().map_err(|error| error.to_string())?;
    Ok(())
}

pub fn restore_main_window(app: &AppHandle) -> Result<(), String> {
    let main = main_window(app)?;
    #[cfg(desktop)]
    let _ = main.unminimize();
    main.show().map_err(|error| error.to_string())?;
    main.set_focus().map_err(|error| error.to_string())?;
    Ok(())
}

#[tauri::command]
pub fn exit_mini_player(app: AppHandle) -> Result<(), String> {
    restore_main_window(&app)?;
    if let Some(mini) = app.get_webview_window(MINI_WINDOW_LABEL) {
        mini.close().map_err(|error| error.to_string())?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn mini_window_cannot_download_or_install_updates() {
        for command in [
            "download_update",
            "cancel_update_download",
            "install_update",
        ] {
            assert!(!command_allowed(MINI_WINDOW_LABEL, command));
            assert!(command_allowed(MAIN_WINDOW_LABEL, command));
        }
    }

    #[test]
    fn mini_window_cannot_control_desktop_exit() {
        for command in [
            "close_request_seen",
            "hide_to_tray",
            "request_exit",
            "exit_ready",
        ] {
            assert!(!command_allowed(MINI_WINDOW_LABEL, command));
            assert!(command_allowed(MAIN_WINDOW_LABEL, command));
        }
    }

    #[test]
    fn mini_window_only_reaches_its_own_commands() {
        for command in MINI_COMMANDS {
            assert!(command_allowed(MINI_WINDOW_LABEL, command));
        }
        for command in ["set_ai_config", "account_logout", "export_data", "sync_now"] {
            assert!(!command_allowed(MINI_WINDOW_LABEL, command));
            assert!(command_allowed(MAIN_WINDOW_LABEL, command));
        }
    }
}
