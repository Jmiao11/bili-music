#[cfg(feature = "update-test")]
pub(crate) const SYNC_KEYRING_SERVICE: &str = "bili-music-webdav-update-test";
#[cfg(not(feature = "update-test"))]
pub(crate) const SYNC_KEYRING_SERVICE: &str = "bili-music-webdav";

const READ_FAILURE: &str =
    "系统不允许读取 WebDAV 密码，原配置已保留。请允许访问后重新打开设置重试。";

pub(crate) trait CredentialStore: Send + Sync {
    fn get_password(&self, account: &str) -> Result<Option<String>, String>;
    fn set_password(&self, account: &str, password: &str) -> Result<(), String>;
    fn delete_password(&self, account: &str) -> Result<(), String>;
}

pub(crate) struct KeyringCredentialStore;

#[cfg(desktop)]
fn keyring_entry(account: &str) -> Result<keyring::Entry, String> {
    keyring::Entry::new(SYNC_KEYRING_SERVICE, account)
        .map_err(|_| "无法打开系统凭据存储。".to_owned())
}

#[cfg(desktop)]
impl CredentialStore for KeyringCredentialStore {
    fn get_password(&self, account: &str) -> Result<Option<String>, String> {
        match keyring_entry(account)
            .map_err(|_| READ_FAILURE)?
            .get_password()
        {
            Ok(password) => Ok(Some(password)),
            Err(keyring::Error::NoEntry) => Ok(None),
            Err(_) => Err(READ_FAILURE.to_owned()),
        }
    }

    fn set_password(&self, account: &str, password: &str) -> Result<(), String> {
        keyring_entry(account)?
            .set_password(password)
            .map_err(|_| "无法保存 WebDAV 密码。".to_owned())
    }

    fn delete_password(&self, account: &str) -> Result<(), String> {
        match keyring_entry(account)?.delete_credential() {
            Ok(()) | Err(keyring::Error::NoEntry) => Ok(()),
            Err(_) => Err("无法清除 WebDAV 密码。".to_owned()),
        }
    }
}

#[cfg(target_os = "android")]
fn webdav_password<T: serde::de::DeserializeOwned>(
    account: &str,
    action: &str,
    value: Option<&str>,
) -> Result<T, String> {
    let key = crate::storage::sha256_hex(account.as_bytes());
    crate::mobile::android::call(
        "webDavPassword",
        serde_json::json!({ "key": key, "action": action, "value": value }),
    )
}

#[cfg(target_os = "android")]
impl CredentialStore for KeyringCredentialStore {
    fn get_password(&self, account: &str) -> Result<Option<String>, String> {
        #[derive(serde::Deserialize)]
        struct Saved {
            value: Option<String>,
        }
        webdav_password::<Saved>(account, "read", None)
            .map(|saved| saved.value)
            .map_err(|_| READ_FAILURE.to_owned())
    }

    fn set_password(&self, account: &str, password: &str) -> Result<(), String> {
        webdav_password(account, "write", Some(password))
    }

    fn delete_password(&self, account: &str) -> Result<(), String> {
        webdav_password(account, "clear", None)
    }
}

#[cfg(all(mobile, not(target_os = "android")))]
impl CredentialStore for KeyringCredentialStore {
    fn get_password(&self, _account: &str) -> Result<Option<String>, String> {
        Ok(None)
    }

    fn set_password(&self, _account: &str, _password: &str) -> Result<(), String> {
        Err(crate::mobile::SYNC_LATER.to_owned())
    }

    fn delete_password(&self, _account: &str) -> Result<(), String> {
        Ok(())
    }
}

#[cfg(test)]
#[derive(Default)]
pub(crate) struct MemoryCredentialStore(
    std::sync::Mutex<std::collections::HashMap<String, String>>,
);

#[cfg(test)]
impl CredentialStore for MemoryCredentialStore {
    fn get_password(&self, account: &str) -> Result<Option<String>, String> {
        Ok(self.0.lock().unwrap().get(account).cloned())
    }

    fn set_password(&self, account: &str, password: &str) -> Result<(), String> {
        self.0
            .lock()
            .unwrap()
            .insert(account.to_owned(), password.to_owned());
        Ok(())
    }

    fn delete_password(&self, account: &str) -> Result<(), String> {
        self.0.lock().unwrap().remove(account);
        Ok(())
    }
}
