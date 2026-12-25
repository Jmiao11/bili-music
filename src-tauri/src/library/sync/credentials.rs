pub(crate) const SYNC_KEYRING_SERVICE: &str = "bili-music-webdav";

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
        match keyring_entry(account)?.get_password() {
            Ok(password) => Ok(Some(password)),
            Err(keyring::Error::NoEntry) => Ok(None),
            Err(_) => Err("无法读取 WebDAV 密码。".to_owned()),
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

/// 手机还没接系统密钥库：没有已存的密码，也不会明文落盘。
#[cfg(mobile)]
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
