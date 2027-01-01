use serde::Deserialize;
use std::env;
use std::error::Error;
use std::fmt;
use std::fs;
use std::io::{self, Read};
use std::path::{Path, PathBuf};
use std::process::{Child, Command, ExitStatus, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::OnceLock;
use std::thread;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

pub const BILIBILI_REFERER: &str = "https://www.bilibili.com";
pub const DESKTOP_USER_AGENT: &str = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) \
AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36";
/// 网络黑洞时 yt-dlp 可能一直不退出。
const YT_DLP_TIMEOUT: Duration = Duration::from_secs(90);
const RESULT_PREFIX: &str = "__BILIBILI_AUDIO_RESULT__=";
const STREAM_RESULT_PREFIX: &str = "__BILIBILI_AUDIO_STREAM__=";

/// 手机没有固定的用户目录，启动时由系统告诉应用自己的私有目录。
static APP_DATA_BASE: OnceLock<PathBuf> = OnceLock::new();
const IS_MOBILE: bool = cfg!(any(target_os = "android", target_os = "ios"));

pub fn set_user_data_base(path: PathBuf) {
    let _ = APP_DATA_BASE.set(path);
}

/// 返回应用数据根目录（不含应用子目录名）。
pub fn user_data_base() -> Result<PathBuf, String> {
    if IS_MOBILE {
        return APP_DATA_BASE
            .get()
            .cloned()
            .ok_or_else(|| "还没有拿到应用数据目录。".to_owned());
    }
    platform_user_data_base(
        env::var_os("APPDATA"),
        env::var_os("HOME"),
        env::var_os("XDG_DATA_HOME"),
    )
    .or_else(|| {
        env::current_exe()
            .ok()
            .and_then(|path| path.parent().map(Path::to_path_buf))
    })
    .ok_or_else(|| "无法定位用户数据目录。".to_owned())
}

fn platform_user_data_base(
    appdata: Option<std::ffi::OsString>,
    home: Option<std::ffi::OsString>,
    xdg_data_home: Option<std::ffi::OsString>,
) -> Option<PathBuf> {
    if cfg!(target_os = "windows") {
        appdata.map(PathBuf::from)
    } else if cfg!(target_os = "macos") {
        home.map(PathBuf::from)
            .map(|path| path.join("Library").join("Application Support"))
    } else {
        xdg_data_home.map(PathBuf::from).or_else(|| {
            home.map(PathBuf::from)
                .map(|path| path.join(".local").join("share"))
        })
    }
}

// 桌面端取得单实例锁后传入资料目录和打包类型，核心库不依赖 Tauri。
static DESKTOP_RESOURCES: OnceLock<(PathBuf, bool)> = OnceLock::new();

pub fn set_desktop_resources(root: PathBuf, installed: bool) {
    DESKTOP_RESOURCES
        .set((root, installed))
        .expect("桌面资源目录只能初始化一次");
}

fn desktop_resource(name: &str, override_path: Option<std::ffi::OsString>) -> PathBuf {
    let dir = env::current_exe()
        .ok()
        .and_then(|path| path.parent().map(Path::to_owned))
        .unwrap_or_else(|| PathBuf::from(env!("CARGO_MANIFEST_DIR")));
    if let Some(path) = override_path {
        return dir.join(path);
    }
    let Some((root, installed)) = DESKTOP_RESOURCES.get() else {
        return dir.join(name);
    };
    select_resource(&dir, root, *installed, name)
}

fn select_resource(dir: &Path, root: &Path, installed: bool, name: &str) -> PathBuf {
    let local = dir.join(name);
    let shared = root.join(name);
    if local.is_file() || (!installed && !shared.is_file()) {
        local
    } else {
        shared
    }
}

pub fn bilibili_cookie_path() -> PathBuf {
    if IS_MOBILE {
        return user_data_base().unwrap_or_default().join("cookies.txt");
    }
    if cfg!(debug_assertions) {
        return PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("cookies.txt");
    }

    desktop_resource("cookies.txt", None)
}

pub fn yt_dlp_path() -> PathBuf {
    let executable_name = if cfg!(windows) {
        "yt-dlp.exe"
    } else {
        "yt-dlp"
    };

    if IS_MOBILE {
        // 手机上没有 yt-dlp，这个文件不会存在。
        return user_data_base().unwrap_or_default().join(executable_name);
    }
    if cfg!(debug_assertions) {
        return PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .join("tools")
            .join(executable_name);
    }

    desktop_resource(executable_name, env::var_os("YT_DLP_PATH"))
}

#[derive(Debug)]
pub struct AudioInfo {
    pub audio_file_path: PathBuf,
    pub title: String,
    pub uploader: String,
    pub thumbnail_url: String,
    pub duration_seconds: f64,
}

#[derive(Debug)]
pub struct StreamAudioInfo {
    pub measured_lufs: Option<f64>,
    pub available_audio_ids: Vec<i64>,
    /// 音轨 ID → 标称码率（kbps）。
    pub audio_bitrates: std::collections::BTreeMap<i64, u32>,
    pub audio_id: Option<i64>,
    pub is_fallback: bool,
    pub audio_url: String,
    pub title: String,
    pub uploader: String,
    pub thumbnail_url: String,
    pub duration_seconds: f64,
    /// 新投稿 DASH 音轨未转码时的 durl 混合流兜底标记；仅供日志与诊断，不参与逻辑分支。
    pub muxed_preview: bool,
}

#[derive(Debug)]
pub enum AudioError {
    InvalidBvId(String),
    CookieFileNotFound(PathBuf),
    CookieMissingSession,
    CookieExpired,
    CookieUnreadable(io::Error),
    WorkingDirectoryUnavailable(io::Error),
    YtDlpNotFound,
    YtDlpSpawnFailed(io::Error),
    YtDlpOutputReadFailed(io::Error),
    Cancelled,
    TimedOut,
    CookieRejected { restricted: bool },
    YtDlpFailed { code: Option<i32>, details: String },
    InvalidMetadata(String),
    AudioFileMissing(PathBuf),
}

impl fmt::Display for AudioError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::InvalidBvId(id) => write!(f, "invalid Bilibili BV ID: {id}"),
            Self::CookieFileNotFound(path) => write!(
                f,
                "Bilibili cookie file not found: {}. Export cookies.txt while logged in.",
                path.display()
            ),
            Self::CookieMissingSession => write!(
                f,
                "Bilibili cookie is invalid: SESSDATA is missing. Export cookies.txt again while logged in."
            ),
            Self::CookieExpired => write!(
                f,
                "Bilibili cookie has expired. Export cookies.txt again while logged in."
            ),
            Self::CookieUnreadable(error) => {
                write!(f, "failed to read Bilibili cookie file: {error}")
            }
            Self::WorkingDirectoryUnavailable(error) => {
                write!(f, "failed to resolve the output directory: {error}")
            }
            Self::YtDlpNotFound => write!(
                f,
                "yt-dlp was not found. Set YT_DLP_PATH or place yt-dlp beside the executable."
            ),
            Self::YtDlpSpawnFailed(error) => write!(f, "failed to start yt-dlp: {error}"),
            Self::YtDlpOutputReadFailed(error) => {
                write!(f, "failed to read yt-dlp output: {error}")
            }
            Self::Cancelled => write!(f, "audio resolution was cancelled"),
            Self::TimedOut => write!(f, "yt-dlp request failed: timed out"),
            Self::CookieRejected { restricted } => write!(
                f,
                "Bilibili rejected the cookie ({}). Export a fresh cookies.txt while logged in.",
                if *restricted { "HTTP 412" } else { "login required" }
            ),
            Self::YtDlpFailed { code, details } => {
                write!(f, "yt-dlp failed with exit code {code:?}: {details}")
            }
            Self::InvalidMetadata(details) => {
                write!(f, "yt-dlp returned invalid audio metadata: {details}")
            }
            Self::AudioFileMissing(path) => write!(
                f,
                "yt-dlp reported success but the audio file was not found: {}",
                path.display()
            ),
        }
    }
}

impl Error for AudioError {
    fn source(&self) -> Option<&(dyn Error + 'static)> {
        match self {
            Self::CookieUnreadable(error)
            | Self::WorkingDirectoryUnavailable(error)
            | Self::YtDlpSpawnFailed(error)
            | Self::YtDlpOutputReadFailed(error) => Some(error),
            _ => None,
        }
    }
}

#[derive(Debug, Deserialize)]
struct YtDlpAudioInfo {
    audio_file_path: PathBuf,
    title: String,
    uploader: String,
    thumbnail_url: String,
    duration_seconds: f64,
}

#[derive(Debug, Deserialize)]
struct YtDlpStreamAudioInfo {
    audio_url: String,
    title: String,
    uploader: String,
    thumbnail_url: String,
    duration_seconds: f64,
}

pub fn download_bilibili_audio(bv_id: &str) -> Result<AudioInfo, AudioError> {
    let bv_id = bv_id.trim();
    if !is_valid_bv_id(bv_id) {
        return Err(AudioError::InvalidBvId(bv_id.to_owned()));
    }

    let working_directory = env::current_dir().map_err(AudioError::WorkingDirectoryUnavailable)?;
    let cookie_path = bilibili_cookie_path();
    validate_cookie(&cookie_path)?;

    let output_template = working_directory.join("%(title).200B [%(id)s].%(ext)s");
    let result_template = format!(
        "after_move:{RESULT_PREFIX}{{\"audio_file_path\":%(filepath)j,\"title\":%(title)j,\"uploader\":%(uploader)j,\"thumbnail_url\":%(thumbnail)j,\"duration_seconds\":%(duration)j}}"
    );
    let video_url = format!("https://www.bilibili.com/video/{bv_id}");

    let mut command = configured_yt_dlp(&cookie_path);
    command
        .arg("--format")
        .arg("bestaudio")
        .arg("--no-playlist")
        .arg("--quiet")
        .arg("--output")
        .arg(output_template)
        .arg("--print")
        .arg(result_template)
        .arg(video_url);

    let stdout = run_yt_dlp(&mut command)?;

    let json = stdout
        .lines()
        .rev()
        .find_map(|line| line.strip_prefix(RESULT_PREFIX))
        .ok_or_else(|| AudioError::InvalidMetadata("result line is missing".to_owned()))?;

    let parsed: YtDlpAudioInfo = serde_json::from_str(json)
        .map_err(|error| AudioError::InvalidMetadata(error.to_string()))?;

    if !parsed.audio_file_path.is_file() {
        return Err(AudioError::AudioFileMissing(parsed.audio_file_path));
    }

    Ok(AudioInfo {
        audio_file_path: parsed.audio_file_path,
        title: parsed.title,
        uploader: parsed.uploader,
        thumbnail_url: parsed.thumbnail_url,
        duration_seconds: parsed.duration_seconds,
    })
}

pub fn resolve_bilibili_audio(bv_id: &str) -> Result<StreamAudioInfo, AudioError> {
    let cancellation = AtomicBool::new(false);
    resolve_bilibili_audio_cancellable(bv_id, &cancellation)
}

pub fn resolve_bilibili_audio_cancellable(
    bv_id: &str,
    cancellation: &AtomicBool,
) -> Result<StreamAudioInfo, AudioError> {
    resolve_bilibili_audio_cancellable_with_page(bv_id, None, cancellation)
}

pub fn resolve_bilibili_audio_cancellable_with_page(
    bv_id: &str,
    page: Option<u32>,
    cancellation: &AtomicBool,
) -> Result<StreamAudioInfo, AudioError> {
    let bv_id = bv_id.trim();
    if !is_valid_bv_id(bv_id) {
        return Err(AudioError::InvalidBvId(bv_id.to_owned()));
    }

    // 先查 yt-dlp：没有它时提示 cookie 失效会误导用户。
    if !yt_dlp_path().is_file() {
        return Err(AudioError::YtDlpNotFound);
    }
    let cookie_path = bilibili_cookie_path();
    validate_cookie(&cookie_path)?;

    let result_template = format!(
        "{STREAM_RESULT_PREFIX}{{\"audio_url\":%(url)j,\"title\":%(title)j,\"uploader\":%(uploader)j,\"thumbnail_url\":%(thumbnail)j,\"duration_seconds\":%(duration)j}}"
    );
    let video_url = bilibili_video_url(bv_id, page);

    let mut command = configured_yt_dlp(&cookie_path);
    command
        .arg("--format")
        .arg("bestaudio")
        .arg("--no-playlist")
        .arg("--skip-download")
        .arg("--quiet")
        .arg("--print")
        .arg(result_template)
        .arg(video_url);

    let stdout = run_yt_dlp_cancellable(&mut command, cancellation, YT_DLP_TIMEOUT)?;
    let json = stdout
        .lines()
        .rev()
        .find_map(|line| line.strip_prefix(STREAM_RESULT_PREFIX))
        .ok_or_else(|| AudioError::InvalidMetadata("stream result line is missing".to_owned()))?;

    let parsed: YtDlpStreamAudioInfo = serde_json::from_str(json)
        .map_err(|error| AudioError::InvalidMetadata(error.to_string()))?;

    if parsed.audio_url.trim().is_empty() {
        return Err(AudioError::InvalidMetadata(
            "audio stream URL is missing".to_owned(),
        ));
    }

    Ok(StreamAudioInfo {
        measured_lufs: None,
        available_audio_ids: Vec::new(),
        audio_bitrates: Default::default(),
        audio_id: None,
        is_fallback: true,
        audio_url: parsed.audio_url,
        title: parsed.title,
        uploader: parsed.uploader,
        thumbnail_url: parsed.thumbnail_url,
        duration_seconds: parsed.duration_seconds,
        muxed_preview: false,
    })
}

fn bilibili_video_url(bv_id: &str, page: Option<u32>) -> String {
    match page.filter(|page| *page > 0) {
        Some(page) => format!("https://www.bilibili.com/video/{bv_id}?p={page}"),
        None => format!("https://www.bilibili.com/video/{bv_id}"),
    }
}

fn configured_yt_dlp(cookie_path: &Path) -> Command {
    let mut command = Command::new(yt_dlp_path());
    hide_console(&mut command);
    command
        .arg("--add-header")
        .arg(format!("Referer:{BILIBILI_REFERER}"))
        .arg("--add-header")
        .arg(format!("User-Agent:{DESKTOP_USER_AGENT}"))
        .arg("--cookies")
        .arg(cookie_path);
    command
}

/// 正式版是无控制台的 GUI 程序，不隐藏时每次兜底都会弹出黑色窗口。
fn hide_console(command: &mut Command) {
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        command.creation_flags(CREATE_NO_WINDOW);
    }
    #[cfg(not(windows))]
    let _ = command;
}

/// 单文件版 yt-dlp.exe 会再启动一个子进程，只结束引导进程会留下残留。
fn stop_process(child: &mut Child) {
    #[cfg(windows)]
    {
        let mut taskkill = Command::new("taskkill");
        hide_console(&mut taskkill);
        let _ = taskkill
            .args(["/T", "/F", "/PID", &child.id().to_string()])
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .status();
    }
    let _ = child.kill();
    let _ = child.wait();
}

fn run_yt_dlp(command: &mut Command) -> Result<String, AudioError> {
    let output = command.output().map_err(|error| {
        if error.kind() == io::ErrorKind::NotFound {
            AudioError::YtDlpNotFound
        } else {
            AudioError::YtDlpSpawnFailed(error)
        }
    })?;

    evaluate_yt_dlp_output(output.status, &output.stdout, &output.stderr)
}

fn run_yt_dlp_cancellable(
    command: &mut Command,
    cancellation: &AtomicBool,
    timeout: Duration,
) -> Result<String, AudioError> {
    if cancellation.load(Ordering::Acquire) {
        return Err(AudioError::Cancelled);
    }

    command.stdout(Stdio::piped()).stderr(Stdio::piped());
    let mut child = command.spawn().map_err(|error| {
        if error.kind() == io::ErrorKind::NotFound {
            AudioError::YtDlpNotFound
        } else {
            AudioError::YtDlpSpawnFailed(error)
        }
    })?;
    let stdout = child
        .stdout
        .take()
        .expect("piped yt-dlp stdout must be available");
    let stderr = child
        .stderr
        .take()
        .expect("piped yt-dlp stderr must be available");
    let stdout_reader = thread::spawn(move || read_all(stdout));
    let stderr_reader = thread::spawn(move || read_all(stderr));

    let started_at = Instant::now();
    let status = loop {
        let stopped = if cancellation.load(Ordering::Acquire) {
            Some(AudioError::Cancelled)
        } else if started_at.elapsed() >= timeout {
            Some(AudioError::TimedOut)
        } else {
            None
        };
        // 不等读线程：残留子进程可能仍占着管道，读线程会在管道关闭后自行结束。
        if let Some(error) = stopped {
            stop_process(&mut child);
            return Err(error);
        }

        match child.try_wait().map_err(AudioError::YtDlpSpawnFailed)? {
            Some(status) => break status,
            None => thread::sleep(Duration::from_millis(25)),
        }
    };

    let stdout = join_output_reader(stdout_reader)?;
    let stderr = join_output_reader(stderr_reader)?;
    evaluate_yt_dlp_output(status, &stdout, &stderr)
}

fn read_all(mut reader: impl Read) -> io::Result<Vec<u8>> {
    let mut bytes = Vec::new();
    reader.read_to_end(&mut bytes)?;
    Ok(bytes)
}

fn join_output_reader(
    reader: thread::JoinHandle<io::Result<Vec<u8>>>,
) -> Result<Vec<u8>, AudioError> {
    reader
        .join()
        .map_err(|_| {
            AudioError::InvalidMetadata("yt-dlp output reader stopped unexpectedly".to_owned())
        })?
        .map_err(AudioError::YtDlpOutputReadFailed)
}

fn evaluate_yt_dlp_output(
    status: ExitStatus,
    stdout_bytes: &[u8],
    stderr_bytes: &[u8],
) -> Result<String, AudioError> {
    let stdout = String::from_utf8_lossy(stdout_bytes);
    let stderr = String::from_utf8_lossy(stderr_bytes);

    if !status.success() {
        let details = format!("{stdout}\n{stderr}").trim().to_owned();
        #[cfg(debug_assertions)]
        eprintln!(
            "[yt-dlp] exited with code {:?}; raw output:\n{}",
            status.code(),
            details
        );
        let lowercase_details = details.to_ascii_lowercase();
        // 412/-352 是访问受限，与单个视频需要登录分开。
        let restricted = details.contains("HTTP Error 412")
            || details.contains("Precondition Failed")
            || details.contains("by server (412)")
            || details.contains("by server (352)");
        if restricted
            || lowercase_details.contains("sign in")
            || lowercase_details.contains("login required")
            || lowercase_details.contains("cookie")
        {
            return Err(AudioError::CookieRejected { restricted });
        }

        return Err(AudioError::YtDlpFailed {
            code: status.code(),
            details,
        });
    }

    Ok(stdout.into_owned())
}

fn is_valid_bv_id(value: &str) -> bool {
    value.len() == 12
        && value.starts_with("BV")
        && value[2..].bytes().all(|byte| byte.is_ascii_alphanumeric())
}

#[derive(Clone, Copy, Debug, Eq, PartialEq, serde::Serialize)]
#[serde(rename_all = "snake_case")]
pub enum CookieFileStatus {
    Missing,
    Valid,
    Expired,
    Invalid,
}

pub fn inspect_cookie_file_status(path: &Path) -> CookieFileStatus {
    match validate_cookie(path) {
        Ok(()) => CookieFileStatus::Valid,
        Err(AudioError::CookieFileNotFound(_)) => CookieFileStatus::Missing,
        Err(AudioError::CookieExpired) => CookieFileStatus::Expired,
        Err(_) => CookieFileStatus::Invalid,
    }
}

fn validate_cookie(path: &Path) -> Result<(), AudioError> {
    if !path.is_file() {
        return Err(AudioError::CookieFileNotFound(path.to_owned()));
    }

    let contents = fs::read_to_string(path).map_err(AudioError::CookieUnreadable)?;
    let now = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_secs();

    validate_cookie_contents(&contents, now)
}

fn validate_cookie_contents(contents: &str, now: u64) -> Result<(), AudioError> {
    let session = contents.lines().find_map(parse_session_cookie);
    let (expires_at, value) = session.ok_or(AudioError::CookieMissingSession)?;

    if value.trim().is_empty() {
        return Err(AudioError::CookieMissingSession);
    }

    if expires_at != 0 && expires_at <= now {
        return Err(AudioError::CookieExpired);
    }

    Ok(())
}

fn parse_session_cookie(line: &str) -> Option<(u64, &str)> {
    let line = if let Some(value) = line.strip_prefix("#HttpOnly_") {
        value
    } else if line.starts_with('#') {
        return None;
    } else {
        line
    };

    let fields: Vec<&str> = line.split('\t').collect();
    if fields.len() < 7 || !fields[0].ends_with("bilibili.com") || fields[5] != "SESSDATA" {
        return None;
    }

    let expires_at = fields[4].parse().ok()?;
    Some((expires_at, fields[6]))
}

#[cfg(test)]
mod tests {
    #[cfg(debug_assertions)]
    use super::{bilibili_cookie_path, yt_dlp_path};
    use super::{
        is_valid_bv_id, platform_user_data_base, run_yt_dlp_cancellable, user_data_base,
        validate_cookie_contents, AudioError,
    };
    use std::ffi::OsString;
    use std::path::PathBuf;
    use std::process::Command;
    use std::sync::atomic::{AtomicBool, Ordering};
    use std::time::{Duration, Instant};

    #[test]
    fn cookie_status_only_reports_file_health() {
        use super::{inspect_cookie_file_status as inspect, CookieFileStatus::*};
        let path = std::env::temp_dir().join(format!(
            "bili-cookie-{}-{:?}",
            std::process::id(),
            std::thread::current().id()
        ));
        assert_eq!(inspect(&path), Missing);
        for (bytes, status) in [
            (
                &b".bilibili.com\tTRUE\t/\tFALSE\t0\tSESSDATA\tsynthetic"[..],
                Valid,
            ),
            (
                b".bilibili.com\tTRUE\t/\tFALSE\t1\tSESSDATA\tsynthetic",
                Expired,
            ),
            (b"# no session", Invalid),
            (b"\xff", Invalid),
        ] {
            std::fs::write(&path, bytes).unwrap();
            assert_eq!(inspect(&path), status);
        }
        std::fs::remove_file(path).unwrap();
    }

    #[test]
    fn validates_bv_id_shape() {
        assert!(is_valid_bv_id("BV1LAjP61EbF"));
        assert!(!is_valid_bv_id("BV1xxxxxxx"));
        assert!(!is_valid_bv_id("https://www.bilibili.com"));
    }

    #[test]
    #[cfg(debug_assertions)]
    fn debug_runtime_paths_do_not_depend_on_working_directory() {
        let project_root = PathBuf::from(env!("CARGO_MANIFEST_DIR"));
        assert_eq!(bilibili_cookie_path(), project_root.join("cookies.txt"));
        assert_eq!(
            yt_dlp_path(),
            project_root.join("tools").join(if cfg!(windows) {
                "yt-dlp.exe"
            } else {
                "yt-dlp"
            })
        );
    }

    #[test]
    fn desktop_resources_prefer_adjacent_files_and_use_the_right_missing_path() {
        let root = std::env::temp_dir().join(format!("bili-resources-{}", std::process::id()));
        std::fs::create_dir(&root).unwrap();
        let dir = root.join("bin");
        std::fs::create_dir(&dir).unwrap();
        for name in ["cookies.txt", "yt-dlp.exe"] {
            let shared = root.join(name);
            let local = dir.join(name);
            let resolve = |installed| super::select_resource(&dir, &root, installed, name);
            assert_eq!(resolve(false), local);
            assert_eq!(resolve(true), shared);
            std::fs::write(&shared, b"shared").unwrap();
            assert_eq!(resolve(false), shared);
            assert_eq!(resolve(true), shared);
            std::fs::write(&local, b"local").unwrap();
            assert_eq!(resolve(false), local);
            assert_eq!(resolve(true), local);
        }
        std::fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn yt_dlp_override_keeps_absolute_paths_and_resolves_relative_to_exe() {
        let exe = std::env::current_exe().unwrap();
        let resolve = |path| super::desktop_resource("yt-dlp.exe", Some(path));
        let absolute = std::env::temp_dir().join("custom-tool");
        assert_eq!(resolve(absolute.clone().into_os_string()), absolute);
        assert_eq!(
            resolve("custom-tool".into()),
            exe.parent().unwrap().join("custom-tool")
        );
    }

    #[test]
    fn configured_user_data_base_matches_platform_conventions() {
        let appdata = PathBuf::from("appdata-root");
        let home = PathBuf::from("home-root");
        let xdg = PathBuf::from("xdg-root");
        let resolved = platform_user_data_base(
            Some(OsString::from(&appdata)),
            Some(OsString::from(&home)),
            Some(OsString::from(&xdg)),
        )
        .unwrap();

        if cfg!(target_os = "windows") {
            assert_eq!(resolved, appdata);
        } else if cfg!(target_os = "macos") {
            assert_eq!(resolved, home.join("Library").join("Application Support"));
        } else {
            assert_eq!(resolved, xdg);
            assert_eq!(
                platform_user_data_base(
                    Some(OsString::from("appdata-root")),
                    Some(OsString::from(&home)),
                    None,
                ),
                Some(home.join(".local").join("share"))
            );
        }
    }

    #[test]
    fn user_data_base_does_not_panic() {
        assert!(std::panic::catch_unwind(user_data_base).is_ok());
    }

    #[test]
    fn rejects_cookie_without_session() {
        let result =
            validate_cookie_contents(".bilibili.com\tTRUE\t/\tFALSE\t0\tbuvid3\tvalue", 100);
        assert!(matches!(result, Err(AudioError::CookieMissingSession)));
    }

    #[test]
    fn rejects_expired_session_cookie() {
        let cookie = "#HttpOnly_.bilibili.com\tTRUE\t/\tFALSE\t99\tSESSDATA\tvalue";
        let result = validate_cookie_contents(cookie, 100);
        assert!(matches!(result, Err(AudioError::CookieExpired)));
    }

    #[test]
    fn skips_starting_yt_dlp_when_already_cancelled() {
        let cancelled = AtomicBool::new(true);
        let mut command = Command::new("an-executable-that-does-not-exist");
        let result = run_yt_dlp_cancellable(&mut command, &cancelled, Duration::MAX);
        assert!(matches!(result, Err(AudioError::Cancelled)));
    }

    // 父进程等待的子进程继承输出管道并继续运行，与单文件版 yt-dlp.exe 相同。
    fn command_with_lingering_child() -> Command {
        let mut command;
        if cfg!(windows) {
            command = Command::new("cmd");
            command.args(["/C", "ping -n 11 127.0.0.1"]);
        } else {
            command = Command::new("sh");
            command.args(["-c", "sleep 10 & wait"]);
        }
        command
    }

    #[test]
    fn cancelling_yt_dlp_does_not_wait_for_its_lingering_child() {
        let cancelled = AtomicBool::new(false);
        let started_at = Instant::now();
        let result = std::thread::scope(|scope| {
            scope.spawn(|| {
                std::thread::sleep(Duration::from_millis(1500));
                cancelled.store(true, Ordering::Release);
            });
            run_yt_dlp_cancellable(
                &mut command_with_lingering_child(),
                &cancelled,
                Duration::MAX,
            )
        });
        assert!(matches!(result, Err(AudioError::Cancelled)));
        assert!(started_at.elapsed() < Duration::from_secs(6));
    }

    #[test]
    fn yt_dlp_that_never_exits_is_stopped_at_the_deadline() {
        let started_at = Instant::now();
        let result = run_yt_dlp_cancellable(
            &mut command_with_lingering_child(),
            &AtomicBool::new(false),
            Duration::from_millis(1500),
        );
        assert!(matches!(result, Err(AudioError::TimedOut)));
        assert!(started_at.elapsed() < Duration::from_secs(6));
    }
}
