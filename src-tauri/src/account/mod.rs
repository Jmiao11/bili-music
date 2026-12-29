mod client;
mod credentials;
pub(crate) mod interactions;
mod search;
pub(crate) mod subtitles;
use crate::home_feed::personal::PersonalCache;
pub(crate) use client::{api_data, ApiError};
use std::sync::Arc;

#[cfg(any(not(target_os = "android"), test))]
use crate::audio_cache;
use crate::{search::SearchSession, AppState};
use bilibili_music_core::{inspect_cookie_file_status, CookieFileStatus};
use client::{AccountClient, NavOutcome};
use credentials::{
    AccountCredentialStore, AccountCredentials, KeyringAccountCredentialStore, LoadError,
};
use serde::Serialize;
use std::path::PathBuf;
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::{SystemTime, UNIX_EPOCH};
use tokio::sync::RwLock;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) struct Session {
    pub uid: u64,
    generation: u64,
    epoch: u64,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct AccountProfile {
    pub mid: u64,
    pub uname: String,
    pub avatar_url: String,
    pub level: u32,
    pub level_exp: Option<u64>,
    /// 当前等级的起点；满级没有下一级。
    pub level_min_exp: Option<u64>,
    pub level_next_exp: Option<u64>,
    pub coins: Option<f64>,
    pub senior_member: bool,
    pub vip_active: bool,
    pub vip_type: u32,
    pub vip_label: Option<String>,
    pub vip_theme: Option<String>,
    pub vip_due_date: Option<u64>,
}

#[derive(Clone, Copy, Default, Debug, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) enum AccountAuthStatus {
    #[default]
    Guest,
    Locked,
    Authenticated,
    Expired,
}

#[derive(Clone, Copy, Default, Debug, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) enum AccountSyncHealth {
    #[default]
    Idle,
    Ok,
    #[serde(rename = "network_error")]
    NetworkError,
    Restricted,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct AccountStatusView {
    pub generation: u64,
    pub status: AccountAuthStatus,
    pub profile: Option<AccountProfile>,
    pub health: AccountSyncHealth,
    pub notice: Option<String>,
    pub active_playback_source: String,
    pub cookies_file_state: CookieFileStatus,
    pub checked_at: Option<u64>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct QrLoginSession {
    pub key: String,
    pub qr_size: u32,
    pub qr_path: String,
}

#[derive(Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) enum QrPollStatus {
    Waiting,
    Scanned,
    Authenticated,
    Expired,
    Restricted,
    Error,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct QrPollResult {
    pub status: QrPollStatus,
    pub message: String,
    pub account: Option<AccountStatusView>,
}

impl QrPollResult {
    fn new(status: QrPollStatus, account: Option<AccountStatusView>) -> Self {
        let message = match status {
            QrPollStatus::Waiting => "请使用哔哩哔哩 App 扫码",
            QrPollStatus::Scanned => "已扫码，请在手机上确认登录",
            QrPollStatus::Expired => "二维码已过期，请刷新重试",
            QrPollStatus::Restricted => "扫码登录暂时受限，请稍后再试",
            QrPollStatus::Error => "扫码登录失败，请重试",
            QrPollStatus::Authenticated => "登录成功",
        };
        Self {
            status,
            message: message.into(),
            account,
        }
    }
}

/// 手机上没有扫码。
const RELOGIN: &str = if cfg!(mobile) {
    "重新登录"
} else {
    "重新扫码"
};

fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as u64
}

#[cfg(any(target_os = "android", test))]
pub(crate) fn playback_credentials(raw: &str) -> Option<(u64, String)> {
    let creds: AccountCredentials = serde_json::from_str(raw).ok()?;
    creds.validate().ok()?;
    Some((creds.uid()?, creds.cookie_header()))
}

// 安卓由播放进程观察凭据文件变化并清理缓存。
#[cfg(not(target_os = "android"))]
fn clear_cached_audio() {
    if let Err(error) = audio_cache::clear_account_cache() {
        log_failure!("[account] clear cached audio failed: {error}");
    }
}

/// 登录页交来的 Cookie，名字和 B 站的一致。
#[cfg(any(target_os = "android", test))]
#[derive(serde::Deserialize)]
struct WebCookies {
    #[serde(rename = "SESSDATA")]
    sessdata: Option<String>,
    #[serde(default)]
    bili_jct: String,
    #[serde(default, rename = "DedeUserID")]
    dede_user_id: String,
    #[serde(default, rename = "DedeUserID__ckMd5")]
    dede_user_id_ck_md5: String,
}

enum SignInError {
    Restricted,
    Rejected,
    Network,
    Store(String),
}

pub(crate) struct PlaybackAuth {
    pub uid: u64,
    pub cookie_header: String,
}

pub(crate) struct GenerationGuard<'a> {
    _guard: tokio::sync::RwLockReadGuard<'a, AccountInternalState>,
}

#[derive(Default)]
struct AccountInternalState {
    loaded: bool,
    credentials: Option<AccountCredentials>,
    profile: Option<AccountProfile>,
    status: AccountAuthStatus,
    health: AccountSyncHealth,
    notice: Option<String>,
    checked_at: Option<u64>,
    auth_wbi_cache: Option<String>,
    epoch: u64,
    personal: Arc<PersonalCache>,
    subtitles: subtitles::Cache,
    coins: interactions::CoinReceipts,
    search: Arc<SearchSession>,
}

impl AccountInternalState {
    fn clear_personal(&mut self) {
        self.epoch += 1;
        self.auth_wbi_cache = None;
        self.personal = Default::default();
        self.subtitles = Default::default();
        self.search = Default::default();
    }

    fn expire(&mut self) {
        self.status = AccountAuthStatus::Expired;
        self.clear_personal();
        // 单个业务接口拒绝登录态时仍要保留防重记录，直到确认账号过期。
        self.coins = Default::default();
        self.health = AccountSyncHealth::Ok;
        self.notice = Some(format!("登录已过期，请{RELOGIN}"));
    }
}

/// 和 Kotlin 的登录页共用一个开关：调试包换成本机假服务，正式包没有。
#[cfg(all(debug_assertions, target_os = "android"))]
fn debug_base() -> Option<String> {
    let path = bilibili_music_core::user_data_base()
        .ok()?
        .join("login-port");
    let port = std::fs::read_to_string(path).ok()?;
    Some(format!("http://127.0.0.1:{}", port.trim()))
}

pub(crate) struct AccountService {
    generation: AtomicU64,
    state: RwLock<AccountInternalState>,
    store: Box<dyn AccountCredentialStore>,
    client: AccountClient,
    cookie_path: PathBuf,
}

impl AccountService {
    pub(crate) fn new(cookie_path: PathBuf) -> Result<Self, String> {
        let (passport, api) = ("https://passport.bilibili.com", "https://api.bilibili.com");
        #[cfg(all(debug_assertions, target_os = "android"))]
        let local = debug_base();
        #[cfg(all(debug_assertions, target_os = "android"))]
        let (passport, api) = local
            .as_deref()
            .map_or((passport, api), |local| (local, local));
        Ok(Self {
            generation: AtomicU64::new(0),
            state: RwLock::default(),
            store: Box::new(KeyringAccountCredentialStore),
            client: AccountClient::new(passport, api)?,
            cookie_path,
        })
    }

    pub(crate) fn generation(&self) -> u64 {
        self.generation.load(Ordering::Acquire)
    }

    async fn ensure_loaded(&self) {
        if self.state.read().await.loaded {
            return;
        }
        let mut state = self.state.write().await;
        if !state.loaded {
            match self.store.load() {
                Ok(Some(creds)) => {
                    if state.status == AccountAuthStatus::Locked {
                        self.generation.fetch_add(1, Ordering::AcqRel);
                    }
                    state.status = AccountAuthStatus::Authenticated;
                    state.credentials = Some(creds);
                    state.notice = None;
                }
                Ok(None) => {
                    state.status = AccountAuthStatus::Guest;
                    state.notice = None;
                }
                Err(LoadError::Locked(message)) => {
                    state.status = AccountAuthStatus::Locked;
                    state.notice = Some(message);
                }
                Err(LoadError::Invalid(message)) => {
                    state.status = AccountAuthStatus::Guest;
                    state.notice = Some(message);
                }
            }
            state.loaded = true;
        }
    }

    fn view(&self, state: &AccountInternalState) -> AccountStatusView {
        AccountStatusView {
            generation: self.generation(),
            status: state.status,
            profile: state.profile.clone(),
            health: state.health,
            notice: state.notice.clone(),
            active_playback_source: if state.status == AccountAuthStatus::Authenticated {
                "account"
            } else {
                "guest"
            }
            .into(),
            cookies_file_state: inspect_cookie_file_status(&self.cookie_path),
            checked_at: state.checked_at,
        }
    }

    async fn status(&self) -> AccountStatusView {
        self.ensure_loaded().await;
        self.view(&*self.state.read().await)
    }

    pub(crate) async fn active_playback_auth(&self) -> (u64, Option<PlaybackAuth>) {
        self.ensure_loaded().await;
        let state = self.state.read().await;
        let auth = state
            .credentials
            .as_ref()
            .filter(|_| state.status == AccountAuthStatus::Authenticated)
            .and_then(|creds| {
                Some(PlaybackAuth {
                    uid: creds.uid()?,
                    cookie_header: creds.cookie_header(),
                })
            });
        (self.generation(), auth)
    }

    fn identity(&self, state: &AccountInternalState) -> Option<Session> {
        if state.status != AccountAuthStatus::Authenticated {
            return None;
        }
        Some(Session {
            generation: self.generation(),
            uid: state.credentials.as_ref()?.uid()?,
            epoch: state.epoch,
        })
    }

    pub(crate) async fn session(&self) -> Result<Session, ApiError> {
        self.ensure_loaded().await;
        self.identity(&*self.state.read().await)
            .ok_or(ApiError::Login)
    }

    pub(crate) async fn authenticated(
        &self,
        session: Session,
    ) -> Result<GenerationGuard<'_>, ApiError> {
        let guard = self.state.read().await;
        if self.identity(&guard) != Some(session) {
            return Err(ApiError::Login);
        }
        Ok(GenerationGuard { _guard: guard })
    }

    pub(crate) async fn personal(&self, session: Session) -> Result<Arc<PersonalCache>, ApiError> {
        Ok(self.authenticated(session).await?._guard.personal.clone())
    }

    pub(crate) async fn data(
        &self,
        session: Session,
        path: &str,
    ) -> Result<serde_json::Value, ApiError> {
        let cookie = self
            .authenticated(session)
            .await?
            ._guard
            .credentials
            .as_ref()
            .unwrap()
            .cookie_header();
        let result = self.client.data(path, &cookie).await;
        if matches!(result, Err(ApiError::Login)) {
            self.drop_personal(session).await;
            return Err(ApiError::Login);
        }
        let _guard = self.authenticated(session).await?;
        result
    }

    // 业务接口拒绝登录态时立即丢弃私人数据，账号是否过期仍由 nav 确认。
    async fn drop_personal(&self, session: Session) {
        let mut state = self.state.write().await;
        if self.identity(&state) == Some(session) {
            state.clear_personal();
        }
    }

    async fn wbi_key(&self, session: Session, refresh: bool) -> Result<String, ApiError> {
        let creds = {
            let guard = self.authenticated(session).await?;
            let s = &guard._guard;
            let fresh = !refresh
                && s.checked_at.is_some_and(|t| {
                    now_ms().saturating_sub(t) < crate::wbi::WBI_CACHE_TTL.as_millis() as u64
                });
            if let Some(key) = s.auth_wbi_cache.clone().filter(|_| fresh) {
                return Ok(key);
            }
            s.credentials.clone().unwrap()
        };
        let result = self.client.fetch_nav(&creds).await;
        let mut s = self.state.write().await;
        if self.identity(&s) != Some(session) {
            return Err(ApiError::Login);
        }
        match result {
            NavOutcome::Authenticated {
                mixin_key: Some(key),
                profile,
            } => {
                s.profile = Some(profile);
                s.checked_at = Some(now_ms());
                s.auth_wbi_cache = Some(key.clone());
                Ok(key)
            }
            NavOutcome::Expired => {
                s.expire();
                Err(ApiError::Login)
            }
            NavOutcome::Restricted => Err(ApiError::Restricted),
            _ => Err(ApiError::Failed),
        }
    }

    pub(crate) async fn recommendations(
        &self,
        session: Session,
    ) -> Result<serde_json::Value, ApiError> {
        for attempt in 0..2 {
            let key = self.wbi_key(session, attempt > 0).await?;
            let params = [
                ("fresh_type", "4"),
                ("fresh_idx", "1"),
                ("fresh_idx_1h", "1"),
                ("ps", "30"),
            ]
            .into_iter()
            .map(|(k, v)| (k.to_owned(), v.to_owned()))
            .collect();
            let query = crate::wbi::sign_parameters(params, &key, now_ms() / 1000);
            let result = self
                .data(
                    session,
                    &format!("/x/web-interface/wbi/index/top/feed/rcmd?{query}"),
                )
                .await;
            if !matches!(result, Err(ApiError::Signature)) {
                return result;
            }
        }
        Err(ApiError::Signature)
    }

    // 读取代际与落盘之间保持读锁，避免退出清理后旧请求又写回。
    pub(crate) async fn with_generation<T>(
        &self,
        expected: u64,
        write: impl FnOnce() -> T,
    ) -> Option<T> {
        let _guard = self.lock_generation(expected).await?;
        Some(write())
    }

    // 在持有账号状态读锁期间确认账号代际未变，避免退出或切号清理与在途取流注册交错。
    pub(crate) async fn lock_generation(&self, expected: u64) -> Option<GenerationGuard<'_>> {
        let guard = self.state.read().await;
        (self.generation() == expected).then_some(GenerationGuard { _guard: guard })
    }

    async fn refresh_profile(&self) -> AccountStatusView {
        {
            // 只在用户重试时再次请求系统授权。
            let mut state = self.state.write().await;
            if state.status == AccountAuthStatus::Locked {
                state.loaded = false;
            }
        }
        self.ensure_loaded().await;
        let (expected, creds) = {
            let state = self.state.read().await;
            let Some(creds) = &state.credentials else {
                return self.view(&state);
            };
            (self.generation(), creds.clone())
        };
        let outcome = self.client.fetch_nav(&creds).await;
        let mut state = self.state.write().await;
        if self.generation() != expected {
            return self.view(&state);
        }
        match outcome {
            NavOutcome::Authenticated { profile, mixin_key } => {
                state.profile = Some(profile);
                state.auth_wbi_cache = mixin_key;
                state.status = AccountAuthStatus::Authenticated;
                state.health = AccountSyncHealth::Ok;
                state.notice = None;
                state.checked_at = Some(now_ms());
            }
            NavOutcome::Expired => {
                state.expire();
            }
            NavOutcome::Restricted => {
                state.health = AccountSyncHealth::Restricted;
                state.notice = Some("账号状态刷新暂时受限，请稍后再试".into());
            }
            NavOutcome::TransientError(message) => {
                state.health = AccountSyncHealth::NetworkError;
                state.notice = Some(message);
            }
        }
        self.view(&state)
    }

    async fn qr_poll(&self, key: &str, replace_locked: bool) -> Result<QrPollResult, String> {
        let expected = self.generation();
        let creds = match self.client.poll(key).await {
            Ok(creds) => creds,
            Err(status) => return Ok(QrPollResult::new(status, None)),
        };
        match self.sign_in(expected, creds, replace_locked).await {
            Ok(view) => Ok(QrPollResult::new(QrPollStatus::Authenticated, Some(view))),
            Err(SignInError::Restricted) => Ok(QrPollResult::new(QrPollStatus::Restricted, None)),
            Err(SignInError::Store(message)) => Err(message),
            Err(_) => Ok(QrPollResult::new(QrPollStatus::Error, None)),
        }
    }

    /// 登录页走完以后保存账号；中途关掉时没有 Cookie，返回 None。
    #[cfg(any(target_os = "android", test))]
    async fn web_login(
        &self,
        cookies: WebCookies,
        replace_locked: bool,
    ) -> Result<Option<AccountStatusView>, String> {
        let Some(sessdata) = cookies.sessdata else {
            return Ok(None);
        };
        let creds = AccountCredentials {
            sessdata,
            bili_jct: cookies.bili_jct,
            dede_user_id: cookies.dede_user_id,
            dede_user_id_ck_md5: cookies.dede_user_id_ck_md5,
            refresh_token: None,
            saved_at: now_ms(),
        };
        creds.validate()?;
        let expected = self.generation();
        let mut tries = 0;
        loop {
            return match self.sign_in(expected, creds.clone(), replace_locked).await {
                Ok(view) => Ok(Some(view)),
                // 重来一次要再收一条短信，网络抖动时多试两次。
                Err(SignInError::Network) if tries < 2 => {
                    tries += 1;
                    tokio::time::sleep(std::time::Duration::from_secs(1)).await;
                    continue;
                }
                Err(SignInError::Network) => Err("网络异常，没能确认登录，请重试".into()),
                Err(SignInError::Restricted) => Err("登录暂时受限，请稍后再试".into()),
                Err(SignInError::Rejected) => Err("B 站没有确认这次登录，请重试".into()),
                Err(SignInError::Store(message)) => Err(message),
            };
        }
    }

    /// 用 nav 确认凭据有效，再保存并换到这个账号。
    async fn sign_in(
        &self,
        expected: u64,
        mut creds: AccountCredentials,
        replace_locked: bool,
    ) -> Result<AccountStatusView, SignInError> {
        self.ensure_loaded().await;
        let (profile, mixin_key) = match self.client.fetch_nav(&creds).await {
            NavOutcome::Authenticated { profile, mixin_key } => (profile, mixin_key),
            NavOutcome::Restricted => return Err(SignInError::Restricted),
            NavOutcome::Expired => return Err(SignInError::Rejected),
            NavOutcome::TransientError(_) => return Err(SignInError::Network),
        };
        let mut state = self.state.write().await;
        if self.generation() != expected {
            return Err(SignInError::Rejected);
        }
        if (state.status == AccountAuthStatus::Locked) != replace_locked {
            return Err(SignInError::Store(
                "登录状态已变化，请重新打开账号窗口。".into(),
            ));
        }
        creds.dede_user_id = profile.mid.to_string();
        self.store.save(&creds).map_err(SignInError::Store)?;
        self.generation.fetch_add(1, Ordering::AcqRel);
        #[cfg(not(target_os = "android"))]
        clear_cached_audio();
        *state = AccountInternalState {
            loaded: true,
            credentials: Some(creds),
            profile: Some(profile),
            status: AccountAuthStatus::Authenticated,
            health: AccountSyncHealth::Ok,
            checked_at: Some(now_ms()),
            auth_wbi_cache: mixin_key,
            notice: None,
            ..Default::default()
        };
        Ok(self.view(&state))
    }

    pub(crate) async fn logout(&self) -> Result<AccountStatusView, String> {
        self.ensure_loaded().await;
        let mut state = self.state.write().await;
        if state.status == AccountAuthStatus::Locked {
            return Err("尚未读取原登录信息，请先重试。".into());
        }
        // 凭据没删掉就保持登录，否则重启后会重新登录。
        self.store.clear()?;
        self.generation.fetch_add(1, Ordering::AcqRel);
        *state = AccountInternalState {
            loaded: true,
            ..Default::default()
        };
        #[cfg(not(target_os = "android"))]
        clear_cached_audio();
        Ok(self.view(&state))
    }

    #[cfg(test)]
    pub(crate) fn test(base: &str) -> Self {
        Self {
            generation: AtomicU64::new(0),
            state: RwLock::default(),
            store: Box::<credentials::MemoryAccountCredentialStore>::default(),
            client: AccountClient::new(base, base).unwrap(),
            cookie_path: std::env::temp_dir().join(uuid::Uuid::new_v4().to_string()),
        }
    }

    #[cfg(test)]
    pub(crate) async fn set_test_authenticated(&self, uid: u64) -> u64 {
        let mut state = self.state.write().await;
        let next = self.generation.fetch_add(1, Ordering::AcqRel) + 1;
        let creds = AccountCredentials {
            sessdata: format!("synthetic-session-{uid}"),
            bili_jct: String::new(),
            dede_user_id: uid.to_string(),
            dede_user_id_ck_md5: String::new(),
            refresh_token: None,
            saved_at: 1,
        };
        self.store.save(&creds).unwrap();
        *state = AccountInternalState {
            loaded: true,
            credentials: Some(creds),
            profile: None,
            status: AccountAuthStatus::Authenticated,
            health: AccountSyncHealth::Ok,
            notice: None,
            checked_at: Some(1),
            auth_wbi_cache: None,
            ..Default::default()
        };
        next
    }
}

#[tauri::command]
pub(crate) async fn get_account_status(
    state: tauri::State<'_, AppState>,
) -> Result<AccountStatusView, String> {
    Ok(state.account.status().await)
}

#[tauri::command]
pub(crate) async fn refresh_account_profile(
    state: tauri::State<'_, AppState>,
) -> Result<AccountStatusView, String> {
    Ok(state.account.refresh_profile().await)
}

#[tauri::command]
pub(crate) async fn account_qr_generate(
    state: tauri::State<'_, AppState>,
) -> Result<QrLoginSession, String> {
    state.account.client.generate().await
}

#[tauri::command]
pub(crate) async fn account_qr_poll(
    state: tauri::State<'_, AppState>,
    key: String,
    replace_locked: Option<bool>,
) -> Result<QrPollResult, String> {
    state
        .account
        .qr_poll(&key, replace_locked.unwrap_or(false))
        .await
}

/// 打开 B 站登录页，等用户登录完或关掉。只有手机用，电脑上扫码。
#[tauri::command]
pub(crate) async fn account_web_login(
    state: tauri::State<'_, AppState>,
    replace_locked: Option<bool>,
) -> Result<Option<AccountStatusView>, String> {
    #[cfg(target_os = "android")]
    return state
        .account
        .web_login(
            crate::mobile::android::wait("login").await?,
            replace_locked.unwrap_or(false),
        )
        .await;
    #[cfg(not(target_os = "android"))]
    {
        let _ = (state, replace_locked);
        Err("请用扫码登录".into())
    }
}

#[tauri::command]
pub(crate) async fn account_logout(
    state: tauri::State<'_, AppState>,
) -> Result<AccountStatusView, String> {
    state.account.logout().await
}

#[cfg(test)]
mod tests {
    use super::*;
    use axum::{
        http::{HeaderMap, Uri},
        response::{IntoResponse, Response},
        routing::get,
        Json, Router,
    };
    use serde_json::{json, Value};
    use tokio::sync::{mpsc, oneshot};

    #[test]
    fn playback_rejects_damaged_or_unsafe_vault_values() {
        let mut value = json!({"sessdata":"synthetic","bili_jct":"","dede_user_id":"42","dede_user_id_ck_md5":"","refresh_token":null,"saved_at":1});
        assert_eq!(playback_credentials(&value.to_string()).unwrap().0, 42);
        value["sessdata"] = "synthetic; invalid".into();
        assert!(playback_credentials(&value.to_string()).is_none());
        assert!(playback_credentials("bad").is_none());
    }

    type Requests = mpsc::UnboundedReceiver<(Uri, HeaderMap, oneshot::Sender<Response>)>;

    pub(super) async fn setup() -> (AccountService, Requests) {
        let (tx, rx) = mpsc::unbounded_channel();
        let app = Router::new().fallback(get(move |uri: Uri, headers: HeaderMap| {
            let tx = tx.clone();
            async move {
                let (reply, response) = oneshot::channel();
                tx.send((uri, headers, reply)).unwrap();
                response.await.unwrap()
            }
        }));
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let account = AccountService::test(&format!("http://{}", listener.local_addr().unwrap()));
        crate::storage::set_test_root(account.cookie_path.with_extension("empty"));
        tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
        (account, rx)
    }

    fn creds() -> AccountCredentials {
        AccountCredentials {
            sessdata: "synthetic".into(),
            bili_jct: String::new(),
            dede_user_id: "77".into(),
            dede_user_id_ck_md5: String::new(),
            refresh_token: None,
            saved_at: 1,
        }
    }

    fn nav() -> Response {
        Json(json!({"code":0, "data":{
            "isLogin":true,"mid":42,"uname":"示例","face":"http://example.invalid/face",
            "level_info":{"current_level":5,"current_min":10800,"current_exp":15000,"next_exp":28800},"money":123.5,"is_senior_member":1,
            "vip":{"status":1,"type":2,"label":{"text":"会员","label_theme":"annual"}},
            "vipDueDate":1800000000000_u64,
            "wbi_img":{"img_url":"https://example.invalid/0123456789abcdef0123456789abcdef.png",
                       "sub_url":"https://example.invalid/abcdef0123456789abcdef0123456789.png"}
        }}))
        .into_response()
    }

    async fn answer_poll(rx: &mut Requests) -> oneshot::Sender<Response> {
        let (uri, headers, reply) = rx.recv().await.unwrap();
        assert_eq!(
            uri,
            "/x/passport-login/web/qrcode/poll?qrcode_key=test%26key"
        );
        assert!(!headers.contains_key("cookie"));
        let mut response = Json(json!({"code":0,"data":{"code":0,
            "url":"https://example.invalid/?SESSDATA=ignored&DedeUserID=42&DedeUserID__ckMd5=hash",
            "refresh_token":"private-refresh"}}))
        .into_response();
        response.headers_mut().append(
            "set-cookie",
            "SESSDATA=private-session; HttpOnly".parse().unwrap(),
        );
        response.headers_mut().append(
            "set-cookie",
            "bili_jct=private-jct; Path=/".parse().unwrap(),
        );
        reply.send(response).unwrap();
        let (uri, headers, reply) = rx.recv().await.unwrap();
        assert_eq!(uri, "/x/web-interface/nav");
        assert!(headers["cookie"] == "SESSDATA=private-session; bili_jct=private-jct; DedeUserID=42; DedeUserID__ckMd5=hash");
        assert_eq!(
            headers["user-agent"],
            bilibili_music_core::DESKTOP_USER_AGENT
        );
        assert_eq!(headers["referer"], bilibili_music_core::BILIBILI_REFERER);
        reply
    }

    #[tokio::test]
    async fn local_status_login_profile_and_logout_keep_credentials_private() {
        let (service, mut rx) = setup().await;
        assert_eq!(
            service.refresh_profile().await.status,
            AccountAuthStatus::Guest
        );
        assert!(rx.try_recv().is_err());
        let (session, _) = tokio::join!(service.client.generate(), async {
            let (uri, _, reply) = rx.recv().await.unwrap();
            assert_eq!(uri, "/x/passport-login/web/qrcode/generate");
            reply.send(Json(json!({"code":0,"data":{"qrcode_key":"test&key","url":"https://example.invalid/qr"}})).into_response()).unwrap();
        });
        let session = session.unwrap();
        assert!(session.qr_size >= 25 && session.qr_path.starts_with("M2 2h7v1h-7z"));
        let (result, _) = tokio::join!(service.qr_poll(&session.key, false), async {
            answer_poll(&mut rx).await.send(nav()).unwrap();
        });
        let result = result.unwrap();
        assert_eq!(result.status, QrPollStatus::Authenticated);
        assert!(!serde_json::to_string(&result).unwrap().contains("private-"));
        let profile = result.account.unwrap().profile.unwrap();
        assert_eq!((profile.mid, profile.level, profile.vip_type), (42, 5, 2));
        assert!(profile.senior_member && profile.vip_active);
        assert_eq!(profile.avatar_url, "https://example.invalid/face");
        assert_eq!(profile.vip_label.as_deref(), Some("会员"));
        assert_eq!(profile.vip_theme.as_deref(), Some("annual"));
        assert_eq!(profile.vip_due_date, Some(1800000000000));
        assert_eq!(
            service
                .state
                .read()
                .await
                .auth_wbi_cache
                .as_ref()
                .unwrap()
                .len(),
            32
        );
        let stored = service.store.load().unwrap().unwrap();
        assert!(stored.refresh_token.as_deref() == Some("private-refresh"));
        assert_eq!(format!("{stored:?}").matches("[REDACTED]").count(), 5);
        assert!(!format!("{stored:?}").contains("private-"));
        let (generation, auth) = service.active_playback_auth().await;
        assert_eq!((generation, auth.unwrap().uid), (1, 42));
        let view = service.logout().await.unwrap();
        assert_eq!(
            (view.generation, view.status),
            (2, AccountAuthStatus::Guest)
        );
        assert!(view.profile.is_none() && service.store.load().unwrap().is_none());
        assert!(service.active_playback_auth().await.1.is_none());
        assert!(service.state.read().await.auth_wbi_cache.is_none());
        assert!(rx.try_recv().is_err());
    }

    #[tokio::test]
    async fn web_login_saves_only_what_nav_confirms() {
        let (service, mut rx) = setup().await;
        let cookies = |value: Value| serde_json::from_value::<WebCookies>(value).unwrap();
        let full = || {
            cookies(
                json!({"SESSDATA":"private-session","bili_jct":"private-jct","DedeUserID":"42","DedeUserID__ckMd5":"hash"}),
            )
        };
        // 中途关掉：不发请求，也不算错误。
        assert!(service
            .web_login(cookies(json!({})), false)
            .await
            .unwrap()
            .is_none());
        assert!(service
            .web_login(cookies(json!({"SESSDATA":"a;b"})), false)
            .await
            .is_err());
        assert!(rx.try_recv().is_err());
        let mut answer = async |response: Response| {
            let (uri, headers, reply) = rx.recv().await.unwrap();
            assert_eq!(uri, "/x/web-interface/nav");
            assert!(headers["cookie"] == "SESSDATA=private-session; bili_jct=private-jct; DedeUserID=42; DedeUserID__ckMd5=hash");
            reply.send(response).unwrap();
        };
        for (code, reason) in [(-101, "没有确认"), (-412, "受限")] {
            let (result, _) = tokio::join!(
                service.web_login(full(), false),
                answer(Json(json!({"code":code,"data":{}})).into_response())
            );
            let error = result.err().unwrap();
            assert!(error.contains(reason) && !error.contains("private-"));
            assert!(service.store.load().unwrap().is_none());
        }
        // 网络抖动时再试一次，不用用户重收短信。
        let (result, _) = tokio::join!(service.web_login(full(), false), async {
            answer(axum::http::StatusCode::BAD_GATEWAY.into_response()).await;
            answer(nav()).await;
        });
        let view = result.unwrap().unwrap();
        assert_eq!(view.profile.as_ref().unwrap().mid, 42);
        assert!(!serde_json::to_string(&view).unwrap().contains("private-"));
        let stored = service.store.load().unwrap().unwrap();
        assert!(stored.sessdata == "private-session" && stored.refresh_token.is_none());
        service.logout().await.unwrap();
        assert!(service.store.load().unwrap().is_none());
    }

    #[tokio::test]
    async fn poll_maps_codes_and_stops_before_extracting_restricted_sessions() {
        use QrPollStatus::*;
        let (service, mut rx) = setup().await;
        for (body, expected) in [
            (json!({"code":0,"data":{"code":86101}}), Waiting),
            (json!({"code":0,"data":{"code":86090}}), Scanned),
            (json!({"code":0,"data":{"code":86038}}), Expired),
            (json!({"code":0,"data":{"code":0}}), Error),
            (
                json!({"code":0,"data":{"code":0,"captcha":"required"}}),
                Restricted,
            ),
            (json!({"code":-412}), Restricted),
            (json!({"code":0,"data":{"code":-352}}), Restricted),
        ] {
            let (poll, _) = tokio::join!(service.qr_poll("key", false), async {
                rx.recv()
                    .await
                    .unwrap()
                    .2
                    .send(Json(body).into_response())
                    .unwrap();
            });
            let result = poll.unwrap();
            assert_eq!(result.status, expected);
            assert!(result.account.is_none());
        }
        assert_eq!(service.generation(), 0);
    }

    #[tokio::test]
    async fn only_explicit_unrestricted_logout_expires_credentials() {
        use AccountSyncHealth::*;
        let (service, mut rx) = setup().await;
        service.store.save(&creds()).unwrap();
        assert_eq!(service.status().await.active_playback_source, "account");
        assert!(rx.try_recv().is_err());
        for (response, health) in [
            (Json(json!({"code":0,"data":{"isLogin":true,"mid":77,"uname":"user","vipStatus":1,"vipType":1,"vip_label":{"text":"vip"},"vipDueDate":0}})).into_response(), Ok),
            (axum::http::StatusCode::PRECONDITION_FAILED.into_response(), Restricted),
            (Json(json!({"code":-101,"data":{"v_voucher":"verify"}})).into_response(), Restricted),
            (Json(json!({"code":0,"data":{"isLogin":false,"geetest":{"id":1}}})).into_response(), Restricted),
            (Json(json!({"code":-352})).into_response(), Restricted),
            (Json(json!({"code":-101,"ga_data":"verify"})).into_response(), Restricted),
            (axum::http::StatusCode::BAD_GATEWAY.into_response(), NetworkError),
            ("bad json private-body".into_response(), NetworkError),
            (Json(json!({"code":0,"data":{}})).into_response(), NetworkError),
        ] {
            let (view, _) = tokio::join!(service.refresh_profile(), async {
                rx.recv().await.unwrap().2.send(response).unwrap();
            });
            assert_eq!(view.health, health);
            assert_eq!(view.status, AccountAuthStatus::Authenticated);
            let profile = view.profile.unwrap();
            assert!(profile.vip_active && profile.vip_due_date.is_none());
            assert_eq!(profile.vip_label.as_deref(), Some("vip"));
            assert!(view.checked_at.is_some());
            assert!(!view.notice.unwrap_or_default().contains("private-body"));
            assert_eq!(service.active_playback_auth().await.1.unwrap().uid,77);
        }
        for body in [
            json!({"code":-101}),
            json!({"code":0,"data":{"isLogin":false}}),
        ] {
            let (view, _) = tokio::join!(service.refresh_profile(), async {
                rx.recv()
                    .await
                    .unwrap()
                    .2
                    .send(Json(body).into_response())
                    .unwrap();
            });
            assert_eq!(view.status, AccountAuthStatus::Expired);
            assert_eq!(view.active_playback_source, "guest");
            assert!(service.active_playback_auth().await.1.is_none());
            assert!(service.store.load().unwrap().is_some());
        }
    }

    #[tokio::test]
    async fn linked_response_is_rejected_after_expiry_even_without_generation_change() {
        let (service, mut rx) = setup().await;
        let generation = service.set_test_authenticated(42).await;
        let session = service.session().await.unwrap();
        let old = service.personal(session).await.unwrap();
        let (result, _) = tokio::join!(service.data(session, "/private"), async {
            let pending = rx.recv().await.unwrap().2;
            let (view, _) = tokio::join!(service.refresh_profile(), async {
                rx.recv()
                    .await
                    .unwrap()
                    .2
                    .send(Json(json!({"code":-101})).into_response())
                    .unwrap()
            });
            assert_eq!(view.status, AccountAuthStatus::Expired);
            assert_eq!(view.generation, generation);
            pending
                .send(Json(json!({"code":0,"data":{}})).into_response())
                .unwrap();
        });
        assert_eq!(result, Err(ApiError::Login));
        assert!(!Arc::ptr_eq(&old, &service.state.read().await.personal));
        assert!(service.authenticated(session).await.is_err());
    }

    #[tokio::test]
    async fn linked_wbi_retries_signature_once_but_never_retries_challenges() {
        let (service, mut rx) = setup().await;
        service.set_test_authenticated(42).await;
        let session = service.session().await.unwrap();
        let (result, _) = tokio::join!(service.recommendations(session), async {
            for _ in 0..2 {
                let (uri, _, reply) = rx.recv().await.unwrap();
                assert_eq!(uri.path(), "/x/web-interface/nav");
                reply.send(nav()).unwrap();
                let (uri, headers, reply) = rx.recv().await.unwrap();
                assert!(headers.contains_key("cookie"));
                let q = uri.query().unwrap();
                assert!(
                    q.contains("w_rid=") && q.contains("fresh_idx_1h=1") && q.contains("ps=30")
                );
                reply
                    .send(Json(json!({"code":-4030,"message":"wbi 签名错误"})).into_response())
                    .unwrap()
            }
        });
        assert_eq!(result, Err(ApiError::Signature));
        let (result, _) = tokio::join!(service.recommendations(session), async {
            let (uri, _, reply) = rx.recv().await.unwrap();
            assert!(uri.path().ends_with("/rcmd"));
            reply
                .send(Json(json!({"code":-352,"message":"wbi 签名错误"})).into_response())
                .unwrap()
        });
        assert_eq!(result, Err(ApiError::Restricted));
        assert!(rx.try_recv().is_err());
    }

    #[tokio::test]
    async fn late_refresh_and_poll_cannot_restore_logged_out_account() {
        let (service, mut rx) = setup().await;
        service.store.save(&creds()).unwrap();
        let (view, _) = tokio::join!(service.refresh_profile(), async {
            let reply = rx.recv().await.unwrap().2;
            service.logout().await.unwrap();
            reply
                .send(Json(json!({"code":-101})).into_response())
                .unwrap();
        });
        assert_eq!(view.status, AccountAuthStatus::Guest);
        let (poll, _) = tokio::join!(service.qr_poll("test&key", false), async {
            let reply = answer_poll(&mut rx).await;
            service.logout().await.unwrap();
            reply.send(nav()).unwrap();
        });
        assert_eq!(poll.unwrap().status, QrPollStatus::Error);
        assert_eq!(service.generation(), 2);
        assert!(service.store.load().unwrap().is_none());
        assert!(service.status().await.profile.is_none());
    }

    struct ReadOnlyStore;

    impl AccountCredentialStore for ReadOnlyStore {
        fn load(&self) -> Result<Option<AccountCredentials>, LoadError> {
            Ok(Some(creds()))
        }
        fn save(&self, _: &AccountCredentials) -> Result<(), String> {
            Err("save failed".into())
        }
        fn clear(&self) -> Result<(), String> {
            unreachable!()
        }
    }

    #[tokio::test]
    async fn failed_save_preserves_previous_session() {
        let (mut service, mut rx) = setup().await;
        service.store = Box::new(ReadOnlyStore);
        assert_eq!(service.active_playback_auth().await.1.unwrap().uid, 77);
        let (result, _) = tokio::join!(service.qr_poll("test&key", false), async {
            answer_poll(&mut rx).await.send(nav()).unwrap();
        });
        assert_eq!(result.err().as_deref(), Some("save failed"));
        assert_eq!(service.generation(), 0);
        assert_eq!(service.active_playback_auth().await.1.unwrap().uid, 77);
    }

    // 首次读取或清除失败，之后恢复，模拟钥匙串暂时被锁。
    #[derive(Default)]
    struct FlakyStore {
        loads: AtomicU64,
        clears: Arc<AtomicU64>,
        saves: Arc<AtomicU64>,
    }

    impl AccountCredentialStore for FlakyStore {
        fn load(&self) -> Result<Option<AccountCredentials>, LoadError> {
            match self.loads.fetch_add(1, Ordering::Relaxed) {
                0 => Err(LoadError::Locked("load failed".into())),
                _ => Ok(Some(creds())),
            }
        }
        fn save(&self, _: &AccountCredentials) -> Result<(), String> {
            self.saves.fetch_add(1, Ordering::Relaxed);
            Ok(())
        }
        fn clear(&self) -> Result<(), String> {
            match self.clears.fetch_add(1, Ordering::Relaxed) {
                0 => Err("clear failed".into()),
                _ => Ok(()),
            }
        }
    }

    #[tokio::test]
    async fn failed_logout_keeps_the_session_and_can_be_retried() {
        let (mut service, _rx) = setup().await;
        service.store = Box::new(FlakyStore {
            loads: AtomicU64::new(1),
            ..Default::default()
        });
        assert_eq!(service.active_playback_auth().await.1.unwrap().uid, 77);
        assert_eq!(
            service.logout().await.err().as_deref(),
            Some("clear failed")
        );
        assert_eq!(service.generation(), 0);
        assert_eq!(service.active_playback_auth().await.1.unwrap().uid, 77);
        assert_eq!(
            service.logout().await.unwrap().status,
            AccountAuthStatus::Guest
        );
        assert!(service.active_playback_auth().await.1.is_none());
    }

    #[tokio::test]
    async fn refresh_rereads_credentials_after_a_failed_load() {
        let (mut service, mut rx) = setup().await;
        service.store = Box::<FlakyStore>::default();
        let view = service.status().await;
        assert_eq!(view.status, AccountAuthStatus::Locked);
        assert_eq!(view.active_playback_source, "guest");
        assert_eq!(view.notice.as_deref(), Some("load failed"));
        assert!(service.logout().await.is_err());
        assert_eq!(service.generation(), 0);
        // 其他读取不会反复触发系统授权。
        assert!(service.active_playback_auth().await.1.is_none());
        let (view, _) = tokio::time::timeout(std::time::Duration::from_secs(10), async {
            tokio::join!(service.refresh_profile(), async {
                let body = json!({"code":0,"data":{"isLogin":true,"mid":77,"uname":"user"}});
                let reply = rx.recv().await.unwrap().2;
                reply.send(Json(body).into_response()).unwrap();
            })
        })
        .await
        .unwrap();
        assert_eq!(view.status, AccountAuthStatus::Authenticated);
        assert!(view.profile.is_some() && view.notice.is_none());
        assert_eq!(view.generation, 1);
    }

    #[tokio::test]
    async fn locked_login_requires_explicit_replacement() {
        let (mut service, mut rx) = setup().await;
        let store = FlakyStore::default();
        let saves = store.saves.clone();
        let clears = store.clears.clone();
        service.store = Box::new(store);
        assert!(service.logout().await.is_err());
        assert_eq!(clears.load(Ordering::Relaxed), 0);
        for confirmed in [false, true] {
            let (result, _) = tokio::join!(service.qr_poll("test&key", confirmed), async {
                answer_poll(&mut rx).await.send(nav()).unwrap();
            });
            assert_eq!(result.is_ok(), confirmed);
            assert_eq!(saves.load(Ordering::Relaxed), u64::from(confirmed));
            assert_eq!(service.generation(), u64::from(confirmed));
        }
    }

    #[tokio::test]
    async fn damaged_audio_cache_does_not_fail_login_or_logout() {
        let (service, mut rx) = setup().await;
        let cache = crate::library::library_root().unwrap().join("cache/audio");
        std::fs::create_dir_all(&cache).unwrap();
        std::fs::write(cache.join("index.json"), "broken").unwrap();
        assert!(audio_cache::clear_account_cache().is_err());
        let (result, _) = tokio::join!(service.qr_poll("test&key", false), async {
            answer_poll(&mut rx).await.send(nav()).unwrap();
        });
        assert_eq!(result.unwrap().status, QrPollStatus::Authenticated);
        assert_eq!(
            service.logout().await.unwrap().status,
            AccountAuthStatus::Guest
        );
        std::fs::remove_dir_all(crate::library::library_root().unwrap()).unwrap();
    }
}
