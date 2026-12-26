//! 所有对外请求的客户端都从这里开始，平台差异只写一处。

/// 电脑用系统证书校验，行为和 `reqwest::Client::builder()` 相同。
#[cfg(not(target_os = "android"))]
pub(crate) fn client_builder() -> reqwest::ClientBuilder {
    reqwest::Client::builder()
}

/// 安卓不用 reqwest 默认的系统校验：它要额外的 Kotlin 组件，还会把查不到吊销信息的证书当成已吊销，
/// 不带 OCSP 地址的网站（例如 Let's Encrypt 签发的）都会连不上。这里直接信任系统自带的根证书。
#[cfg(target_os = "android")]
pub(crate) fn client_builder() -> reqwest::ClientBuilder {
    reqwest::Client::builder().tls_certs_only(system_roots().iter().cloned())
}

#[cfg(target_os = "android")]
pub(crate) fn system_roots() -> &'static [reqwest::Certificate] {
    static ROOTS: std::sync::OnceLock<Vec<reqwest::Certificate>> = std::sync::OnceLock::new();
    ROOTS.get_or_init(|| {
        // 安卓 14 起证书随系统组件更新，放在前一个目录。
        let roots = [
            "/apex/com.android.conscrypt/cacerts",
            "/system/etc/security/cacerts",
        ]
        .into_iter()
        .map(read_roots)
        .find(|roots| !roots.is_empty())
        .unwrap_or_default();
        let builds = |roots: &[reqwest::Certificate]| {
            reqwest::Client::builder()
                .tls_certs_only(roots.iter().cloned())
                .build()
                .is_ok()
        };
        if builds(&roots) {
            return roots;
        }
        // 厂商改过的系统里可能混着解析不了的证书，挑出来，别让所有请求都失败。
        roots
            .into_iter()
            .filter(|root| builds(std::slice::from_ref(root)))
            .collect()
    })
}

#[cfg(target_os = "android")]
fn read_roots(directory: &str) -> Vec<reqwest::Certificate> {
    let Ok(entries) = std::fs::read_dir(directory) else {
        return Vec::new();
    };
    entries
        .filter_map(|entry| std::fs::read(entry.ok()?.path()).ok())
        .filter_map(|pem| reqwest::Certificate::from_pem(&pem).ok())
        .collect()
}
