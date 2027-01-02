//! 本地运行日志：只写数据目录的 logs/ 子目录，不上传；备份只导出根目录文件，因此不会带走日志。
use std::fs;
use std::io::Write;
use std::path::Path;
use std::sync::Mutex;
use std::time::{SystemTime, UNIX_EPOCH};

#[cfg(target_os = "android")]
pub(crate) static PLAYBACK: std::sync::atomic::AtomicBool =
    std::sync::atomic::AtomicBool::new(false);

const LOG_DIR: &str = "logs";
const LOG_FILE: &str = "app.log";
const OLD_LOG_FILE: &str = "app.log.1";
const MAX_LOG_BYTES: u64 = 512 * 1024;
const MAX_LINE_CHARS: usize = 600;
const SENSITIVE_NAMES: [&str; 16] = [
    "sessdata",
    "bili_jct",
    "dedeuserid",
    "buvid",
    "b_nut",
    "cookie",
    "token",
    "csrf",
    "w_rid",
    "authorization",
    "bearer",
    "access_key",
    "apikey",
    "api_key",
    "api-key",
    "password",
];

/// 关键失败同时写 stderr 与本地日志；正式版没有控制台，只能靠日志定位。
macro_rules! log_failure {
    ($($arg:tt)*) => { $crate::diagnostics::record(&format!($($arg)*)) };
}

#[derive(Default)]
struct Repeats {
    message: String,
    count: u32,
}

static LOG: Mutex<Repeats> = Mutex::new(Repeats {
    message: String::new(),
    count: 0,
});

pub(crate) fn record(message: &str) {
    eprintln!("{}", redact(message));
    let mut repeats = LOG.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
    write_to_library(&mut repeats, message);
}

// 日志自身写不进去时没有更好的去处，不能影响调用方。
fn write_to_library(repeats: &mut Repeats, message: &str) {
    // 单元测试不得写入开发数据目录。
    if cfg!(test) {
        return;
    }
    if let Ok(root) = crate::library::library_root() {
        let _ = append_at(&root, repeats, message);
    }
}

pub(crate) fn install_panic_hook() {
    let previous = std::panic::take_hook();
    std::panic::set_hook(Box::new(move |info| {
        previous(info);
        let detail = info.payload_as_str().unwrap_or("unknown panic");
        let place = info
            .location()
            .map(|at| format!("{}:{}", at.file(), at.line()))
            .unwrap_or_default();
        // 写日志途中发生 panic 时当前线程已持锁，等待会死锁。
        if let Ok(mut repeats) = LOG.try_lock() {
            write_to_library(&mut repeats, &format!("[panic] {place} {detail}"));
        }
    }));
}

fn append_at(root: &Path, repeats: &mut Repeats, message: &str) -> std::io::Result<()> {
    let message = redact(message);
    if message == repeats.message {
        repeats.count += 1;
        return Ok(());
    }
    let mut lines = String::new();
    if repeats.count > 0 {
        lines = format!("{} （上一条重复 {} 次）\n", utc_now(), repeats.count);
    }
    lines.push_str(&format!("{} {message}\n", utc_now()));
    *repeats = Repeats { message, count: 0 };

    let dir = root.join(LOG_DIR);
    #[cfg(target_os = "android")]
    let dir = if PLAYBACK.load(std::sync::atomic::Ordering::Relaxed) {
        dir.join("playback")
    } else {
        dir
    };
    fs::create_dir_all(&dir)?;
    let path = dir.join(LOG_FILE);
    if fs::metadata(&path).is_ok_and(|file| file.len() + lines.len() as u64 > MAX_LOG_BYTES) {
        fs::rename(&path, dir.join(OLD_LOG_FILE))?;
    }
    fs::OpenOptions::new()
        .create(true)
        .append(true)
        .open(&path)?
        .write_all(lines.as_bytes())
}

/// 去掉地址、凭据、长令牌和用户主目录，单条限长且不换行。
pub(crate) fn redact(message: &str) -> String {
    let mut text = message.to_owned();
    for name in ["USERPROFILE", "HOME"] {
        if let Some(home) = std::env::var(name).ok().filter(|home| home.len() > 3) {
            text = text.replace(&home, "~");
        }
    }
    let mut output = String::new();
    let mut word = String::new();
    let mut hide_next = false;
    text.push(' ');
    let mut chars = text.chars();
    while let Some(character) = chars.next() {
        if hide_next && word.is_empty() && matches!(character, ':' | '=') {
            output.push(character);
            continue;
        }
        // 非 ASCII 字符也作分隔，避免地址后紧跟的中文说明被一并抹掉。
        if character.is_ascii()
            && !character.is_whitespace()
            && !"\"'`,;(){}<>|".contains(character)
        {
            word.push(character);
            continue;
        }
        if !word.is_empty() {
            let masked = redact_word(&word, &mut hide_next);
            output.push_str(&masked);
            word.clear();
            // 旧日志可能只遮住了 JSON 字段名，导出时仍要遮住对应的值。
            if masked == "[redacted]"
                && matches!(character, '"' | '\'')
                && chars.as_str().trim_start().starts_with([':', '='])
            {
                hide_next = true;
                output.push(character);
                continue;
            }
        }
        if hide_next && matches!(character, '"' | '\'') {
            output.push_str("[redacted]");
            while let Some(c) = chars.next() {
                if c == '\\' {
                    chars.next();
                } else if c == character {
                    break;
                }
            }
            hide_next = false;
            continue;
        }
        output.push(if character.is_control() {
            ' '
        } else {
            character
        });
    }
    output.trim().chars().take(MAX_LINE_CHARS).collect()
}

fn redact_word(word: &str, hide_next: &mut bool) -> String {
    if word.contains("://") {
        *hide_next = false;
        return "[url]".to_owned();
    }
    let lower = word.to_ascii_lowercase();
    if SENSITIVE_NAMES.iter().any(|name| lower.contains(name)) {
        // “Cookie: 值”“Bearer 值”把值放在下一个词里。
        *hide_next = lower.ends_with([':', '=']) || lower.ends_with("bearer");
        return "[redacted]".to_owned();
    }
    let api_key = lower.split(['=', ':']).any(|part| part.starts_with("sk-"));
    if std::mem::take(hide_next) || api_key || has_long_token(word) {
        return "[redacted]".to_owned();
    }
    word.to_owned()
}

fn has_long_token(word: &str) -> bool {
    word.split(|c: char| !(c.is_ascii_alphanumeric() || "_-+=%.".contains(c)))
        .any(|run| {
            run.len() >= 32
                && run.bytes().any(|byte| byte.is_ascii_digit())
                && run.bytes().any(|byte| byte.is_ascii_alphabetic())
        })
}

fn utc_now() -> String {
    let seconds = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_secs();
    utc(seconds)
}

// 天数转公历日期（Howard Hinnant 的 civil_from_days）。
fn utc(seconds: u64) -> String {
    let days = seconds / 86_400 + 719_468;
    let (era, day_of_era) = (days / 146_097, days % 146_097);
    let year_of_era =
        (day_of_era - day_of_era / 1_460 + day_of_era / 36_524 - day_of_era / 146_096) / 365;
    let day_of_year = day_of_era - (365 * year_of_era + year_of_era / 4 - year_of_era / 100);
    let shifted = (5 * day_of_year + 2) / 153;
    let day = day_of_year - (153 * shifted + 2) / 5 + 1;
    let month = if shifted < 10 {
        shifted + 3
    } else {
        shifted - 9
    };
    let year = year_of_era + era * 400 + u64::from(month <= 2);
    let time = seconds % 86_400;
    format!(
        "{year:04}-{month:02}-{day:02}T{:02}:{:02}:{:02}Z",
        time / 3_600,
        time % 3_600 / 60,
        time % 60
    )
}

#[tauri::command(async)]
pub fn record_frontend_error(window: tauri::Window, message: String) {
    record(&format!("[frontend:{}] {message}", window.label()));
}

#[tauri::command]
pub async fn export_diagnostics(
    app: tauri::AppHandle,
    state: tauri::State<'_, crate::AppState>,
) -> Result<Option<String>, String> {
    let summary = format!(
        "Bili Music {}\n导出时间：{}\n系统：{} {}\nWebView：{}\n取流方式：{}\nyt-dlp：{}\n\n搜索请求统计（本次启动）\n{}",
        app.package_info().version,
        utc_now(),
        std::env::consts::OS,
        std::env::consts::ARCH,
        tauri::webview_version().unwrap_or_else(|_| "未知".to_owned()),
        state.stream_source.read().await.as_str(),
        if bilibili_music_core::yt_dlp_path().is_file() { "可用" } else { "未找到" },
        state.search.stats_report(),
    );
    let write = move |path: &Path| {
        let mut report = report_at(&crate::library::library_root()?, &summary);
        if let Ok(startup) = crate::main_window::read_startup_log() {
            report.push_str(&format!("\n启动错误\n{}\n", redact(&startup)));
        }
        fs::write(path, report).map_err(|error| format!("无法写入诊断信息：{error}"))
    };
    #[cfg(target_os = "android")]
    return crate::mobile::android::save_document(
        "text/plain",
        "bili-music-diagnostics.txt",
        write,
    )
    .await;

    #[cfg(not(target_os = "android"))]
    tauri::async_runtime::spawn_blocking(move || {
        #[cfg(desktop)]
        let chosen = rfd::FileDialog::new()
            .set_file_name("bili-music-diagnostics.txt")
            .add_filter("文本", &["txt"])
            .save_file();
        #[cfg(mobile)]
        let chosen: Option<std::path::PathBuf> = None;
        let Some(path) = chosen else {
            return Ok(None);
        };
        write(&path)?;
        Ok(Some(path.to_string_lossy().into_owned()))
    })
    .await
    .map_err(|error| format!("诊断信息导出任务失败：{error}"))?
}

fn report_at(root: &Path, summary: &str) -> String {
    let mut report = format!("{summary}\n运行日志\n");
    let append = |report: &mut String, dir: &Path| {
        for name in [OLD_LOG_FILE, LOG_FILE] {
            if let Ok(bytes) = fs::read(dir.join(name)) {
                for line in String::from_utf8_lossy(&bytes).lines() {
                    report.push_str(&redact(line));
                    report.push('\n');
                }
            }
        }
    };
    let logs = root.join(LOG_DIR);
    append(&mut report, &logs);
    #[cfg(any(target_os = "android", test))]
    if logs.join("playback").is_dir() {
        report.push_str("\n播放服务日志\n");
        append(&mut report, &logs.join("playback"));
    }
    report
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn redaction_removes_urls_credentials_and_tokens_but_keeps_the_reason() {
        let text = redact(
            "upstream failed: https://cdn.example.invalid/a.m4s?deadline=1&upsig=abc：连接超时 \
             Cookie: SESSDATA=login%2C123; buvid3=visitor; b_nut=17 \
             Authorization: Bearer abcdef key=sk-short refresh_token=zzz\n\
             id 0123456789abcdef0123456789abcdef BV1xx411c7mD HTTP 403",
        );
        for secret in [
            "example.invalid",
            "upsig",
            "deadline",
            "login",
            "visitor",
            "abcdef",
            "sk-short",
            "zzz",
            "0123456789",
            "\n",
        ] {
            assert!(!text.contains(secret), "{secret}: {text}");
        }
        for kept in ["upstream failed:", "连接超时", "BV1xx411c7mD", "HTTP 403"] {
            assert!(text.contains(kept), "{kept}: {text}");
        }
        assert_eq!(redact(&"长".repeat(5_000)).chars().count(), MAX_LINE_CHARS);
    }

    #[test]
    fn quoted_secrets_are_hidden_without_losing_the_error() {
        let text = redact(
            r#"HTTP 503 {"cookie":"sample=one; other=two", "buvid3": "visitor", "api_key" : "short", "password":"abc\"def", "message":"连接超时"} token expired"#,
        );
        for secret in ["one", "two", "visitor", "short", "abc", "def"] {
            assert!(!text.contains(secret));
        }
        for reason in ["HTTP 503", "连接超时", "expired"] {
            assert!(text.contains(reason));
        }
    }

    #[test]
    fn log_stays_bounded_collapses_repeats_and_is_included_in_the_report() {
        let root = std::env::temp_dir().join(format!("bili-diag-{}", uuid::Uuid::new_v4()));
        let mut repeats = Repeats::default();
        for _ in 0..3 {
            append_at(&root, &mut repeats, "[proxy] same failure").unwrap();
        }
        append_at(&root, &mut repeats, "[proxy] next failure").unwrap();
        let report = report_at(&root, "概要");
        assert!(report.starts_with("概要\n"));
        assert_eq!(report.matches("same failure").count(), 1);
        assert!(report.contains("重复 2 次") && report.contains("next failure"));

        for index in 0..3_000 {
            append_at(
                &root,
                &mut repeats,
                &format!("{index} {}", "错".repeat(500)),
            )
            .unwrap();
        }
        let size = |name| fs::metadata(root.join(LOG_DIR).join(name)).unwrap().len();
        assert!(size(LOG_FILE) <= MAX_LOG_BYTES && size(OLD_LOG_FILE) <= MAX_LOG_BYTES);
        assert!(report_at(&root, "").contains("2999 "));
        assert_eq!(fs::read_dir(root.join(LOG_DIR)).unwrap().count(), 2);
        let playback = root.join(LOG_DIR).join("playback");
        fs::create_dir(&playback).unwrap();
        fs::write(playback.join(LOG_FILE), b"service failure").unwrap();
        assert!(report_at(&root, "").contains("播放服务日志\nservice failure"));
        fs::write(
            playback.join(LOG_FILE),
            r#""[redacted]":"old-secret" HTTP 429"#,
        )
        .unwrap();
        let report = report_at(&root, "");
        assert!(report.contains("HTTP 429"));
        assert!(!report.contains("old-secret"));
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn timestamps_are_utc_calendar_dates() {
        assert_eq!(utc(0), "1970-01-01T00:00:00Z");
        assert_eq!(utc(1_709_210_096), "2024-02-29T12:34:56Z");
        assert_eq!(utc(1_798_761_599), "2026-12-31T23:59:59Z");
    }
}
