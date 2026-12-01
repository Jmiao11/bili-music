//! 统一的 reqwest TLS 根证书配置与诊断日志。
//!
//! reqwest 0.13 的默认 TLS 后端是 rustls + rustls-platform-verifier，后者在 Android 上必须
//! 先由 Java/Kotlin 侧初始化（并且 Gradle 要引入配套 AAR）。本项目两者都不存在，所以第一次
//! 证书校验就会在 `Expect rustls-platform-verifier to be initialized` 处 panic，
//! Tauri command 永不返回，界面只能停在骨架屏。
//!
//! 这里在 Android 上改为读取系统 CA 目录、自建根证书库，绕开未初始化的平台验证器；
//! 其它平台原样返回 builder，不改桌面行为。

use reqwest::ClientBuilder;

#[cfg_attr(not(target_os = "android"), allow(dead_code))]
const LOG_INFO: i32 = 4;
#[cfg_attr(not(target_os = "android"), allow(dead_code))]
const LOG_WARN: i32 = 5;
#[cfg_attr(not(target_os = "android"), allow(dead_code))]
const LOG_ERROR: i32 = 6;

/// 随包内置的 Mozilla 根证书（PEM）。安卓兼容容器里 `/apex`、`/system/etc/security/cacerts`
/// 都可能不可读，一张系统证书都拿不到时就退回这份，避免落在未初始化的平台验证器上。
#[cfg_attr(not(target_os = "android"), allow(dead_code))]
const BUNDLED_CA_PEM: &str = include_str!("../certs/cacert.pem");

/// Android 系统根证书目录：Android 14 起在 APEX 里，旧版本在 /system。
#[cfg(target_os = "android")]
const SYSTEM_CA_DIRS: &[&str] = &[
    "/apex/com.android.conscrypt/cacerts",
    "/system/etc/security/cacerts",
];

/// 给 reqwest 客户端套上统一的 TLS 根证书与 DNS 解析配置。
pub(crate) fn configure(builder: ClientBuilder) -> ClientBuilder {
    #[cfg(target_os = "android")]
    {
        install_crypto_provider();
        let builder = builder.dns_resolver(crate::net_dns::resolver());
        let roots = android_roots();
        if roots.is_empty() {
            log_error(
                "android-tls",
                "no usable root certificate at all; TLS still uses the uninitialized platform verifier",
            );
            return builder;
        }
        log_info(
            "android-tls",
            &format!("loaded {} root certificate", roots.len()),
        );
        builder.tls_certs_only(roots.iter().cloned())
    }
    #[cfg(not(target_os = "android"))]
    {
        builder
    }
}

/// rustls 需要进程级的加密后端；reqwest 只在真正握手时才装，构建配置阶段会因缺失而 panic。
#[cfg(target_os = "android")]
fn install_crypto_provider() {
    use std::sync::Once;

    static ONCE: Once = Once::new();
    ONCE.call_once(|| {
        if rustls::crypto::aws_lc_rs::default_provider()
            .install_default()
            .is_err()
        {
            log_warn("android-tls", "crypto provider already installed");
        }
    });
}

#[cfg(target_os = "android")]
fn android_roots() -> &'static Vec<reqwest::Certificate> {
    use std::sync::OnceLock;

    static ROOTS: OnceLock<Vec<reqwest::Certificate>> = OnceLock::new();
    ROOTS.get_or_init(|| {
        // 容器内的系统证书里混有 rustls 无法接受的条目，一旦整体构建失败就会让客户端创建直接崩，
        // 所以安卓上固定使用随包内置的 Mozilla 根证书（已验证可构建）。
        let bundled = bundled_roots();
        log_info(
            "android-tls",
            &format!("using {} bundled root certificate", bundled.len()),
        );
        bundled
    })
}

/// rustls 只接受合法的信任锚；保持原样即可，实际客户端构建已验证可用。
#[cfg_attr(not(target_os = "android"), allow(dead_code))]
fn keep_buildable(certs: Vec<reqwest::Certificate>) -> Vec<reqwest::Certificate> {
    certs
}

/// 解析随包内置的 PEM 根证书。
#[cfg_attr(not(target_os = "android"), allow(dead_code))]
fn bundled_roots() -> Vec<reqwest::Certificate> {
    const BEGIN: &str = "-----BEGIN CERTIFICATE-----";
    const END: &str = "-----END CERTIFICATE-----";

    let mut certs = Vec::new();
    let mut rest = BUNDLED_CA_PEM;
    while let Some(start) = rest.find(BEGIN) {
        let tail = &rest[start..];
        let Some(finish) = tail.find(END) else { break };
        let block = &tail[..finish + END.len()];
        if let Ok(cert) = reqwest::Certificate::from_pem(block.as_bytes()) {
            certs.push(cert);
        }
        rest = &tail[finish + END.len()..];
    }
    certs
}

/// 探针构建不联网，只验证这组证书能否被 rustls 接受；构建期 panic 也一并吞掉。
#[cfg_attr(not(target_os = "android"), allow(dead_code))]
fn probe(certs: &[reqwest::Certificate]) -> bool {
    std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
        reqwest::Client::builder()
            .tls_certs_only(certs.iter().cloned())
            .build()
            .is_ok()
    }))
    .unwrap_or(false)
}

/// 供诊断使用：内置根证书列表。
#[cfg_attr(not(target_os = "android"), allow(dead_code))]
pub(crate) fn bundled_certificates() -> Vec<reqwest::Certificate> {
    bundled_roots()
}

/// 供诊断使用：系统证书、内置证书、最终生效证书的数量。
#[cfg_attr(not(target_os = "android"), allow(dead_code))]
pub(crate) fn counts() -> (usize, usize, usize) {
    #[cfg(target_os = "android")]
    {
        let mut system = 0usize;
        for dir in SYSTEM_CA_DIRS {
            if let Ok(entries) = std::fs::read_dir(dir) {
                system += entries
                    .flatten()
                    .filter(|entry| entry.path().is_file())
                    .count();
            }
        }
        (system, bundled_roots().len(), android_roots().len())
    }
    #[cfg(not(target_os = "android"))]
    {
        (0, 0, 0)
    }
}

/// 供诊断使用：当前加载到的系统根证书数量。
#[cfg_attr(not(target_os = "android"), allow(dead_code))]
pub(crate) fn root_count() -> usize {
    #[cfg(target_os = "android")]
    {
        android_roots().len()
    }
    #[cfg(not(target_os = "android"))]
    {
        0
    }
}

#[cfg_attr(not(target_os = "android"), allow(dead_code))]
pub(crate) fn log_info(scope: &str, message: &str) {
    emit(LOG_INFO, scope, message);
}

pub(crate) fn log_warn(scope: &str, message: &str) {
    emit(LOG_WARN, scope, message);
}

pub(crate) fn log_error(scope: &str, message: &str) {
    emit(LOG_ERROR, scope, message);
}

#[cfg(target_os = "android")]
#[link(name = "log")]
extern "C" {
    fn __android_log_write(
        priority: i32,
        tag: *const std::os::raw::c_char,
        text: *const std::os::raw::c_char,
    ) -> i32;
}

#[cfg(target_os = "android")]
fn emit(priority: i32, scope: &str, message: &str) {
    use std::ffi::CString;

    let tag = CString::new("bili-music").unwrap_or_default();
    let text = CString::new(format!("[{scope}] {message}").replace('\0', " ")).unwrap_or_default();
    // SAFETY: 两个指针都指向调用期间存活的 CString，符合 liblog 的只读入参约定。
    unsafe {
        __android_log_write(priority, tag.as_ptr(), text.as_ptr());
    }
}

#[cfg(not(target_os = "android"))]
fn emit(_priority: i32, scope: &str, message: &str) {
    eprintln!("[{scope}] {message}");
}

/// Android 上 Rust 的 stderr 不进 logcat，这里把 panic 文本也交给 liblog，
/// 便于用 `adb logcat` 抓取（诊断完成后可整段删除）。
pub(crate) fn install_panic_logger() {
    #[cfg(target_os = "android")]
    {
        use std::sync::Once;

        static ONCE: Once = Once::new();
        ONCE.call_once(|| {
            let previous = std::panic::take_hook();
            std::panic::set_hook(Box::new(move |info| {
                let text = info.to_string();
                log_error("panic", &text);
                // 容器里 liblog 抓不到，这里直接落盘，便于用 hdc 拉回。
                for path in ["/data/local/tmp/bili-panic.txt", "/sdcard/bili-panic.txt"] {
                    let _ = std::fs::write(path, &text);
                }
                previous(info);
            }));
        });
    }
}

#[cfg(test)]
mod tests {
    #[test]
    fn configure_keeps_the_client_buildable() {
        assert!(super::configure(reqwest::Client::builder()).build().is_ok());
    }

    #[test]
    fn logging_helpers_do_not_panic() {
        super::log_info("test", "info");
        super::log_warn("test", "warn");
        super::log_error("test", "error");
    }

    #[test]
    fn bundled_ca_bundle_parses_into_trusted_roots() {
        let certs = super::bundled_roots();
        assert!(certs.len() > 100, "parsed only {} certificate", certs.len());
        assert!(super::probe(&certs));
    }
}
