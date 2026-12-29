use super::{
    credentials::AccountCredentials, now_ms, AccountProfile, QrLoginSession, QrPollStatus,
};
use crate::guest_playurl::restricted_response;
use bilibili_music_core::{BILIBILI_REFERER, DESKTOP_USER_AGENT};
use qrcode::{Color, EcLevel, QrCode};
use reqwest::header::{HeaderMap, COOKIE, REFERER, SET_COOKIE, USER_AGENT};
use serde_json::Value;
use std::fmt::Write;
use std::time::Duration;

pub(super) struct AccountClient {
    pub(super) http: reqwest::Client,
    passport_base: String,
    pub(super) api_base: String,
}

pub(super) enum NavOutcome {
    Authenticated {
        profile: AccountProfile,
        mixin_key: Option<String>,
    },
    Expired,
    Restricted,
    TransientError(String),
}

enum RequestError {
    Restricted,
    Transient,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum ApiError {
    Login,
    Denied,
    Rejected(i64),
    Private,
    Restricted,
    Failed,
    Transient,
    NotSent,
    Invalid,
    Signature,
}

impl ApiError {
    pub(crate) fn message(self) -> String {
        match self {
            Self::Rejected(code) => match code {
                -104 => "硬币余额不足",
                -111 => "登录信息已失效，请重新登录 B 站",
                10003 => "视频不存在或已被移除",
                34002 => "不能给自己的视频投币",
                34003 | 34005 => "可投数量已变化，请刷新状态",
                34004 => "B 站提示投币间隔太短，请稍后再试",
                65006 => "已点过赞，请刷新状态",
                65004 => "未能取消点赞，请刷新状态",
                12002 | 12052 => "评论区已关闭",
                12006 => "评论已不存在，请刷新评论",
                12051 => "B 站提示评论重复，请先核对评论区",
                _ => "B 站拒绝了本次操作，请核对账号和互动状态",
            },
            Self::Login => "需要登录，已暂停更新",
            Self::Private | Self::Denied => "没有权限访问该来源",
            Self::Restricted => "请求受限，请稍后再试",
            Self::Invalid => "来源响应不完整，已保留原有内容",
            Self::NotSent => "未能连接 B 站，操作未提交，请检查网络后重试",
            Self::Failed | Self::Transient | Self::Signature => "获取来源失败，请稍后再试",
        }
        .into()
    }
}

pub(crate) async fn api_data(request: reqwest::RequestBuilder) -> Result<Value, ApiError> {
    response_data(request, false).await
}

pub(super) async fn response_data(
    request: reqwest::RequestBuilder,
    write: bool,
) -> Result<Value, ApiError> {
    let response = request.send().await.map_err(|error| {
        if write && (error.is_connect() || error.is_builder()) {
            ApiError::NotSent
        } else if !write && !error.is_builder() {
            ApiError::Transient
        } else {
            ApiError::Failed
        }
    })?;
    let status = response.status();
    if matches!(status.as_u16(), 412 | 429) {
        return Err(ApiError::Restricted);
    }
    let raw = response.text().await.map_err(|_| {
        if !write && (status.is_success() || status.is_server_error()) {
            ApiError::Transient
        } else {
            ApiError::Failed
        }
    })?;
    let mut body = response_json(raw.as_bytes(), status, write)?;
    match body["code"].as_i64() {
        Some(0) if write || !body["data"].is_null() => Ok(body["data"].take()),
        Some(-101) => Err(ApiError::Login),
        Some(code)
            if crate::wbi::should_refresh_wbi(
                code,
                body["message"].as_str().unwrap_or_default(),
                false,
            ) =>
        {
            Err(ApiError::Signature)
        }
        Some(-403) => Err(ApiError::Private),
        None | Some(0) => Err(ApiError::Invalid),
        Some(-500 | -503 | -504) if write => Err(ApiError::Failed),
        Some(code) if write => Err(ApiError::Rejected(code)),
        _ => Err(ApiError::Failed),
    }
}

pub(super) fn response_json(
    raw: &[u8],
    status: reqwest::StatusCode,
    write: bool,
) -> Result<Value, ApiError> {
    let parsed = serde_json::from_slice::<Value>(raw);
    let challenge = |s: &str| s.contains("验证码") || s.to_ascii_lowercase().contains("captcha");
    if parsed.as_ref().map_or_else(
        |_| challenge(&String::from_utf8_lossy(raw)),
        |v| {
            restricted_response(v)
                || v["data"]["need_captcha"] == true
                || matches!(v["code"].as_i64(), Some(-105 | -509 | 12015))
                || [v, &v["data"]].iter().any(|p| {
                    ["message", "msg"]
                        .iter()
                        .any(|k| p[*k].as_str().is_some_and(challenge))
                })
        },
    ) {
        return Err(ApiError::Restricted);
    }
    let business_error = parsed
        .as_ref()
        .is_ok_and(|v| v.get("code").is_some_and(|code| code != 0));
    match status.as_u16() {
        401 => Err(ApiError::Login),
        403 => Err(ApiError::Denied),
        500..=599 if !write && !business_error => Err(ApiError::Transient),
        _ if !status.is_success() => Err(ApiError::Failed),
        _ => parsed.map_err(|_| ApiError::Invalid),
    }
}

const NETWORK_NOTICE: &str = "网络异常，暂未能刷新账号状态";

impl AccountClient {
    pub(super) fn new(passport_base: &str, api_base: &str) -> Result<Self, String> {
        let http = crate::http::client_builder()
            .redirect(reqwest::redirect::Policy::none())
            .retry(reqwest::retry::never())
            .timeout(Duration::from_secs(15))
            .build()
            .map_err(|_| "无法创建账号客户端")?;
        Ok(Self {
            http,
            passport_base: passport_base.into(),
            api_base: api_base.into(),
        })
    }

    pub(super) async fn data(&self, path: &str, cookie: &str) -> Result<Value, ApiError> {
        let request = self
            .http
            .get(format!("{}{path}", self.api_base))
            .header(USER_AGENT, DESKTOP_USER_AGENT)
            .header(REFERER, BILIBILI_REFERER)
            .header(COOKIE, cookie);
        api_data(request).await
    }

    async fn request(
        &self,
        builder: reqwest::RequestBuilder,
    ) -> Result<(Value, HeaderMap), RequestError> {
        let response = builder
            .header(USER_AGENT, DESKTOP_USER_AGENT)
            .header(REFERER, BILIBILI_REFERER)
            .send()
            .await
            .map_err(|_| RequestError::Transient)?;
        if response.status().as_u16() == 412 {
            return Err(RequestError::Restricted);
        }
        if !response.status().is_success() {
            return Err(RequestError::Transient);
        }
        let headers = response.headers().clone();
        let body = response
            .json::<Value>()
            .await
            .map_err(|_| RequestError::Transient)?;
        if restricted_response(&body)
            || body["message"]
                .as_str()
                .is_some_and(|s| s.contains("验证码") || s.to_ascii_lowercase().contains("captcha"))
        {
            return Err(RequestError::Restricted);
        }
        Ok((body, headers))
    }

    pub(super) async fn generate(&self) -> Result<QrLoginSession, String> {
        let url = format!(
            "{}/x/passport-login/web/qrcode/generate",
            self.passport_base
        );
        let (body, _) = self
            .request(self.http.get(url))
            .await
            .map_err(|err| match err {
                RequestError::Restricted => "扫码登录暂时受限，请稍后再试",
                RequestError::Transient => "无法获取登录二维码，请稍后再试",
            })?;
        let data = &body["data"];
        let invalid = "登录二维码数据无效";
        if body["code"] != 0 {
            return Err(invalid.into());
        }
        let key = data["qrcode_key"]
            .as_str()
            .filter(|v| !v.is_empty())
            .ok_or(invalid)?;
        let url = data["url"]
            .as_str()
            .filter(|v| !v.is_empty())
            .ok_or(invalid)?;
        let code =
            QrCode::with_error_correction_level(url.as_bytes(), EcLevel::M).map_err(|_| invalid)?;
        let size = code.width();
        let mut path = String::new();
        for y in 0..size {
            let mut x = 0;
            while x < size {
                if code[(x, y)] == Color::Light {
                    x += 1;
                    continue;
                }
                let start = x;
                while x < size && code[(x, y)] == Color::Dark {
                    x += 1;
                }
                let len = x - start;
                write!(path, "M{} {}h{len}v1h-{len}z", start + 2, y + 2).unwrap();
            }
        }
        Ok(QrLoginSession {
            key: key.into(),
            qr_size: size as u32 + 4,
            qr_path: path,
        })
    }

    pub(super) async fn poll(&self, key: &str) -> Result<AccountCredentials, QrPollStatus> {
        let url = format!("{}/x/passport-login/web/qrcode/poll", self.passport_base);
        let mut url = reqwest::Url::parse(&url).map_err(|_| QrPollStatus::Error)?;
        url.query_pairs_mut().append_pair("qrcode_key", key);
        let (body, headers) = self
            .request(self.http.get(url))
            .await
            .map_err(|err| match err {
                RequestError::Restricted => QrPollStatus::Restricted,
                RequestError::Transient => QrPollStatus::Error,
            })?;
        if body["code"] != 0 {
            return Err(QrPollStatus::Error);
        }
        let data = &body["data"];
        match data["code"].as_i64() {
            Some(86101) => Err(QrPollStatus::Waiting),
            Some(86090) => Err(QrPollStatus::Scanned),
            Some(86038) => Err(QrPollStatus::Expired),
            Some(0) => extract_credentials(&headers, data).ok_or(QrPollStatus::Error),
            _ => Err(QrPollStatus::Error),
        }
    }

    pub(super) async fn fetch_nav(&self, creds: &AccountCredentials) -> NavOutcome {
        let url = format!("{}/x/web-interface/nav", self.api_base);
        let body = match self
            .request(self.http.get(url).header(COOKIE, creds.cookie_header()))
            .await
        {
            Ok((body, _)) => body,
            Err(RequestError::Restricted) => return NavOutcome::Restricted,
            Err(RequestError::Transient) => {
                return NavOutcome::TransientError(NETWORK_NOTICE.into())
            }
        };
        let data = &body["data"];
        match (body["code"].as_i64(), data["isLogin"].as_bool()) {
            (Some(-101), _) | (Some(0), Some(false)) => NavOutcome::Expired,
            (Some(0), Some(true)) => match profile(data) {
                Some(profile) if creds.uid().is_none_or(|uid| uid == profile.mid) => {
                    NavOutcome::Authenticated {
                        profile,
                        mixin_key: mixin_key(&data["wbi_img"]),
                    }
                }
                _ => NavOutcome::TransientError(NETWORK_NOTICE.into()),
            },
            _ => NavOutcome::TransientError(NETWORK_NOTICE.into()),
        }
    }
}

fn extract_credentials(headers: &HeaderMap, data: &Value) -> Option<AccountCredentials> {
    let url = data["url"]
        .as_str()
        .and_then(|url| reqwest::Url::parse(url).ok());
    let field = |name: &str| {
        headers
            .get_all(SET_COOKIE)
            .iter()
            .filter_map(|header| {
                let (key, value) = header.to_str().ok()?.split(';').next()?.split_once('=')?;
                (key.trim() == name).then(|| value.trim().to_owned())
            })
            .next()
            .or_else(|| {
                url.as_ref()?
                    .query_pairs()
                    .find(|(key, _)| key == name)
                    .map(|(_, v)| v.into_owned())
            })
            .unwrap_or_default()
    };
    let creds = AccountCredentials {
        sessdata: field("SESSDATA"),
        bili_jct: field("bili_jct"),
        dede_user_id: field("DedeUserID"),
        dede_user_id_ck_md5: field("DedeUserID__ckMd5"),
        refresh_token: data["refresh_token"].as_str().map(str::to_owned),
        saved_at: now_ms(),
    };
    creds.validate().ok()?;
    Some(creds)
}

fn profile(data: &Value) -> Option<AccountProfile> {
    let vip = &data["vip"];
    let label = |key: &str| {
        data["vip_label"][key]
            .as_str()
            .or_else(|| vip["label"][key].as_str())
            .filter(|v| !v.is_empty())
            .map(str::to_owned)
    };
    let face = data["face"].as_str().unwrap_or_default();
    Some(AccountProfile {
        mid: data["mid"].as_u64().filter(|id| *id != 0)?,
        uname: data["uname"].as_str()?.into(),
        avatar_url: face.replacen("http://", "https://", 1),
        level: data["level_info"]["current_level"]
            .as_u64()
            .unwrap_or_default()
            .try_into()
            .ok()?,
        level_exp: data["level_info"]["current_exp"].as_u64(),
        level_min_exp: data["level_info"]["current_min"].as_u64(),
        // 6 级时这里是字符串 "--"。
        level_next_exp: data["level_info"]["next_exp"].as_u64(),
        coins: data["money"].as_f64(),
        senior_member: data["is_senior_member"] == 1,
        vip_active: data["vipStatus"]
            .as_i64()
            .or_else(|| vip["status"].as_i64())
            == Some(1),
        vip_type: data["vipType"]
            .as_u64()
            .or_else(|| vip["type"].as_u64())
            .unwrap_or_default()
            .try_into()
            .ok()?,
        vip_label: label("text"),
        vip_theme: label("label_theme"),
        vip_due_date: data["vipDueDate"].as_u64().filter(|date| *date > 0),
    })
}

fn mixin_key(img: &Value) -> Option<String> {
    let stem = |key: &str| {
        img[key]
            .as_str()?
            .rsplit('/')
            .next()?
            .split('.')
            .next()
            .filter(|s| s.len() == 32 && s.bytes().all(|b| b.is_ascii_hexdigit()))
    };
    crate::wbi::gen_mixin_key(&format!("{}{}", stem("img_url")?, stem("sub_url")?)).ok()
}
