use std::sync::Mutex;
use std::time::Duration;
use tauri::{AppHandle, Manager, State};

const STARTUP_TIMEOUT_MS: u64 = 5000;
const STARTUP_LOG_MAX_CHARS: usize = 1024;

#[derive(Default)]
pub(crate) struct ReadyGate {
    completed: bool,
}

impl ReadyGate {
    fn mark_ready<E>(&mut self, show: impl FnOnce() -> Result<(), E>) -> Result<bool, E> {
        if self.completed {
            return Ok(false);
        }
        show()?;
        self.completed = true;
        Ok(true)
    }

    fn on_timeout<E>(&mut self, show: impl FnOnce() -> Result<(), E>) -> Result<bool, E> {
        self.mark_ready(show)
    }
}

#[cfg(target_os = "android")]
fn show_main_window(_app: &AppHandle) -> Result<(), String> {
    crate::mobile::android::call("ready", ())
}

#[cfg(not(target_os = "android"))]
fn show_main_window(app: &AppHandle) -> Result<(), String> {
    let main = app
        .get_webview_window("main")
        .ok_or_else(|| "main window is unavailable".to_owned())?;
    main.show().map_err(|error| error.to_string())?;
    main.set_focus().map_err(|error| error.to_string())
}

#[cfg(desktop)]
pub(crate) fn wake(app: &AppHandle) {
    let gate = app.state::<Mutex<ReadyGate>>();
    // 看门狗可能正持锁等待主线程显示窗口，主线程收到唤醒时不能反过来等它。
    match gate.try_lock() {
        Ok(gate) if gate.completed => {}
        Ok(_) | Err(std::sync::TryLockError::WouldBlock) => return,
        Err(error) => {
            log_failure!("[main-window] ready gate: {error}");
            return;
        }
    }
    #[cfg(target_os = "macos")]
    crate::desktop_shell::macos::cancel_pending_hide();
    if let Err(error) = crate::mini_player::exit_mini_player(app.clone()).and_then(|()| {
        crate::mini_player::main_window(app)?
            .eval("window.desktopShell?.refreshHidden()")
            .map_err(|error| error.to_string())
    }) {
        log_failure!("[main-window] wake failed: {error}");
    }
}

#[tauri::command]
pub fn main_window_ready(app: AppHandle, gate: State<'_, Mutex<ReadyGate>>) -> Result<(), String> {
    let result = gate
        .lock()
        .map_err(|_| "main window ready gate is poisoned".to_owned())?
        .mark_ready(|| show_main_window(&app));
    #[cfg(all(target_os = "macos", feature = "update-test"))]
    if let (Ok(shown), Some(dir)) = (&result, option_env!("BILI_UPDATE_SMOKE_DIR")) {
        // 看门狗先显示窗口时仍要驱动测试，重复的就绪通知只执行一次。
        static SMOKE: std::sync::OnceLock<Result<(), String>> = std::sync::OnceLock::new();
        SMOKE
            .get_or_init(|| {
                crate::diagnostics::record(&format!("[update-test] ready: shown={shown}"));
                verify_update(&app, dir)
            })
            .clone()?;
    }
    result
        .map(|_| ())
        .map_err(|error| report_startup_error(&app, "ready show failed", Some(&error)))
}

// 和登录凭据用同一套钥匙串接口。禁止系统弹窗，读不到就说明用户会被询问。条目内容是写入它的版本号。
#[cfg(all(target_os = "macos", feature = "update-test"))]
fn probe_keychain(version: &str) -> String {
    #[link(name = "Security", kind = "framework")]
    unsafe extern "C" {
        fn SecKeychainSetUserInteractionAllowed(state: u8) -> i32;
    }
    let status = unsafe { SecKeychainSetUserInteractionAllowed(0) };
    if status != 0 {
        return format!("interaction: {status}");
    }
    let entry = match keyring::Entry::new("bili-music-account-update-test", "update-smoke") {
        Ok(entry) => entry,
        Err(error) => return format!("open: {error}"),
    };
    match entry.get_password() {
        Ok(writer) => writer,
        Err(keyring::Error::NoEntry) => entry
            .set_password(version)
            .map_or_else(|error| format!("write: {error}"), |()| "written".into()),
        Err(error) => format!("read: {error}"),
    }
}

// 只有回环测试构建提供临时目录和界面入口，真机测试包不自动操作。
#[cfg(all(target_os = "macos", feature = "update-test"))]
fn verify_update(app: &AppHandle, dir: &'static str) -> Result<(), String> {
    use tauri::Listener;

    let main = crate::mini_player::main_window(app)?;
    let app = app.clone();
    main.once("update-test-result", move |event| {
        let version = app.package_info().version.to_string();
        let result = serde_json::json!({
            "keychain": probe_keychain(&version),
            "version": version,
            "result": serde_json::from_str::<String>(event.payload()).expect("无效的验证结果"),
        });
        let path = std::path::Path::new(dir).join("result.json");
        let guard = crate::storage::lock_storage().expect("无法获取存储锁");
        crate::storage::write_bytes_atomic(&guard, &path, result.to_string().as_bytes())
            .expect("无法写入更新验证结果");
        drop(guard);
        app.exit(0);
    });
    main.eval(
        r#"(async () => {
          const { store, save } = window.updateTest;
          const { actions } = store;
          const read = () => store.getState().home.update;
          await actions.checkForUpdate({ manual: true });
          const update = read();
          if (update.checkError || !update.checked) throw Error("检查失败");
          if (!update.version) return "latest";
          if (!update.installable) throw Error(update.blocked || "无法安装");
          await actions.openUpdateDownload();
          await actions.updateInstall.download();
          if (read().install?.phase === "failed") return "download:" + read().install.error;
          if (read().install?.phase !== "ready") throw Error("未完成下载");
          await actions.updateInstall.install(save);
          if (read().install?.phase === "failed") return "install:" + read().install.error;
          if (read().install?.phase !== "installing") throw Error("未开始安装");
        })().catch(String).then(result => {
          if (result) return window.__TAURI__.event.emit("update-test-result", result);
        })"#,
    )
    .map_err(|error| error.to_string())
}

pub(crate) fn install_watchdog(app: AppHandle) {
    tauri::async_runtime::spawn(async move {
        tokio::time::sleep(Duration::from_millis(STARTUP_TIMEOUT_MS)).await;
        let gate = app.state::<Mutex<ReadyGate>>();
        let result = gate
            .lock()
            .map_err(|_| "main window ready gate is poisoned".to_owned())
            .and_then(|mut gate| {
                gate.on_timeout(|| {
                    report_startup_error(&app, &format!("startup timed out after {STARTUP_TIMEOUT_MS} ms: no successful main_window_ready handshake"), None);
                    show_main_window(&app)
                })
            });
        if let Err(error) = result {
            report_startup_error(&app, "watchdog show failed", Some(&error));
        }
    });
}

fn startup_error_message(context: &str, detail: Option<&str>) -> String {
    // No startup API key is available: redact opaque error details in full.
    let detail = detail.map(|error| crate::ai::safe_error(error, error));
    format!(
        "[main-window] {context}{}",
        detail.map(|error| format!(": {error}")).unwrap_or_default()
    )
    .chars()
    .take(STARTUP_LOG_MAX_CHARS)
    .collect()
}

fn startup_log_root() -> Result<std::path::PathBuf, String> {
    #[cfg(any(mobile, debug_assertions))]
    {
        crate::library::library_root()
    }
    #[cfg(all(desktop, not(debug_assertions)))]
    {
        // macOS 的程序旁就是应用包内部，写进去会破坏代码签名。
        if crate::is_nsis() || cfg!(target_os = "macos") {
            return crate::library::library_root();
        }
        std::env::current_exe()
            .map_err(|error| error.to_string())?
            .parent()
            .map(std::path::Path::to_path_buf)
            .ok_or_else(|| "executable directory is unavailable".to_owned())
    }
}

pub(crate) fn read_startup_log() -> Result<String, String> {
    let guard = crate::storage::lock_storage()?;
    crate::storage::read_to_string(&guard, startup_log_root()?.join("startup-errors.log"))
        .map_err(|error| error.to_string())
}

fn report_startup_error(app: &AppHandle, context: &str, detail: Option<&str>) -> String {
    let message = startup_error_message(context, detail);
    crate::diagnostics::record(&message);
    let saved = startup_log_root().and_then(|root| write_startup_error(&root, context, detail));
    if let Err(error) = saved {
        eprintln!(
            "{}",
            startup_error_message("cannot write startup-errors.log", Some(&error))
        );
    }
    if let Some(main) = app.get_webview_window("main") {
        let literal = serde_json::json!(message).to_string();
        let _ = main.eval(format!(
            "window.recordPlaybackDiag?.('startup', {literal}); console.error({literal});"
        ));
    }
    message
}

fn write_startup_error(
    root: &std::path::Path,
    context: &str,
    detail: Option<&str>,
) -> Result<(), String> {
    let guard = crate::storage::lock_storage()?;
    std::fs::create_dir_all(root).map_err(|error| error.to_string())?;
    let path = root.join("startup-errors.log");
    let timestamp = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis();
    let message = startup_error_message(context, detail);
    crate::storage::write_bytes_atomic(&guard, &path, format!("{timestamp} {message}\n").as_bytes())
        .map_err(|error| error.to_string())
}

#[cfg(test)]
mod tests {
    use super::ReadyGate;

    #[test]
    fn startup_errors_redact_sensitive_details_and_replace_the_previous_bounded_record() {
        let root = std::env::temp_dir().join(format!("bili-startup-log-{}", uuid::Uuid::new_v4()));
        let secrets = "https://example.invalid/audio?oi=123&token=secret Cookie: SESSDATA=login; buvid3=visitor; b_nut=identity; API Key: sk-secret-key";
        super::write_startup_error(&root, "ready show failed", Some(secrets)).unwrap();
        let text = std::fs::read_to_string(root.join("startup-errors.log")).unwrap();
        let lines: Vec<_> = text.lines().collect();
        assert_eq!(lines.len(), 1);
        assert!(lines[0].ends_with(" [main-window] ready show failed: [redacted]"));
        for secret in [
            secrets,
            "https://",
            "oi=",
            "Cookie",
            "SESSDATA",
            "buvid3",
            "b_nut",
            "sk-secret-key",
        ] {
            assert!(!text.contains(secret));
        }
        assert!(lines
            .iter()
            .all(|line| line.split_once(' ').unwrap().0.parse::<u128>().is_ok()));
        super::write_startup_error(&root, &"x".repeat(100_000), None).unwrap();
        assert!(
            std::fs::metadata(root.join("startup-errors.log"))
                .unwrap()
                .len()
                <= 4 * super::STARTUP_LOG_MAX_CHARS as u64 + 32
        );
        super::write_startup_error(&root, "watchdog timeout", None).unwrap();
        let latest = std::fs::read_to_string(root.join("startup-errors.log")).unwrap();
        assert_eq!(latest.lines().count(), 1);
        assert!(latest.ends_with(" [main-window] watchdog timeout\n"));
        std::fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn ready_then_timeout_shows_only_once() {
        let mut gate = ReadyGate::default();
        let mut shows = 0;
        assert_eq!(
            gate.mark_ready(|| {
                shows += 1;
                Ok::<_, ()>(())
            }),
            Ok(true)
        );
        assert_eq!(
            gate.on_timeout(|| {
                shows += 1;
                Ok::<_, ()>(())
            }),
            Ok(false)
        );
        assert_eq!(shows, 1);
    }

    #[test]
    fn timeout_then_ready_shows_only_once() {
        let mut gate = ReadyGate::default();
        let mut shows = 0;
        assert_eq!(
            gate.on_timeout(|| {
                shows += 1;
                Ok::<_, ()>(())
            }),
            Ok(true)
        );
        assert_eq!(
            gate.mark_ready(|| {
                shows += 1;
                Ok::<_, ()>(())
            }),
            Ok(false)
        );
        assert_eq!(shows, 1);
    }

    #[test]
    fn repeated_ready_does_not_show_again() {
        let mut gate = ReadyGate::default();
        assert_eq!(gate.mark_ready(|| Ok::<_, ()>(())), Ok(true));
        assert_eq!(
            gate.mark_ready(|| panic!("must not show twice")),
            Ok::<_, ()>(false)
        );
    }

    #[test]
    fn failed_show_does_not_complete_gate() {
        let mut gate = ReadyGate::default();
        assert_eq!(
            gate.mark_ready(|| Err::<(), _>("show failed")),
            Err("show failed")
        );
        assert!(!gate.completed);
        assert_eq!(
            gate.on_timeout(|| Err::<(), _>("still failed")),
            Err("still failed")
        );
        assert!(!gate.completed);
        assert_eq!(gate.mark_ready(|| Ok::<_, &str>(())), Ok(true));
    }
}
