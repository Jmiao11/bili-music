use super::SyncConfig;
use reqwest::header::{CONTENT_LENGTH, CONTENT_TYPE, ETAG, IF_MATCH, LAST_MODIFIED};
use reqwest::{Client, Method, StatusCode};
use std::time::Duration;

pub(crate) const REMOTE_FILE: &str = "bili-music-sync.json";

pub(crate) struct Fetch {
    pub(crate) bytes: Option<Vec<u8>>,
    pub(crate) etag: Option<String>,
    pub(crate) modified: String,
    pub(crate) size: u64,
}

/// 云端文件的元数据（PROPFIND Depth:0 的结果）。
/// 坚果云的 PROPFIND 不返回 ETag，只给大小和修改时间，所以两者都留着。
pub(crate) struct Meta {
    pub(crate) exists: bool,
    pub(crate) etag: String,
    pub(crate) modified: String,
    pub(crate) size: u64,
}

pub(crate) enum PutResult {
    Ok(Option<String>),
    PreconditionFailed,
}

pub(crate) struct Remote {
    client: Client,
    directory_url: String,
    file_url: String,
    username: String,
    password: String,
}

fn net_error(error: reqwest::Error) -> String {
    if error.is_timeout() {
        "连接云端超时。".to_owned()
    } else if error.is_connect() {
        "无法连接云端，请检查网络与服务器地址。".to_owned()
    } else {
        "请求云端失败。".to_owned()
    }
}

impl Remote {
    pub(crate) fn new(config: &SyncConfig) -> Result<Self, String> {
        let client = Client::builder().timeout(Duration::from_secs(12));
        let client = crate::net_tls::configure(client)
            .build()
            .map_err(|_| "无法创建网络客户端。".to_owned())?;
        let base = config.url.trim().trim_end_matches('/');
        if base.is_empty() {
            return Err("请填写云端 WebDAV 地址。".to_owned());
        }
        let directory_url = base.to_owned();
        let file_url = format!("{directory_url}/{}", REMOTE_FILE);
        Ok(Self {
            client,
            directory_url,
            file_url,
            username: config.username.clone(),
            password: config.password.clone(),
        })
    }

    /// 只取元数据：PROPFIND Depth:0，返回 ETag，不下载正文。
    /// 坚果云支持这个请求；HEAD 不返回 ETag，条件 GET 也不回 304，所以用它。
    pub(crate) async fn probe(&self) -> Result<Meta, String> {
        let method = Method::from_bytes(b"PROPFIND").map_err(|_| "请求方式无效。".to_owned())?;
        let response = self
            .client
            .request(method, &self.file_url)
            .basic_auth(&self.username, Some(&self.password))
            .header("Depth", "0")
            .header(CONTENT_TYPE, "application/xml; charset=utf-8")
            .body(PROPFIND_BODY)
            .send()
            .await
            .map_err(net_error)?;
        match response.status() {
            StatusCode::MULTI_STATUS | StatusCode::OK => {
                let text = response.text().await.map_err(net_error)?;
                Ok(Meta {
                    exists: true,
                    etag: xml_value(&text, "getetag").unwrap_or_default(),
                    modified: xml_value(&text, "getlastmodified").unwrap_or_default(),
                    size: xml_value(&text, "getcontentlength")
                        .and_then(|value| value.parse::<u64>().ok())
                        .unwrap_or(0),
                })
            }
            StatusCode::NOT_FOUND => Ok(Meta {
                exists: false,
                etag: String::new(),
                modified: String::new(),
                size: 0,
            }),
            StatusCode::UNAUTHORIZED | StatusCode::FORBIDDEN => {
                Err("账号或应用密码不正确，或没有该目录的权限。".to_owned())
            }
            status => Err(format!("云端返回错误：{}。", status.as_u16())),
        }
    }

    pub(crate) async fn get(&self) -> Result<Fetch, String> {
        let response = self
            .client
            .get(&self.file_url)
            .basic_auth(&self.username, Some(&self.password))
            .send()
            .await
            .map_err(net_error)?;
        match response.status() {
            StatusCode::OK => {
                let etag = header_etag(&response);
                let modified = header_text(&response, LAST_MODIFIED);
                let size = header_size(&response);
                let bytes = response.bytes().await.map_err(net_error)?;
                Ok(Fetch {
                    bytes: Some(bytes.to_vec()),
                    etag,
                    modified,
                    size,
                })
            }
            StatusCode::NOT_FOUND => Ok(Fetch {
                bytes: None,
                etag: None,
                modified: String::new(),
                size: 0,
            }),
            StatusCode::UNAUTHORIZED | StatusCode::FORBIDDEN => {
                Err("账号或应用密码不正确，或没有该目录的权限。".to_owned())
            }
            status => Err(format!("云端返回错误：{}。", status.as_u16())),
        }
    }

    /// 创建同步目录；已存在时服务器返回 405，视为成功。
    pub(crate) async fn ensure_directory(&self) -> Result<(), String> {
        let method = Method::from_bytes(b"MKCOL").map_err(|_| "请求方式无效。".to_owned())?;
        let response = self
            .client
            .request(method, &self.directory_url)
            .basic_auth(&self.username, Some(&self.password))
            .send()
            .await
            .map_err(net_error)?;
        match response.status() {
            StatusCode::CREATED | StatusCode::OK | StatusCode::NO_CONTENT
            | StatusCode::METHOD_NOT_ALLOWED => Ok(()),
            StatusCode::CONFLICT => Err("云端路径无效：请检查服务器地址与目录名。".to_owned()),
            StatusCode::UNAUTHORIZED | StatusCode::FORBIDDEN => {
                Err("账号或应用密码不正确，或没有该目录的权限。".to_owned())
            }
            status => Err(format!("创建云端目录失败：{}。", status.as_u16())),
        }
    }

    pub(crate) async fn put(
        &self,
        bytes: &[u8],
        if_match: Option<&str>,
    ) -> Result<PutResult, String> {
        let mut request = self
            .client
            .put(&self.file_url)
            .basic_auth(&self.username, Some(&self.password))
            .header(CONTENT_TYPE, "application/json")
            .body(bytes.to_vec());
        if let Some(tag) = if_match {
            request = request.header(IF_MATCH, tag);
        }
        let response = request.send().await.map_err(net_error)?;
        match response.status() {
            StatusCode::OK | StatusCode::CREATED | StatusCode::NO_CONTENT => {
                Ok(PutResult::Ok(header_etag(&response)))
            }
            StatusCode::PRECONDITION_FAILED => Ok(PutResult::PreconditionFailed),
            StatusCode::UNAUTHORIZED | StatusCode::FORBIDDEN => {
                Err("账号或应用密码不正确，或没有该目录的权限。".to_owned())
            }
            StatusCode::INSUFFICIENT_STORAGE => Err("云端空间不足，无法上传。".to_owned()),
            status => Err(format!("上传云端失败：{}。", status.as_u16())),
        }
    }
}

fn header_etag(response: &reqwest::Response) -> Option<String> {
    response
        .headers()
        .get(ETAG)
        .and_then(|value| value.to_str().ok())
        .map(str::to_owned)
}

fn header_text(response: &reqwest::Response, name: reqwest::header::HeaderName) -> String {
    response
        .headers()
        .get(name)
        .and_then(|value| value.to_str().ok())
        .unwrap_or_default()
        .to_owned()
}

fn header_size(response: &reqwest::Response) -> u64 {
    response
        .headers()
        .get(CONTENT_LENGTH)
        .and_then(|value| value.to_str().ok())
        .and_then(|value| value.parse().ok())
        .unwrap_or(0)
}

const PROPFIND_BODY: &str = concat!(
    "<?xml version=\"1.0\" encoding=\"utf-8\"?>",
    "<d:propfind xmlns:d=\"DAV:\"><d:prop>",
    "<d:getetag/><d:getcontentlength/><d:getlastmodified/>",
    "</d:prop></d:propfind>"
);

/// 从 Multistatus XML 里取第一个同名标签的文本，够用即可，不引入 XML 依赖。
fn xml_value(xml: &str, tag: &str) -> Option<String> {
    let open = format!(":{}>", tag);
    let start = xml.find(&open)? + open.len();
    let rest = &xml[start..];
    let end = rest.find('<')?;
    Some(rest[..end].trim().to_owned())
}
