use serde::{Deserialize, Serialize};
use std::fmt;

#[cfg(all(desktop, feature = "update-test"))]
pub(crate) const ACCOUNT_KEYRING_SERVICE: &str = "bili-music-account-update-test";
#[cfg(all(desktop, not(feature = "update-test")))]
pub(crate) const ACCOUNT_KEYRING_SERVICE: &str = "bili-music-account";

#[derive(Clone, Serialize, Deserialize)]
pub(crate) struct AccountCredentials {
    pub sessdata: String,
    pub bili_jct: String,
    pub dede_user_id: String,
    pub dede_user_id_ck_md5: String,
    pub refresh_token: Option<String>,
    pub saved_at: u64,
}

impl fmt::Debug for AccountCredentials {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("AccountCredentials")
            .field("sessdata", &"[REDACTED]")
            .field("bili_jct", &"[REDACTED]")
            .field("dede_user_id", &"[REDACTED]")
            .field("dede_user_id_ck_md5", &"[REDACTED]")
            .field("refresh_token", &"[REDACTED]")
            .field("saved_at", &self.saved_at)
            .finish()
    }
}

impl AccountCredentials {
    pub(super) fn validate(&self) -> Result<(), String> {
        if self.sessdata.trim().is_empty()
            || [
                &self.sessdata,
                &self.bili_jct,
                &self.dede_user_id,
                &self.dede_user_id_ck_md5,
            ]
            .iter()
            .any(|value| value.bytes().any(|c| !c.is_ascii_graphic() || c == b';'))
        {
            return Err(format!("登录凭据无效，请{}", super::RELOGIN));
        }
        Ok(())
    }

    pub(super) fn cookie_header(&self) -> String {
        let mut header = format!("SESSDATA={}", self.sessdata);
        for (name, value) in [
            ("bili_jct", &self.bili_jct),
            ("DedeUserID", &self.dede_user_id),
            ("DedeUserID__ckMd5", &self.dede_user_id_ck_md5),
        ] {
            if !value.is_empty() {
                header.push_str(&format!("; {name}={value}"));
            }
        }
        header
    }

    pub(super) fn uid(&self) -> Option<u64> {
        self.dede_user_id.parse().ok()
    }
}

#[derive(Debug)]
pub(crate) enum LoadError {
    Locked(String),
    Invalid(String),
}

#[cfg(any(desktop, target_os = "android"))]
fn locked() -> LoadError {
    let store = if cfg!(target_os = "macos") {
        "系统钥匙串"
    } else if cfg!(windows) {
        "系统凭据管理器"
    } else {
        "系统加密存储"
    };
    LoadError::Locked(format!(
        "{store}没有允许读取，登录信息还在。请允许访问后重试。"
    ))
}

fn decode(value: &str) -> Result<AccountCredentials, LoadError> {
    let creds: AccountCredentials = serde_json::from_str(value)
        .map_err(|_| LoadError::Invalid(format!("登录凭据格式无效，请{}", super::RELOGIN)))?;
    creds.validate().map_err(LoadError::Invalid)?;
    Ok(creds)
}

pub(crate) trait AccountCredentialStore: Send + Sync {
    fn load(&self) -> Result<Option<AccountCredentials>, LoadError>;
    fn save(&self, creds: &AccountCredentials) -> Result<(), String>;
    fn clear(&self) -> Result<(), String>;
}

pub(crate) struct KeyringAccountCredentialStore;

#[cfg(desktop)]
fn entry() -> Result<keyring::Entry, String> {
    keyring::Entry::new(ACCOUNT_KEYRING_SERVICE, "bilibili-session")
        .map_err(|_| "无法打开系统凭据存储。".into())
}

#[cfg(desktop)]
impl AccountCredentialStore for KeyringAccountCredentialStore {
    fn load(&self) -> Result<Option<AccountCredentials>, LoadError> {
        match entry().map_err(|_| locked())?.get_password() {
            Ok(value) => decode(&value).map(Some),
            Err(keyring::Error::NoEntry) => Ok(None),
            Err(_) => Err(locked()),
        }
    }

    fn save(&self, creds: &AccountCredentials) -> Result<(), String> {
        let value = serde_json::to_string(creds).map_err(|_| "无法编码登录凭据。")?;
        entry()?
            .set_password(&value)
            .map_err(|_| "无法保存登录凭据。".into())
    }

    fn clear(&self) -> Result<(), String> {
        match entry()?.delete_credential() {
            Ok(()) | Err(keyring::Error::NoEntry) => Ok(()),
            Err(_) => Err("无法清除登录凭据。".into()),
        }
    }
}

/// 加密和存文件都在 Kotlin 的 AccountVault 里。
#[cfg(target_os = "android")]
impl AccountCredentialStore for KeyringAccountCredentialStore {
    fn load(&self) -> Result<Option<AccountCredentials>, LoadError> {
        #[derive(Deserialize)]
        struct Saved {
            value: Option<String>,
        }
        let saved: Saved = crate::mobile::android::call("loadAccount", ()).map_err(|_| locked())?;
        saved.value.as_deref().map(decode).transpose()
    }

    fn save(&self, creds: &AccountCredentials) -> Result<(), String> {
        let value = serde_json::to_string(creds).map_err(|_| "无法编码登录凭据。")?;
        crate::mobile::android::call("saveAccount", serde_json::json!({ "value": value }))
    }

    fn clear(&self) -> Result<(), String> {
        crate::mobile::android::call("clearAccount", ())
    }
}

/// iPhone 还没接系统密钥库：一直是游客，也不会明文落盘。
#[cfg(all(mobile, not(target_os = "android")))]
impl AccountCredentialStore for KeyringAccountCredentialStore {
    fn load(&self) -> Result<Option<AccountCredentials>, LoadError> {
        Ok(None)
    }

    fn save(&self, _creds: &AccountCredentials) -> Result<(), String> {
        Err(crate::mobile::LOGIN_LATER.to_owned())
    }

    fn clear(&self) -> Result<(), String> {
        Ok(())
    }
}

#[cfg(test)]
#[derive(Default)]
pub(crate) struct MemoryAccountCredentialStore(pub std::sync::Mutex<Option<AccountCredentials>>);

#[cfg(test)]
impl AccountCredentialStore for MemoryAccountCredentialStore {
    fn load(&self) -> Result<Option<AccountCredentials>, LoadError> {
        Ok(self.0.lock().unwrap().clone())
    }

    fn save(&self, creds: &AccountCredentials) -> Result<(), String> {
        *self.0.lock().unwrap() = Some(creds.clone());
        Ok(())
    }

    fn clear(&self) -> Result<(), String> {
        *self.0.lock().unwrap() = None;
        Ok(())
    }
}

#[cfg(test)]
#[test]
fn corrupt_credentials_require_login_instead_of_unlocking() {
    assert!(matches!(decode("broken"), Err(LoadError::Invalid(_))));
}
