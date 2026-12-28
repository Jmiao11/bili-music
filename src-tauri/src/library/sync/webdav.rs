use super::bundle::REMOTE_SYNC_FILE;
use super::config::SyncTarget;
use super::scheduler::RequestBudget;
use reqwest::header::{
    HeaderName, CONTENT_LENGTH, CONTENT_TYPE, ETAG, IF_MATCH, IF_NONE_MATCH, LAST_MODIFIED,
};
use reqwest::{Client, Method, RequestBuilder, Response, StatusCode, Url};
use std::fmt;
use std::time::Duration;

const WEBDAV_CONNECT_TIMEOUT: Duration = Duration::from_secs(10);
const WEBDAV_REQUEST_TIMEOUT: Duration = Duration::from_secs(60);
const MAX_WEBDAV_RESPONSE_BYTES: usize = 8 * 1024 * 1024;
const RESPONSE_TOO_LARGE: &str = "WebDAV 响应超过 8 MB。";
const PROPFIND_BODY: &str = concat!(
    "<?xml version=\"1.0\" encoding=\"utf-8\"?>",
    "<propfind xmlns=\"DAV:\"><prop>",
    "<getetag/><getcontentlength/><getlastmodified/>",
    "</prop></propfind>"
);

#[derive(Default, PartialEq, Eq)]
pub(super) struct RemoteMetadata {
    pub(super) etag: Option<String>,
    pub(super) last_modified: Option<String>,
    pub(super) size: Option<u64>,
}

pub(super) struct RemoteFile {
    pub(super) bytes: Vec<u8>,
    pub(super) metadata: RemoteMetadata,
}

pub(super) enum PutResult {
    Ok(RemoteMetadata),
    PreconditionFailed,
}

pub(super) enum PutCondition<'a> {
    IfMatch(&'a str),
    IfNoneMatch,
    Unconditional,
}

#[derive(Debug)]
pub(super) enum SyncError {
    Other(String),
    Http(StatusCode),
    BudgetExhausted,
}

impl SyncError {
    pub(super) fn is_auth(&self) -> bool {
        matches!(
            self,
            Self::Http(StatusCode::UNAUTHORIZED | StatusCode::FORBIDDEN)
        )
    }
}

impl From<String> for SyncError {
    fn from(message: String) -> Self {
        Self::Other(message)
    }
}

impl fmt::Display for SyncError {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::Other(message) => formatter.write_str(message),
            Self::Http(status) => formatter.write_str(&http_error(*status)),
            Self::BudgetExhausted => formatter.write_str("自动同步请求已达到上限。"),
        }
    }
}

pub(super) struct WebDav<'a> {
    client: Client,
    directories: Vec<Url>,
    directory_url: Url,
    file_url: Url,
    username: String,
    password: String,
    budget: Option<(&'a RequestBudget, bool)>,
}

impl<'a> WebDav<'a> {
    pub(super) fn new(target: SyncTarget, password: String) -> Result<Self, String> {
        let client = crate::http::client_builder()
            .redirect(reqwest::redirect::Policy::none())
            .retry(reqwest::retry::never())
            .connect_timeout(WEBDAV_CONNECT_TIMEOUT)
            .timeout(WEBDAV_REQUEST_TIMEOUT);
        #[cfg(test)]
        let client = client.no_proxy();
        let client = client
            .build()
            .map_err(|_| "无法创建 WebDAV 客户端。".to_owned())?;
        let mut directory_url = target.base_url;
        let mut directories = Vec::new();
        for part in target.remote_dir.split('/').filter(|part| !part.is_empty()) {
            directory_url
                .path_segments_mut()
                .expect("validated WebDAV URL")
                .pop_if_empty()
                .push(part);
            directories.push(directory_url.clone());
        }
        let mut file_url = directory_url.clone();
        file_url
            .path_segments_mut()
            .expect("validated WebDAV URL")
            .pop_if_empty()
            .push(REMOTE_SYNC_FILE);
        Ok(Self {
            client,
            directories,
            directory_url,
            file_url,
            username: target.username,
            password,
            budget: None,
        })
    }

    pub(super) fn with_budget(mut self, budget: &'a RequestBudget, limited: bool) -> Self {
        self.budget = Some((budget, limited));
        self
    }

    async fn send(&self, request: RequestBuilder) -> Result<Response, SyncError> {
        let request = request.build().map_err(network_error)?;
        if let Some((budget, limited)) = self.budget {
            budget.charge(limited)?;
        }
        Ok(self.client.execute(request).await.map_err(network_error)?)
    }

    fn request(&self, method: Method, url: &Url) -> RequestBuilder {
        self.client
            .request(method, url.clone())
            .basic_auth(&self.username, Some(&self.password))
    }

    pub(super) async fn get(&self) -> Result<Option<RemoteFile>, SyncError> {
        let response = self.send(self.request(Method::GET, &self.file_url)).await?;
        match response.status() {
            StatusCode::NOT_FOUND => Ok(None),
            StatusCode::OK => {
                let mut metadata = self.metadata(&response);
                let bytes = bounded_body(response).await?;
                metadata.size = Some(bytes.len() as u64);
                Ok(Some(RemoteFile { bytes, metadata }))
            }
            status => Err(SyncError::Http(status)),
        }
    }

    pub(super) async fn put(
        &self,
        bytes: Vec<u8>,
        condition: PutCondition<'_>,
    ) -> Result<PutResult, SyncError> {
        let size = bytes.len() as u64;
        let request = self
            .request(Method::PUT, &self.file_url)
            .header(CONTENT_TYPE, "application/json")
            .body(bytes);
        let request = match condition {
            PutCondition::IfMatch(etag) => request.header(IF_MATCH, etag),
            PutCondition::IfNoneMatch => request.header(IF_NONE_MATCH, "*"),
            PutCondition::Unconditional => request,
        };
        let response = self.send(request).await?;
        match response.status() {
            StatusCode::OK | StatusCode::CREATED | StatusCode::NO_CONTENT => {
                let mut metadata = self.metadata(&response);
                let body = bounded_body(response).await?;
                if html_response(&body) {
                    return Err(
                        "WebDAV 返回了网页，无法确认上传结果，请检查登录状态后重新同步。"
                            .to_owned()
                            .into(),
                    );
                }
                metadata.size = Some(size);
                Ok(PutResult::Ok(metadata))
            }
            StatusCode::PRECONDITION_FAILED => Ok(PutResult::PreconditionFailed),
            status => Err(SyncError::Http(status)),
        }
    }

    pub(super) async fn ensure_directory(&self) -> Result<(), SyncError> {
        for directory in &self.directories {
            let response = self
                .send(self.request(
                    Method::from_bytes(b"MKCOL").expect("valid MKCOL method"),
                    directory,
                ))
                .await?;
            match response.status() {
                StatusCode::OK
                | StatusCode::CREATED
                | StatusCode::NO_CONTENT
                | StatusCode::METHOD_NOT_ALLOWED => {}
                status => return Err(SyncError::Http(status)),
            }
        }
        Ok(())
    }

    pub(super) async fn probe(&self) -> Result<Option<RemoteMetadata>, SyncError> {
        self.probe_at(&self.file_url).await
    }

    pub(super) async fn probe_directory(&self) -> Result<Option<RemoteMetadata>, SyncError> {
        self.probe_at(&self.directory_url).await
    }

    async fn probe_at(&self, url: &Url) -> Result<Option<RemoteMetadata>, SyncError> {
        let response = self
            .send(
                self.request(
                    Method::from_bytes(b"PROPFIND").expect("valid PROPFIND method"),
                    url,
                )
                .header("Depth", "0")
                .header(CONTENT_TYPE, "application/xml; charset=utf-8")
                .body(PROPFIND_BODY),
            )
            .await?;
        match response.status() {
            StatusCode::NOT_FOUND => Ok(None),
            StatusCode::OK | StatusCode::MULTI_STATUS => {
                let bytes = bounded_body(response).await?;
                let xml = std::str::from_utf8(&bytes)
                    .map_err(|_| "WebDAV 元数据格式无效。".to_owned())?;
                Ok(Some(xml_metadata(xml)))
            }
            status => Err(SyncError::Http(status)),
        }
    }

    pub(super) fn redact_cursor(&self, mut metadata: RemoteMetadata) -> RemoteMetadata {
        metadata.etag = metadata
            .etag
            .filter(|value| !value.contains(&self.password));
        metadata.last_modified = metadata
            .last_modified
            .filter(|value| !value.contains(&self.password));
        metadata
    }

    fn metadata(&self, response: &Response) -> RemoteMetadata {
        RemoteMetadata {
            etag: header_text(response, ETAG),
            last_modified: header_text(response, LAST_MODIFIED),
            size: header_length(response),
        }
    }
}

fn header_text(response: &Response, name: HeaderName) -> Option<String> {
    response
        .headers()
        .get(name)?
        .to_str()
        .ok()
        .filter(|value| !value.is_empty())
        .map(str::to_owned)
}

fn header_length(response: &Response) -> Option<u64> {
    response
        .headers()
        .get(CONTENT_LENGTH)?
        .to_str()
        .ok()?
        .parse()
        .ok()
}

fn html_response(bytes: &[u8]) -> bool {
    let body = bytes
        .strip_prefix(&[0xef, 0xbb, 0xbf])
        .unwrap_or(bytes)
        .trim_ascii_start();
    [b"<!doctype html".as_slice(), b"<html", b"<head", b"<body"]
        .iter()
        .any(|tag| {
            body.get(..tag.len())
                .is_some_and(|s| s.eq_ignore_ascii_case(tag))
                && body
                    .get(tag.len())
                    .is_some_and(|b| *b == b'>' || b.is_ascii_whitespace())
        })
}

#[cfg(test)]
#[test]
fn only_obvious_html_is_rejected() {
    for body in [
        "",
        "   ",
        "OK",
        "{}",
        "<header>ok</header>",
        "<multistatus/>",
        "plain html",
    ] {
        assert!(!html_response(body.as_bytes()), "{body}");
    }
    for body in [
        "<html>",
        "  <!DOCTYPE HTML>",
        "<HTML lang='zh'>",
        "\u{feff}\n<body>",
    ] {
        assert!(html_response(body.as_bytes()), "{body}");
    }
}

async fn bounded_body(mut response: Response) -> Result<Vec<u8>, String> {
    if header_length(&response).is_some_and(|size| size > MAX_WEBDAV_RESPONSE_BYTES as u64) {
        return Err(RESPONSE_TOO_LARGE.to_owned());
    }
    let mut bytes = Vec::new();
    while let Some(chunk) = response.chunk().await.map_err(network_error)? {
        if chunk.len() > MAX_WEBDAV_RESPONSE_BYTES - bytes.len() {
            return Err(RESPONSE_TOO_LARGE.to_owned());
        }
        bytes.extend_from_slice(&chunk);
    }
    Ok(bytes)
}

fn xml_metadata(mut xml: &str) -> RemoteMetadata {
    let mut metadata = RemoteMetadata::default();
    while let Some((_, after_open)) = xml.split_once('<') {
        if let Some(comment) = after_open.strip_prefix("!--") {
            let Some((_, rest)) = comment.split_once("-->") else {
                break;
            };
            xml = rest;
            continue;
        }
        let Some((tag, after_tag)) = after_open.split_once('>') else {
            break;
        };
        xml = after_tag;
        if tag.starts_with(['/', '!', '?']) || tag.ends_with('/') {
            continue;
        }
        let Some(name) = tag.split_ascii_whitespace().next() else {
            continue;
        };
        let local_name = name.rsplit(':').next().expect("tag has a local name");
        let Some((value, close)) = after_tag.split_once('<') else {
            continue;
        };
        let Some((closing_tag, _)) = close.strip_prefix('/').and_then(|tag| tag.split_once('>'))
        else {
            continue;
        };
        if !closing_tag.trim_end().eq_ignore_ascii_case(name) {
            continue;
        }
        if local_name.eq_ignore_ascii_case("getetag") {
            metadata.etag = Some(html_escape::decode_html_entities(value.trim()).into_owned());
        } else if local_name.eq_ignore_ascii_case("getlastmodified") {
            metadata.last_modified = Some(value.trim().to_owned());
        } else if local_name.eq_ignore_ascii_case("getcontentlength") {
            metadata.size = value.trim().parse().ok();
        }
    }
    metadata
}

fn network_error(error: reqwest::Error) -> String {
    if error.is_timeout() {
        "WebDAV 请求超时。".to_owned()
    } else {
        "WebDAV 请求失败，请检查连接。".to_owned()
    }
}

fn http_error(status: StatusCode) -> String {
    let reason = if status.is_redirection() {
        "WebDAV 服务器返回重定向"
    } else if matches!(status, StatusCode::UNAUTHORIZED | StatusCode::FORBIDDEN) {
        "WebDAV 用户名或密码无效，或没有访问权限"
    } else {
        "WebDAV 服务器返回错误"
    };
    format!("{reason}（HTTP {}）。", status.as_u16())
}
