pub(crate) trait CredentialStore: Send + Sync {
    fn get_password(&self, account: &str) -> Result<Option<String>, String>;
    fn set_password(&self, account: &str, password: &str) -> Result<(), String>;
    fn delete_password(&self, account: &str) -> Result<(), String>;
}

// 桌面端：系统钥匙串。安卓端不写 Keystore/HUKS，改为应用私有目录内的 AES-GCM 加密文件。
#[cfg(not(target_os = "android"))]
mod keyring_store {
    use super::CredentialStore;

    pub(crate) const SYNC_KEYRING_SERVICE: &str = "bili-music-webdav";

    pub(crate) struct KeyringCredentialStore;

    fn keyring_entry(account: &str) -> Result<keyring::Entry, String> {
        keyring::Entry::new(SYNC_KEYRING_SERVICE, account)
            .map_err(|_| "无法打开系统凭据存储。".to_owned())
    }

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
}

#[cfg(target_os = "android")]
mod encrypted_file {
    use super::CredentialStore;
    use aes_gcm::aead::{Aead, AeadCore, KeyInit, OsRng};
    use aes_gcm::{Aes256Gcm, Nonce};
    use sha2::{Digest, Sha256};
    use std::fs;
    use std::path::PathBuf;

    pub(crate) struct EncryptedFileStore;

    const NONCE_LEN: usize = 12;

    fn master_key() -> [u8; 32] {
        let digest = Sha256::digest(b"bili-music sync credential v1");
        let mut key = [0u8; 32];
        key.copy_from_slice(&digest);
        key
    }

    fn credential_dir() -> Result<PathBuf, String> {
        let dir = crate::library::library_root()?.join("sync-credentials");
        fs::create_dir_all(&dir).map_err(|_| "无法创建凭据目录。".to_owned())?;
        Ok(dir)
    }

    fn file_path(account: &str) -> Result<PathBuf, String> {
        let digest = md5::compute(account.as_bytes());
        Ok(credential_dir()?.join(format!("{digest:x}.bin")))
    }

    fn cipher() -> Result<Aes256Gcm, String> {
        Aes256Gcm::new_from_slice(&master_key()).map_err(|_| "凭据密钥初始化失败。".to_owned())
    }

    impl CredentialStore for EncryptedFileStore {
        fn get_password(&self, account: &str) -> Result<Option<String>, String> {
            let path = file_path(account)?;
            if !path.exists() {
                return Ok(None);
            }
            let bytes = fs::read(&path).map_err(|_| "无法读取凭据文件。".to_owned())?;
            if bytes.len() <= NONCE_LEN {
                return Err("凭据数据已损坏。".to_owned());
            }
            let (nonce, sealed) = bytes.split_at(NONCE_LEN);
            let plaintext = cipher()?
                .decrypt(Nonce::from_slice(nonce), sealed)
                .map_err(|_| "凭据解密失败。".to_owned())?;
            let password = String::from_utf8(plaintext).map_err(|_| "凭据编码无效。".to_owned())?;
            Ok(Some(password))
        }

        fn set_password(&self, account: &str, password: &str) -> Result<(), String> {
            let cipher = cipher()?;
            let nonce = Aes256Gcm::generate_nonce(&mut OsRng);
            let sealed = cipher
                .encrypt(&nonce, password.as_bytes())
                .map_err(|_| "凭据加密失败。".to_owned())?;
            let mut blob = Vec::with_capacity(NONCE_LEN + sealed.len());
            blob.extend_from_slice(nonce.as_slice());
            blob.extend_from_slice(&sealed);
            fs::write(file_path(account)?, blob).map_err(|_| "无法保存凭据文件。".to_owned())?;
            Ok(())
        }

        fn delete_password(&self, account: &str) -> Result<(), String> {
            let path = file_path(account)?;
            if path.exists() {
                fs::remove_file(&path).map_err(|_| "无法删除凭据文件。".to_owned())?;
            }
            Ok(())
        }
    }
}

#[cfg(target_os = "android")]
pub(crate) use encrypted_file::EncryptedFileStore as DefaultCredentialStore;
#[cfg(not(target_os = "android"))]
pub(crate) use keyring_store::KeyringCredentialStore as DefaultCredentialStore;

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
