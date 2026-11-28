use super::SyncConfig;
use reqwest::header::{CONTENT_TYPE, ETAG, IF_MATCH};
use reqwest::{Client, Method, StatusCode};
use std::time::Duration;

pub(crate) const REMOTE_FILE: &str = "bili-music-sync.json";

pub(crate) struct Fetch {
    pub(crate) bytes: Option<Vec<u8>>,
    pub(crate) etag: Option<String>,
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
        let client = Client::builder()
            .timeout(Duration::from_secs(12))
            .build()
            .map_err(|_| "无法创建网络客户端。".to_owned())?;
        let base = config.url.trim_end_matches('/');
        let directory = config.directory.trim_matches('/');
        let directory_url = format!("{base}/{directory}");
        let file_url = format!("{directory_url}/{}", REMOTE_FILE);
        Ok(Self {
            client,
            directory_url,
            file_url,
            username: config.username.clone(),
            password: config.password.clone(),
        })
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
                let bytes = response.bytes().await.map_err(net_error)?;
                Ok(Fetch {
                    bytes: Some(bytes.to_vec()),
                    etag,
                })
            }
            StatusCode::NOT_FOUND => Ok(Fetch {
                bytes: None,
                etag: None,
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
