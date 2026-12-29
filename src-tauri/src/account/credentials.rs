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

pub(crate) trait AccountCredentialStore: Send + Sync {
    fn load(&self) -> Result<Option<AccountCredentials>, String>;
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
    fn load(&self) -> Result<Option<AccountCredentials>, String> {
        match entry()?.get_password() {
            Ok(value) => {
                let creds: AccountCredentials =
                    serde_json::from_str(&value).map_err(|_| "登录凭据格式无效。")?;
                creds.validate()?;
                Ok(Some(creds))
            }
            Err(keyring::Error::NoEntry) => Ok(None),
            Err(_) => Err("无法读取登录凭据。".into()),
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
    fn load(&self) -> Result<Option<AccountCredentials>, String> {
        #[derive(Deserialize)]
        struct Saved {
            value: Option<String>,
        }
        let saved: Saved = crate::mobile::android::call("loadAccount", ())?;
        let Some(value) = saved.value else {
            return Ok(None);
        };
        let creds: AccountCredentials =
            serde_json::from_str(&value).map_err(|_| "登录凭据格式无效，请重新登录。")?;
        creds.validate()?;
        Ok(Some(creds))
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
    fn load(&self) -> Result<Option<AccountCredentials>, String> {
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
    fn load(&self) -> Result<Option<AccountCredentials>, String> {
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
