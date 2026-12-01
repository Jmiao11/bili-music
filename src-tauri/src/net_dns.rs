//! reqwest 的自建 DNS 解析器。
//!
//! 安卓容器里 reqwest 内置的 `GaiResolver` 会在解析阶段永久阻塞（表现为 HTTP 请求永不返回，
//! 连 `.timeout()` 都不触发）。同样的域名用 `std::net::ToSocketAddrs` 解析只要几毫秒，
//! 所以这里把域名解析改成调用系统解析器，并放到阻塞线程池里执行。

use std::io;
use std::net::{SocketAddr, ToSocketAddrs};
use std::sync::Arc;

use reqwest::dns::{Addrs, Name, Resolve, Resolving};

#[cfg_attr(not(target_os = "android"), allow(dead_code))]
pub(crate) struct SystemResolver;

impl Resolve for SystemResolver {
    fn resolve(&self, name: Name) -> Resolving {
        let host = name.as_str().to_string();
        Box::pin(async move {
            let resolved = tokio::task::spawn_blocking(move || {
                (host.as_str(), 0u16).to_socket_addrs().map(|addrs| {
                    addrs
                        .filter(|addr| matches!(addr, SocketAddr::V4(_)))
                        .collect::<Vec<SocketAddr>>()
                })
            })
            .await
            .map_err(|error| boxed_error(&error.to_string()))?
            .map_err(|error| boxed_error(&error.to_string()))?;
            if resolved.is_empty() {
                return Err(boxed_error("system resolver returned no IPv4 address"));
            }
            Ok(Box::new(resolved.into_iter()) as Addrs)
        })
    }
}

#[cfg_attr(not(target_os = "android"), allow(dead_code))]
fn boxed_error(message: &str) -> Box<dyn std::error::Error + Send + Sync> {
    Box::new(io::Error::other(message.to_string()))
}

/// 供客户端构建处使用：动态分发的解析器实例。
#[cfg_attr(not(target_os = "android"), allow(dead_code))]
pub(crate) fn resolver() -> Arc<SystemResolver> {
    Arc::new(SystemResolver)
}
