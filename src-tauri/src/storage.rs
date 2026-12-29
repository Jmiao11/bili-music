use crate::library::{atomic_temp_path, Versioned};
use serde::{Deserialize, Serialize};
use std::cell::Cell;
use std::fs::{self, File};
use std::io::Write;
use std::marker::PhantomData;
use std::path::Path;
use std::rc::Rc;
use std::sync::{Mutex, MutexGuard};

// ponytail: one process-wide lock; keep file I/O short and compute outside it.
static STORAGE_LOCK: Mutex<()> = Mutex::new(());
thread_local! {
    static HELD: Cell<bool> = const { Cell::new(false) };
}

pub(crate) struct StorageGuard {
    _lock: MutexGuard<'static, ()>,
    _not_send: PhantomData<Rc<()>>,
    retry_until: Cell<Option<std::time::Instant>>,
    #[cfg(test)]
    injecting: Cell<bool>,
}

#[cfg(test)]
thread_local! {
    static TEST_ROOT: std::cell::RefCell<Option<std::path::PathBuf>> = const { std::cell::RefCell::new(None) };
    static BEFORE_LOCK: std::cell::RefCell<Option<Box<dyn FnOnce()>>> = const { std::cell::RefCell::new(None) };
    static AFTER_READ: std::cell::RefCell<Option<Box<dyn FnMut(&Path) -> bool>>> = const { std::cell::RefCell::new(None) };
}

#[cfg(test)]
pub(crate) fn set_test_root(root: std::path::PathBuf) {
    TEST_ROOT.with(|slot| *slot.borrow_mut() = Some(root));
}
#[cfg(test)]
pub(crate) fn test_root() -> Option<std::path::PathBuf> {
    TEST_ROOT.with(|slot| slot.borrow().clone())
}
#[cfg(test)]
pub(crate) fn before_lock(hook: impl FnOnce() + 'static) {
    BEFORE_LOCK.with(|slot| *slot.borrow_mut() = Some(Box::new(hook)));
}
#[cfg(test)]
pub(crate) fn after_read(hook: impl FnMut(&Path) -> bool + 'static) {
    AFTER_READ.with(|slot| *slot.borrow_mut() = Some(Box::new(hook)));
}
#[cfg(test)]
fn notify_read(path: &Path) {
    let hook = AFTER_READ.with(|slot| slot.borrow_mut().take());
    if let Some(mut hook) = hook {
        if !hook(path) {
            AFTER_READ.with(|slot| *slot.borrow_mut() = Some(hook));
        }
    }
}

pub(crate) fn lock_storage() -> Result<StorageGuard, String> {
    #[cfg(test)]
    if let Some(hook) = BEFORE_LOCK.with(|slot| slot.borrow_mut().take()) {
        hook();
    }
    if HELD.with(Cell::get) {
        return Err("存储锁不可重入。".to_owned());
    }
    let guard = STORAGE_LOCK
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner());
    HELD.with(|held| held.set(true));
    let guard = StorageGuard {
        _lock: guard,
        _not_send: PhantomData,
        retry_until: Cell::new(None),
        #[cfg(test)]
        injecting: Cell::new(false),
    };
    if let Some(root) = UI_ROOT.get() {
        ensure_ready(&guard, root)?;
    }
    #[cfg(test)]
    if let Some(root) = test_root() {
        ensure_ready(&guard, &root)?;
    }
    Ok(guard)
}

impl Drop for StorageGuard {
    fn drop(&mut self) {
        HELD.with(|held| held.set(false));
    }
}

pub(crate) fn read_json_or_default<T>(_: &StorageGuard, path: &Path) -> Result<T, String>
where
    T: for<'de> Deserialize<'de> + Default + Versioned,
{
    let value = read_json_impl(path);
    #[cfg(test)]
    notify_read(path);
    value
}

pub(crate) fn write_json_atomic<T: Serialize>(
    guard: &StorageGuard,
    path: &Path,
    value: &T,
) -> Result<(), String> {
    before_write(guard, path).map_err(|e| e.to_string())?;
    write_json_impl(path, value)
}

// Audio-cache indices have their own lock and never acquire STORAGE_LOCK.
pub(crate) fn read_json_or_default_without_storage_lock<T>(path: &Path) -> Result<T, String>
where
    T: for<'de> Deserialize<'de> + Default + Versioned,
{
    read_json_impl(path)
}

pub(crate) fn write_json_atomic_without_storage_lock<T: Serialize>(
    path: &Path,
    value: &T,
) -> Result<(), String> {
    write_json_impl(path, value)
}

pub(crate) fn read(_: &StorageGuard, path: impl AsRef<Path>) -> std::io::Result<Vec<u8>> {
    let path = path.as_ref();
    let value = fs::read(path);
    #[cfg(test)]
    notify_read(path);
    value
}
pub(crate) fn read_to_string(_: &StorageGuard, path: impl AsRef<Path>) -> std::io::Result<String> {
    fs::read_to_string(path)
}
#[cfg(not(target_os = "android"))]
pub(crate) fn rename(
    guard: &StorageGuard,
    from: impl AsRef<Path>,
    to: impl AsRef<Path>,
) -> std::io::Result<()> {
    before_write(guard, to.as_ref())?;
    fs::rename(from, to)
}
pub(crate) fn copy(
    guard: &StorageGuard,
    from: impl AsRef<Path>,
    to: impl AsRef<Path>,
) -> std::io::Result<u64> {
    before_write(guard, to.as_ref())?;
    fs::copy(from, to)
}
pub(crate) fn remove_file(guard: &StorageGuard, path: impl AsRef<Path>) -> std::io::Result<()> {
    before_write(guard, path.as_ref())?;
    fs::remove_file(path)
}
#[cfg(test)]
pub(crate) fn create_file(_: &StorageGuard, path: impl AsRef<Path>) -> std::io::Result<File> {
    File::create(path)
}

pub(crate) fn backup_once(guard: &StorageGuard, path: &Path, bytes: &[u8]) -> std::io::Result<()> {
    before_write(guard, path)?;
    let mut file = match fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(path)
    {
        Ok(file) => file,
        Err(error)
            if error.kind() == std::io::ErrorKind::AlreadyExists
                && fs::symlink_metadata(path)
                    .is_ok_and(|metadata| metadata.file_type().is_file()) =>
        {
            return Ok(())
        }
        Err(error) => return Err(error),
    };
    if let Err(error) = file.write_all(bytes).and_then(|()| file.sync_all()) {
        drop(file);
        let _ = fs::remove_file(path);
        return Err(error);
    }
    Ok(())
}

enum AtomicWriteError {
    Write(std::io::Error),
    Sync(std::io::Error),
    Save(std::io::Error),
}

impl AtomicWriteError {
    fn into_io(self) -> std::io::Error {
        match self {
            Self::Write(error) | Self::Sync(error) | Self::Save(error) => error,
        }
    }
}

// JSON and raw imports share file writing and replacement. The rename replaces the old
// file in one step, so a crash leaves either the old or the new file, never none.
fn replace_file_bytes(target: &Path, tmp: &Path, chunks: &[&[u8]]) -> Result<(), AtomicWriteError> {
    let replaced = (|| {
        let mut file = File::create(tmp).map_err(AtomicWriteError::Write)?;
        for chunk in chunks {
            file.write_all(chunk).map_err(AtomicWriteError::Write)?;
        }
        file.sync_all().map_err(AtomicWriteError::Sync)?;
        drop(file);
        fs::rename(tmp, target).map_err(AtomicWriteError::Save)
    })();
    if replaced.is_err() {
        let _ = fs::remove_file(tmp);
    }
    replaced
}

pub(crate) fn write_bytes_atomic(
    guard: &StorageGuard,
    target: &Path,
    bytes: &[u8],
) -> std::io::Result<()> {
    before_write(guard, target)?;
    replace_file_bytes(target, &atomic_temp_path(target), &[bytes])
        .map_err(AtomicWriteError::into_io)
}

fn read_json_impl<T>(path: &Path) -> Result<T, String>
where
    T: for<'de> Deserialize<'de> + Default + Versioned,
{
    let contents = match fs::read_to_string(path) {
        Ok(contents) => contents,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(T::default()),
        Err(error) => return Err(format!("无法读取 {}：{error}", path.display())),
    };
    let parsed: T = serde_json::from_str(&contents)
        .map_err(|error| format!("{} 格式损坏：{error}", path.display()))?;
    parsed.ensure_supported_version(path)?;
    Ok(parsed)
}

fn write_json_impl<T: Serialize>(target: &Path, value: &T) -> Result<(), String> {
    let parent = target
        .parent()
        .ok_or_else(|| format!("无法确定 {} 的父目录。", target.display()))?;
    fs::create_dir_all(parent)
        .map_err(|error| format!("无法创建资料库目录 {}：{error}", parent.display()))?;

    let tmp = atomic_temp_path(target);
    let json = serde_json::to_string_pretty(value)
        .map_err(|error| format!("资料库序列化失败：{error}"))?;

    replace_file_bytes(target, &tmp, &[json.as_bytes(), b"\n"]).map_err(|error| match error {
        AtomicWriteError::Write(error) => format!("无法写入 {}：{error}", tmp.display()),
        AtomicWriteError::Sync(error) => format!("无法同步 {}：{error}", tmp.display()),
        AtomicWriteError::Save(error) => format!("无法保存资料库 {}：{error}", target.display()),
    })
}

pub(crate) const STAGED_MANIFEST_FILE: &str = ".staged-commit.manifest";
const STAGED_MANIFEST_TMP_FILE: &str = ".staged-commit.manifest.tmp";
const STAGED_MANIFEST_VERSION: u32 = 1;

#[derive(Clone, Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub(crate) struct StagedFileEntry {
    pub(crate) target: String,
    pub(crate) temp: String,
    pub(crate) sha256: String,
}

#[derive(Clone, Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub(crate) struct StagedManifest {
    pub(crate) version: u32,
    pub(crate) entries: Vec<StagedFileEntry>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum RecoveryOutcome {
    NoManifest,
    AlreadyCompleted,
    CompletedRemaining,
}

pub(crate) fn sha256_hex(bytes: &[u8]) -> String {
    const K: [u32; 64] = [
        0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4,
        0xab1c5ed5, 0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe,
        0x9bdc06a7, 0xc19bf174, 0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f,
        0x4a7484aa, 0x5cb0a9dc, 0x76f988da, 0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7,
        0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967, 0x27b70a85, 0x2e1b2138, 0x4d2c6dfc,
        0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85, 0xa2bfe8a1, 0xa81a664b,
        0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070, 0x19a4c116,
        0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
        0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7,
        0xc67178f2,
    ];
    let mut h: [u32; 8] = [
        0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab,
        0x5be0cd19,
    ];

    let bit_len = (bytes.len() as u64).wrapping_mul(8);
    let mut padded = bytes.to_vec();
    padded.push(0x80);
    while (padded.len() % 64) != 56 {
        padded.push(0);
    }
    padded.extend_from_slice(&bit_len.to_be_bytes());

    for block in padded.chunks_exact(64) {
        let mut w = [0u32; 64];
        for (idx, chunk) in block.chunks_exact(4).enumerate() {
            w[idx] = u32::from_be_bytes([chunk[0], chunk[1], chunk[2], chunk[3]]);
        }
        for i in 16..64 {
            let s0 = w[i - 15].rotate_right(7) ^ w[i - 15].rotate_right(18) ^ (w[i - 15] >> 3);
            let s1 = w[i - 2].rotate_right(17) ^ w[i - 2].rotate_right(19) ^ (w[i - 2] >> 10);
            w[i] = w[i - 16]
                .wrapping_add(s0)
                .wrapping_add(w[i - 7])
                .wrapping_add(s1);
        }
        let [mut a, mut b, mut c, mut d, mut e, mut f, mut g, mut hh] = h;
        for i in 0..64 {
            let s1 = e.rotate_right(6) ^ e.rotate_right(11) ^ e.rotate_right(25);
            let ch = (e & f) ^ ((!e) & g);
            let temp1 = hh
                .wrapping_add(s1)
                .wrapping_add(ch)
                .wrapping_add(K[i])
                .wrapping_add(w[i]);
            let s0 = a.rotate_right(2) ^ a.rotate_right(13) ^ a.rotate_right(22);
            let maj = (a & b) ^ (a & c) ^ (b & c);
            let temp2 = s0.wrapping_add(maj);

            hh = g;
            g = f;
            f = e;
            e = d.wrapping_add(temp1);
            d = c;
            c = b;
            b = a;
            a = temp1.wrapping_add(temp2);
        }
        for (acc, delta) in h.iter_mut().zip([a, b, c, d, e, f, g, hh]) {
            *acc = acc.wrapping_add(delta);
        }
    }

    let mut out = String::with_capacity(64);
    for word in h {
        use std::fmt::Write;
        let _ = write!(out, "{word:08x}");
    }
    out
}

fn is_safe_file_name(name: &str) -> bool {
    !name.is_empty()
        && !name.contains(':')
        && !name.contains('/')
        && !name.contains('\\')
        && !name.contains('\0')
        && name != "."
        && name != ".."
        && !name.contains("..")
}

fn sync_parent_dir(root: &Path) {
    #[cfg(unix)]
    if let Ok(dir) = File::open(root) {
        let _ = dir.sync_all();
    }
    #[cfg(not(unix))]
    let _ = root;
}

fn cleanup_staged_temps(root: &Path, entries: &[StagedFileEntry]) -> Result<(), String> {
    let mut errors = Vec::new();
    for entry in entries {
        let temp = root.join(&entry.temp);
        if temp.exists() {
            if let Err(error) = fs::remove_file(&temp) {
                errors.push(format!("{}: {error}", entry.temp));
            }
        }
    }
    if errors.is_empty() {
        Ok(())
    } else {
        Err(errors.join("；"))
    }
}

fn cleanup_orphan_stage_files(root: &Path) {
    let Ok(read_dir) = fs::read_dir(root) else {
        return;
    };
    for entry in read_dir.flatten() {
        let path = entry.path();
        if !path.is_file() {
            continue;
        }
        let Some(name) = path.file_name().and_then(|n| n.to_str()) else {
            continue;
        };
        if stage_file(name) {
            let _ = fs::remove_file(path);
        }
    }
}

fn stage_temp_files(
    _: &StorageGuard,
    root: &Path,
    files: &[(String, Vec<u8>)],
) -> Result<StagedManifest, String> {
    fs::create_dir_all(root)
        .map_err(|error| format!("无法创建数据目录 {}：{error}", root.display()))?;
    let batch_id = uuid::Uuid::new_v4().simple().to_string();
    let mut entries = Vec::with_capacity(files.len());
    for (idx, (name, bytes)) in files.iter().enumerate() {
        if !is_safe_file_name(name) {
            let _ = cleanup_staged_temps(root, &entries);
            return Err(format!("非法提交文件名：{name}"));
        }
        let temp_name = format!("{name}.stage-tmp-{batch_id}-{idx}");
        let temp_path = root.join(&temp_name);
        let write_result = (|| {
            let mut file = File::create(&temp_path)?;
            file.write_all(bytes)?;
            file.sync_all()
        })();
        if let Err(error) = write_result {
            let _ = fs::remove_file(&temp_path);
            let _ = cleanup_staged_temps(root, &entries);
            return Err(format!("无法写入分阶段临时文件 {temp_name}：{error}"));
        }
        entries.push(StagedFileEntry {
            target: name.clone(),
            temp: temp_name,
            sha256: sha256_hex(bytes),
        });
    }
    Ok(StagedManifest {
        version: STAGED_MANIFEST_VERSION,
        entries,
    })
}

fn write_staged_manifest(
    guard: &StorageGuard,
    root: &Path,
    manifest: &StagedManifest,
) -> Result<(), String> {
    let manifest_tmp = root.join(STAGED_MANIFEST_TMP_FILE);
    let manifest_path = root.join(STAGED_MANIFEST_FILE);
    let json = serde_json::to_vec_pretty(manifest)
        .map_err(|error| format!("无法序列化提交清单：{error}"))?;
    {
        let mut file = File::create(&manifest_tmp)
            .map_err(|error| format!("无法创建提交清单临时文件：{error}"))?;
        file.write_all(&json)
            .and_then(|()| file.sync_all())
            .map_err(|error| {
                let _ = fs::remove_file(&manifest_tmp);
                format!("无法写入提交清单临时文件：{error}")
            })?;
    }
    replace(&manifest_tmp, &manifest_path, guard).map_err(|error| {
        let _ = fs::remove_file(&manifest_tmp);
        format!("无法落盘提交清单：{error}")
    })?;
    sync_parent_dir(root);
    Ok(())
}

const ROLLBACK_DIR: &str = ".staged-rollback";
const ROLLBACK_TMP: &str = ".staged-rollback.tmp";
#[cfg(target_os = "android")]
pub(crate) static STARTUP_WARNING: Mutex<Option<String>> = Mutex::new(None);
static UI_ROOT: std::sync::OnceLock<std::path::PathBuf> = std::sync::OnceLock::new();

// 在 startup 之前取得进程锁。只有持锁者可以替换上次退出后留下的套接字。
#[cfg(all(desktop, unix))]
pub(crate) fn try_lock_instance(
    root: &Path,
    socket: &Path,
) -> std::io::Result<Option<(File, std::os::unix::net::UnixDatagram)>> {
    use std::os::unix::fs::FileTypeExt;
    let lock = File::options()
        .create(true)
        .truncate(false)
        .write(true)
        .open(root.join(".lock"))?;
    match lock.try_lock() {
        Ok(()) => {}
        Err(std::fs::TryLockError::WouldBlock) => return Ok(None),
        Err(std::fs::TryLockError::Error(error)) => return Err(error),
    }
    if socket.try_exists()? && socket.symlink_metadata()?.file_type().is_socket() {
        fs::remove_file(socket)?;
    }
    Ok(Some((
        lock,
        std::os::unix::net::UnixDatagram::bind(socket)?,
    )))
}

pub(crate) fn startup(guard: &StorageGuard, root: &Path) -> Result<(), String> {
    // 安卓播放进程不运行界面入口，只读资料库，不能代替界面进程恢复。
    UI_ROOT.get_or_init(|| root.to_owned());
    recover_staged_commit(guard, root)
        .map(|_| ())
        .map_err(|error| {
            log_failure!("[storage] staged commit recovery failed: {error}");
            if error == ISOLATED_WARNING {
                error
            } else {
                "上次资料库写入尚未恢复。请检查存储空间和文件权限，关闭占用文件的程序后重试。"
                    .into()
            }
        })
}

fn ensure_ready(guard: &StorageGuard, root: &Path) -> Result<(), String> {
    for name in [ROLLBACK_DIR, STAGED_MANIFEST_FILE] {
        if root
            .join(name)
            .try_exists()
            .map_err(|e| format!("无法检查资料库恢复状态：{e}"))?
        {
            recover_staged_commit(guard, root)?;
            break;
        }
    }
    Ok(())
}

fn before_write(guard: &StorageGuard, path: &Path) -> std::io::Result<()> {
    #[cfg(test)]
    if guard.injecting.get() {
        return Ok(());
    }
    if let Some(root) = path.parent() {
        ensure_ready(guard, root).map_err(std::io::Error::other)?;
    }
    Ok(())
}

pub(crate) fn isolate_corrupt(path: &Path) -> std::io::Result<()> {
    let mut stamp = crate::library::now_millis_u64();
    loop {
        let mut backup = path.as_os_str().to_owned();
        backup.push(format!(".corrupt-{stamp}.backup"));
        if !Path::new(&backup).try_exists()? {
            return fs::rename(path, backup);
        }
        stamp += 1;
    }
}

fn stage_file(name: &str) -> bool {
    !name.ends_with(".backup")
        && (name.contains(".stage-tmp-")
            || name.ends_with(".stage-bak")
            || name == STAGED_MANIFEST_TMP_FILE)
}

const ISOLATED_WARNING: &str =
    "资料库恢复记录损坏，已隔离保留，现有文件未被覆盖。请核对资料后重试。";

fn quarantine(root: &Path) -> Result<RecoveryOutcome, String> {
    let isolate = || -> std::io::Result<()> {
        for entry in fs::read_dir(root)? {
            let entry = entry?;
            if stage_file(&entry.file_name().to_string_lossy()) {
                isolate_corrupt(&entry.path())?;
            }
        }
        for name in [STAGED_MANIFEST_FILE, ROLLBACK_DIR] {
            let path = root.join(name);
            if path.try_exists()? {
                isolate_corrupt(&path)?;
            }
        }
        Ok(())
    };
    isolate().map_err(|e| format!("恢复资料损坏，无法隔离，请检查文件占用和权限：{e}"))?;
    Err(ISOLATED_WARNING.into())
}

fn cleanup_rollback(tmp: &Path) -> std::io::Result<()> {
    if !fs::symlink_metadata(tmp)?.file_type().is_dir() {
        return Err(std::io::Error::other("回滚暂存路径不是目录"));
    }
    cleanup_orphan_stage_files(tmp);
    remove_if_present(&tmp.join(STAGED_MANIFEST_FILE))?;
    fs::remove_dir(tmp)
}

fn remove_if_present(path: &Path) -> std::io::Result<()> {
    match fs::remove_file(path) {
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(()),
        result => result,
    }
}

fn replace(from: &Path, to: &Path, guard: &StorageGuard) -> std::io::Result<()> {
    use std::time::{Duration, Instant};
    loop {
        match fs::rename(from, to) {
            Err(e) if cfg!(windows) && matches!(e.raw_os_error(), Some(5 | 32 | 33)) => {
                // 从首次共享冲突起，清单、所有目标和回滚共用同一截止时间。
                let now = Instant::now();
                let until = guard
                    .retry_until
                    .get()
                    .unwrap_or_else(|| now + Duration::from_millis(200));
                if now >= until {
                    return Err(e);
                }
                guard.retry_until.set(Some(until));
                std::thread::sleep((until - now).min(Duration::from_millis(10)));
            }
            result => return result,
        }
    }
}

fn previous(path: &Path) -> std::io::Result<Option<Vec<u8>>> {
    match fs::read(path) {
        Ok(bytes) => Ok(Some(bytes)),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(e) => Err(e),
    }
}

// 回滚目录发布前，原清单和未替换的暂存文件仍能补完提交。
fn publish_rollback(
    guard: &StorageGuard,
    root: &Path,
    old: Vec<(String, Option<Vec<u8>>)>,
) -> Result<(), String> {
    let tmp = root.join(ROLLBACK_TMP);
    fs::create_dir(&tmp).map_err(|e| e.to_string())?;
    let mut files = Vec::new();
    let mut missing = Vec::new();
    for (name, bytes) in old {
        match bytes {
            Some(bytes) => files.push((name, bytes)),
            None => missing.push(StagedFileEntry {
                target: name,
                temp: String::new(),
                sha256: String::new(),
            }),
        }
    }
    let mut manifest = stage_temp_files(guard, &tmp, &files)?;
    manifest.entries.extend(missing);
    write_staged_manifest(guard, &tmp, &manifest)?;
    replace(&tmp, &root.join(ROLLBACK_DIR), guard).map_err(|e| e.to_string())?;
    sync_parent_dir(root);
    Ok(())
}

pub(crate) fn staged_commit(
    guard: &StorageGuard,
    root: &Path,
    files: &[(String, Vec<u8>)],
) -> Result<(), String> {
    commit(guard, root, files, |from, to, _| replace(from, to, guard))
}

#[cfg(test)]
pub(crate) fn staged_commit_with_replacer(
    guard: &StorageGuard,
    root: &Path,
    files: &[(String, Vec<u8>)],
    mut write: impl FnMut(&StorageGuard, &Path, &[u8]) -> std::io::Result<()>,
) -> Result<(), String> {
    commit(guard, root, files, |from, to, bytes| {
        guard.injecting.set(true);
        let result = write(guard, to, bytes);
        guard.injecting.set(false);
        result?;
        fs::remove_file(from)
    })
}

fn commit(
    guard: &StorageGuard,
    root: &Path,
    files: &[(String, Vec<u8>)],
    mut apply: impl FnMut(&Path, &Path, &[u8]) -> std::io::Result<()>,
) -> Result<(), String> {
    if files.is_empty() {
        return Ok(());
    }
    ensure_ready(guard, root)?;
    let mut old = Vec::with_capacity(files.len());
    for (name, _) in files {
        if !is_safe_file_name(name) {
            return Err(format!("非法提交文件名：{name}"));
        }
        let bytes =
            previous(&root.join(name)).map_err(|e| format!("无法读取原文件 {name}：{e}"))?;
        old.push((name.clone(), bytes));
    }
    let manifest = stage_temp_files(guard, root, files)?;
    if let Err(error) = write_staged_manifest(guard, root, &manifest) {
        let _ = cleanup_staged_temps(root, &manifest.entries);
        return Err(error);
    }
    for (i, entry) in manifest.entries.iter().enumerate() {
        let target = root.join(&entry.target);
        if let Err(error) = apply(&root.join(&entry.temp), &target, &files[i].1) {
            let name = &entry.target;
            // 原子改名失败不会改动目标；测试也覆盖写入半截后才报错的替换器。
            let unchanged = previous(&target).is_ok_and(|value| value == old[i].1);
            old.truncate(i + usize::from(!unchanged));
            if let Err(reason) = publish_rollback(guard, root, old) {
                return Err(format!("写入 {name} 失败，无法暂存回滚资料（{reason}）。已保留提交记录，稍后会自动完成：{error}"));
            }
            if let Err(reason) = recover_staged_commit(guard, root) {
                return Err(format!(
                    "回滚未完成（快照保留在 {}）：{reason}；原错误：{error}",
                    root.join(ROLLBACK_DIR).display()
                ));
            }
            return Err(format!("写入 {name} 失败并已回滚：{error}"));
        }
    }
    if let Err(error) = fs::remove_file(root.join(STAGED_MANIFEST_FILE)) {
        log_failure!("[storage] 文件已提交，无法清理提交清单：{error}");
    }
    sync_parent_dir(root);
    Ok(())
}

pub(crate) fn recover_staged_commit(
    guard: &StorageGuard,
    root: &Path,
) -> Result<RecoveryOutcome, String> {
    let rollback = root.join(ROLLBACK_DIR);
    let pending = rollback
        .try_exists()
        .map_err(|e| format!("无法检查回滚资料：{e}"))?;
    if pending
        && !fs::symlink_metadata(&rollback)
            .map_err(|e| format!("无法检查回滚目录：{e}"))?
            .file_type()
            .is_dir()
    {
        return quarantine(root);
    }
    let source = if pending { rollback.as_path() } else { root };
    let manifest_path = source.join(STAGED_MANIFEST_FILE);
    let tmp = root.join(ROLLBACK_TMP);
    if tmp.is_dir() {
        if let Err(e) = cleanup_rollback(&tmp) {
            log_failure!("[storage] 无法清理未生效的回滚材料：{e}");
        }
    }
    let raw = match previous(&manifest_path).map_err(|e| format!("无法读取恢复清单：{e}"))?
    {
        Some(bytes) => bytes,
        None if pending => return quarantine(root),
        None => {
            cleanup_orphan_stage_files(root);
            return Ok(RecoveryOutcome::NoManifest);
        }
    };
    let Ok(manifest) = serde_json::from_slice::<StagedManifest>(&raw) else {
        return quarantine(root);
    };
    if manifest.version != STAGED_MANIFEST_VERSION {
        return quarantine(root);
    }
    let mut ready = Vec::new();
    let mut targets = std::collections::HashSet::new();
    for entry in &manifest.entries {
        if !is_safe_file_name(&entry.target)
            || entry.target.starts_with('.')
            || !targets.insert(&entry.target)
        {
            return quarantine(root);
        }
        if pending && entry.temp.is_empty() && entry.sha256.is_empty() {
            ready.push(entry);
            continue;
        }
        if !is_safe_file_name(&entry.temp)
            || !(entry
                .temp
                .starts_with(&format!("{}.stage-tmp-", entry.target))
                || entry.temp == format!(".stage-{}", entry.target))
        {
            return quarantine(root);
        }
        let temp = source.join(&entry.temp);
        let read = |path: &Path| {
            previous(path).map_err(|e| format!("无法读取恢复文件 {}：{e}", entry.target))
        };
        if let Some(bytes) = read(&temp)? {
            if sha256_hex(&bytes) != entry.sha256 {
                return quarantine(root);
            }
            ready.push(entry);
        } else if !read(&root.join(&entry.target))?
            .is_some_and(|bytes| sha256_hex(&bytes) == entry.sha256)
        {
            return quarantine(root);
        }
    }
    if pending {
        remove_if_present(&root.join(STAGED_MANIFEST_FILE))
            .map_err(|e| format!("无法停用提交清单：{e}"))?;
        cleanup_orphan_stage_files(root);
    }
    for entry in &ready {
        let target = root.join(&entry.target);
        let temp = source.join(&entry.temp);
        #[cfg(test)]
        notify_read(&temp);
        let result = if entry.temp.is_empty() {
            remove_if_present(&target)
        } else {
            replace(&temp, &target, guard)
        };
        result.map_err(|e| {
            format!(
                "{}: 无法恢复文件，请检查占用和权限后重试。{e}",
                entry.target
            )
        })?;
    }
    if pending {
        replace(&rollback, &tmp, guard).map_err(|e| format!("无法结束回滚：{e}"))?;
        if let Err(e) = cleanup_rollback(&tmp) {
            log_failure!("[storage] 已回滚，无法清理快照：{e}");
        }
    } else {
        fs::remove_file(&manifest_path).map_err(|e| format!("无法删除已完成提交的清单：{e}"))?;
        cleanup_orphan_stage_files(root);
    }
    sync_parent_dir(root);
    Ok(if ready.is_empty() {
        RecoveryOutcome::AlreadyCompleted
    } else {
        RecoveryOutcome::CompletedRemaining
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::tests::without_rust_comments;
    use std::collections::BTreeSet;
    use std::path::{Path, PathBuf};

    fn rust_sources(root: &Path) -> Vec<PathBuf> {
        let mut files = Vec::new();
        for entry in fs::read_dir(root).unwrap() {
            let path = entry.unwrap().path();
            if path.is_dir() {
                files.extend(rust_sources(&path));
            } else if path.extension().is_some_and(|ext| ext == "rs") {
                files.push(path);
            }
        }
        files
    }

    #[cfg(windows)]
    #[test]
    fn recovery_retry_preserves_later_write() {
        use std::os::windows::fs::OpenOptionsExt;
        let root = std::env::temp_dir().join(uuid::Uuid::new_v4().to_string());
        let guard = lock_storage().unwrap();
        let files = [
            (
                "favorites.json".into(),
                br#"{"version":1,"items":[]}"#.to_vec(),
            ),
            (
                "playlists.json".into(),
                br#"{"version":1,"playlists":[]}"#.to_vec(),
            ),
        ];
        let manifest = stage_temp_files(&guard, &root, &files).unwrap();
        write_staged_manifest(&guard, &root, &manifest).unwrap();
        let first = root.join("favorites.json");
        fs::write(&first, &files[0].1).unwrap();
        fs::write(root.join("playlists.json"), &files[1].1).unwrap();
        let held = fs::OpenOptions::new()
            .read(true)
            .share_mode(1)
            .open(first)
            .unwrap();
        assert!(recover_staged_commit(&guard, &root).is_err());
        assert!(write_bytes_atomic(&guard, &root.join("other.json"), b"new").is_err());
        assert!(!root.join("other.json").exists());
        drop(held);
        drop(guard);
        set_test_root(root.clone());
        let saved = crate::library::playlists::create_playlist("new".into());
        recover_staged_commit(&lock_storage().unwrap(), &root).unwrap();
        let preserved = crate::library::list_playlists()
            .unwrap()
            .iter()
            .any(|p| p.name == "new");
        fs::remove_dir_all(root).unwrap();
        saved.unwrap();
        assert!(preserved);
    }

    #[test]
    fn crash_before_import_rollback_recovers_one_generation() {
        let root = std::env::temp_dir().join(uuid::Uuid::new_v4().to_string());
        fs::create_dir(&root).unwrap();
        let guard = lock_storage().unwrap();
        let old = br#"{"version":1,"items":[]}"#;
        let files = [
            ("search-history.json".into(), br#"{"version":1,"items":[{"keyword":"test","searchedAt":"1700000000000","count":1}]}"#.to_vec()),
            ("favorites.json".into(), br#"{"version":1,"items":[{"bvid":"BV1234567890","title":"test","uploader":"u","thumbnailUrl":"","durationSeconds":1,"addedAt":"1700000000000"}]}"#.to_vec()),
        ];
        for (name, _) in &files {
            fs::write(root.join(name), old).unwrap();
        }
        let result = staged_commit_with_replacer(&guard, &root, &files, |guard, path, bytes| {
            if path.ends_with("favorites.json") {
                return Err(std::io::Error::other("disk full"));
            }
            write_bytes_atomic(guard, path, bytes)
        });
        assert!(result.is_err());
        // 失败后重启不能重放这批提交。
        recover_staged_commit(&guard, &root).unwrap();
        let values = files.map(|(name, _)| fs::read(root.join(name)).unwrap() == old);
        fs::remove_dir_all(root).unwrap();
        assert_eq!(values[0], values[1]);
        assert_eq!(values, [true, true]);
    }

    #[test]
    fn interrupted_rollback_restores_existing_and_removes_created_files() {
        let root = std::env::temp_dir().join(uuid::Uuid::new_v4().to_string());
        let guard = lock_storage().unwrap();
        let files = ["a.json", "b.json", "c.json"].map(|name| (name.to_owned(), b"new".to_vec()));
        let forward = stage_temp_files(&guard, &root, &files).unwrap();
        write_staged_manifest(&guard, &root, &forward).unwrap();
        for e in forward.entries {
            fs::rename(root.join(e.temp), root.join(e.target)).unwrap();
        }
        publish_rollback(
            &guard,
            &root,
            vec![
                ("a.json".into(), Some(b"old".to_vec())),
                ("b.json".into(), Some(b"old".to_vec())),
                ("c.json".into(), None),
            ],
        )
        .unwrap();
        let dir = root.join(ROLLBACK_DIR);
        let manifest: StagedManifest =
            serde_json::from_slice(&fs::read(dir.join(STAGED_MANIFEST_FILE)).unwrap()).unwrap();
        // 已完成一次还原，再被杀。
        fs::remove_file(root.join(STAGED_MANIFEST_FILE)).unwrap();
        fs::rename(dir.join(&manifest.entries[0].temp), root.join("a.json")).unwrap();
        write_bytes_atomic(&guard, &root.join("later.json"), b"later").unwrap();
        for name in ["a.json", "b.json"] {
            assert_eq!(fs::read(root.join(name)).unwrap(), b"old");
        }
        assert!(!root.join("c.json").exists());
        assert!(!dir.exists());
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn cannot_publish_rollback_keeps_forward_commit_recoverable() {
        let root = std::env::temp_dir().join(uuid::Uuid::new_v4().to_string());
        let guard = lock_storage().unwrap();
        let files = ["a.json", "b.json"].map(|name| (name.to_owned(), b"new".to_vec()));
        let err = commit(&guard, &root, &files, |from, to, _| {
            if to.ends_with("b.json") {
                fs::write(root.join(ROLLBACK_TMP), b"blocked")?;
                return Err(std::io::Error::other("disk full"));
            }
            fs::rename(from, to)
        })
        .unwrap_err();
        assert!(err.contains("稍后会自动完成"));
        fs::remove_file(root.join(ROLLBACK_TMP)).unwrap();
        recover_staged_commit(&guard, &root).unwrap();
        for (name, data) in files {
            assert_eq!(fs::read(root.join(name)).unwrap(), data);
        }
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn damaged_manifest_is_isolated_once_and_next_write_succeeds() {
        let root = std::env::temp_dir().join(uuid::Uuid::new_v4().to_string());
        let guard = lock_storage().unwrap();
        stage_temp_files(&guard, &root, &[("a.json".into(), b"new".to_vec())]).unwrap();
        fs::write(root.join(STAGED_MANIFEST_FILE), b"{").unwrap();
        let target = root.join("a.json");
        fs::write(&target, b"old").unwrap();
        assert!(write_json_atomic(&guard, &target, &1)
            .unwrap_err()
            .contains("已隔离"));
        assert_eq!(fs::read(&target).unwrap(), b"old");
        write_json_atomic(&guard, &target, &2).unwrap();
        recover_staged_commit(&guard, &root).unwrap();
        assert_eq!(
            fs::read_dir(&root)
                .unwrap()
                .filter(|e| e
                    .as_ref()
                    .unwrap()
                    .file_name()
                    .to_string_lossy()
                    .ends_with(".backup"))
                .count(),
            2
        );
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn storage_io_is_guarded_or_has_an_explicit_exception() {
        // Ratchet, not AST analysis. Test-only fixture I/O is excluded; every
        // production exception is pinned to one file and function, without globs.
        let exceptions = [
            ("audio_cache.rs", "finish_download_at"), // Audio cache has its own index lock.
            ("audio_cache.rs", "delete_items_at"),    // Audio-cache eviction.
            ("audio_cache.rs", "remove_part_file"),   // Audio-cache partial download cleanup.
            ("audio_cache.rs", "cache_track_audio"),  // Network download into cache/audio.
            ("audio_cache.rs", "clear_cache_at"),     // Clearing cache/audio.
            ("lyrics.rs", "clear_lyrics_cache"),      // lyrics/<id>.json subdirectory.
            ("loudness.rs", "local_audio_source"),    // Reading an audio-cache file for analysis.
            ("proxy.rs", "proxy_local_audio"), // Playback core: serving a local audio-cache file.
            ("proxy.rs", "open_detached_local_stream"), // Playback core: retaining a handle for active private cache playback.
            ("diagnostics.rs", "append_at"),            // logs/ subdirectory with its own lock.
            ("diagnostics.rs", "report_at"), // Reading logs/ for a user-requested export.
            ("diagnostics.rs", "export_diagnostics"), // User-selected text output.
            ("commands/updates/android.rs", "fetch"), // 私有更新缓存内创建临时包并改名。
            ("commands/updates/android.rs", "publish"), // 仅验包成功后移入可分享目录。
            ("commands/updates/android.rs", "discard"), // 删除过期或未完成的安装包。
            ("commands/updates/macos.rs", "verify"), // Check the staged app's Mach-O architecture.
            ("mobile.rs", "drop"),           // One private Android document temporary file.
            ("http.rs", "read_roots"),       // Android system CA certificates, read-only.
            ("playback_android.rs", "debug_port"), // 调试包只读回环测试端口。
            ("account/mod.rs", "debug_base"), // 同上，登录用。
            ("search.rs", "read_netscape_cookies"), // External cookie file, not stored application data.
            ("library/backup.rs", "export_to_path"), // User-selected ZIP output, outside snapshot lock.
            ("library/backup.rs", "import_data_blocking"), // User-selected ZIP input, decompressed outside lock.
        ];
        let allowed: BTreeSet<_> = exceptions.into_iter().collect();
        let mut seen = BTreeSet::new();
        let root = Path::new(env!("CARGO_MANIFEST_DIR")).join("src");
        for path in rust_sources(&root) {
            let relative = path
                .strip_prefix(&root)
                .unwrap()
                .to_string_lossy()
                .replace('\\', "/");
            if relative == "storage.rs" {
                continue;
            }
            let source = without_rust_comments(&fs::read_to_string(&path).unwrap());
            // Existing source files put fixture helpers/tests in a trailing cfg(test) section.
            let test_module = source
                .match_indices("#[cfg(test)]")
                .find_map(|(offset, _)| {
                    let declaration = source[offset + "#[cfg(test)]".len()..].trim_start();
                    (declaration.starts_with("mod ")
                        || declaration.starts_with("pub(crate) mod ")
                        || declaration.starts_with("pub(super) mod "))
                    .then_some(offset)
                })
                .unwrap_or(source.len());
            let production = &source[..test_module];
            let compact: String = production.chars().filter(|c| !c.is_whitespace()).collect();
            let offsets: Vec<_> = production
                .char_indices()
                .filter_map(|(offset, c)| (!c.is_whitespace()).then_some(offset))
                .collect();
            let patterns = [
                "fs::write(",
                "fs::read(",
                "fs::read_to_string(",
                "fs::rename(",
                "fs::remove_file(",
                "fs::copy(",
                "File::create(",
                "File::open(",
                "OpenOptions",
            ];
            for pattern in patterns {
                for (offset, _) in compact.match_indices(pattern) {
                    // ASCII patterns have ASCII byte offsets; translate through the compact
                    // byte prefix rather than assuming all source characters are ASCII.
                    let char_offset = compact[..offset].chars().count();
                    let prefix = &production[..offsets[char_offset]];
                    let function = prefix
                        .lines()
                        .rev()
                        .find_map(|line| {
                            let line = line.trim_start();
                            let (head, tail) = line.split_once("fn ")?;
                            if !matches!(
                                head.trim(),
                                "" | "pub"
                                    | "pub(crate)"
                                    | "pub(super)"
                                    | "async"
                                    | "pub async"
                                    | "pub(crate) async"
                                    | "pub(super) async"
                            ) {
                                return None;
                            }
                            Some(
                                tail.chars()
                                    .take_while(|c| c.is_ascii_alphanumeric() || *c == '_')
                                    .collect::<String>(),
                            )
                        })
                        .unwrap_or_default();
                    assert!(
                        allowed.contains(&(relative.as_str(), function.as_str())),
                        "{relative}:{function} performs direct storage I/O"
                    );
                    seen.insert((relative.clone(), function));
                }
            }
        }
        let expected: BTreeSet<_> = allowed
            .into_iter()
            .map(|(file, function)| (file.to_owned(), function.to_owned()))
            .collect();
        assert_eq!(seen, expected, "review obsolete storage exceptions");
    }

    #[test]
    fn unlocked_json_entry_points_are_audio_cache_only() {
        let root = Path::new(env!("CARGO_MANIFEST_DIR")).join("src");
        for path in rust_sources(&root) {
            let relative = path.strip_prefix(&root).unwrap();
            if relative == Path::new("storage.rs") || relative == Path::new("audio_cache.rs") {
                continue;
            }
            let source = without_rust_comments(&fs::read_to_string(&path).unwrap());
            for name in [
                "read_json_or_default_without_storage_lock",
                "write_json_atomic_without_storage_lock",
            ] {
                assert!(
                    !source.contains(name),
                    "{} uses cache-only {name}",
                    relative.display()
                );
            }
        }
    }

    #[test]
    fn storage_reentry_returns_an_error_without_blocking() {
        let first = lock_storage().unwrap();
        assert!(lock_storage().is_err());
        drop(first);
        assert!(lock_storage().is_ok());
    }

    #[derive(Default, Deserialize, Serialize, PartialEq, Debug)]
    struct Fixture {
        version: u32,
        value: u32,
    }
    impl Versioned for Fixture {
        fn version(&self) -> u32 {
            self.version
        }
    }

    #[test]
    fn poisoned_storage_lock_recovers_and_can_read_and_write() {
        let failed = std::thread::spawn(|| {
            let _guard = lock_storage().unwrap();
            panic!("injected storage panic");
        });
        assert!(failed.join().is_err());
        let guard = lock_storage().unwrap();
        let path = std::env::temp_dir().join(format!("bili-storage-{}.json", uuid::Uuid::new_v4()));
        let value = Fixture {
            version: 1,
            value: 42,
        };
        write_json_atomic(&guard, &path, &value).unwrap();
        assert_eq!(
            read_json_or_default::<Fixture>(&guard, &path).unwrap(),
            value
        );
        remove_file(&guard, path).unwrap();
    }

    #[test]
    fn atomic_replace_never_exposes_a_missing_target() {
        use std::sync::atomic::{AtomicBool, Ordering};
        let root = std::env::temp_dir().join(format!("bili-atomic-{}", uuid::Uuid::new_v4()));
        fs::create_dir_all(&root).unwrap();
        let path = root.join("a.json");
        let guard = lock_storage().unwrap();
        write_bytes_atomic(&guard, &path, b"0").unwrap();
        let (done, missing) = (AtomicBool::new(false), AtomicBool::new(false));
        std::thread::scope(|scope| {
            scope.spawn(|| {
                while !done.load(Ordering::Relaxed) {
                    if !path.exists() {
                        missing.store(true, Ordering::Relaxed);
                    }
                }
            });
            let result = (0..500).try_for_each(|index: u32| {
                write_bytes_atomic(&guard, &path, index.to_string().as_bytes())
            });
            done.store(true, Ordering::Relaxed);
            result.unwrap();
        });
        assert!(!missing.load(Ordering::Relaxed));
        assert_eq!(fs::read(&path).unwrap(), b"499");
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn failed_json_write_keeps_target_and_leaves_no_temp() {
        let root = std::env::temp_dir().join(format!("bili-atomic-{}", uuid::Uuid::new_v4()));
        let target = root.join("a.json");
        fs::create_dir_all(&target).unwrap(); // A directory can never be replaced by a file.
        let guard = lock_storage().unwrap();
        assert!(write_json_atomic(&guard, &target, &Fixture::default()).is_err());
        assert!(target.is_dir());
        assert_eq!(fs::read_dir(&root).unwrap().count(), 1);
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn only_a_missing_file_reads_as_default() {
        let guard = lock_storage().unwrap();
        let missing = std::env::temp_dir().join(format!("{}.json", uuid::Uuid::new_v4()));
        assert_eq!(
            read_json_or_default::<Fixture>(&guard, &missing).unwrap(),
            Fixture::default()
        );
        // `exists()` also answers false when the file cannot be inspected at all.
        let unreadable = Path::new("invalid\0.json");
        assert!(!unreadable.exists());
        assert!(read_json_or_default::<Fixture>(&guard, unreadable).is_err());
    }

    #[test]
    fn sha256_matches_standard_vectors() {
        assert_eq!(
            sha256_hex(b""),
            "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855"
        );
        assert_eq!(
            sha256_hex(b"abc"),
            "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"
        );
    }

    #[test]
    fn staged_commit_writes_all_files_and_cleans_manifest_and_temps() {
        let root = std::env::temp_dir().join(format!("bili-stage-ok-{}", uuid::Uuid::new_v4()));
        fs::create_dir_all(&root).unwrap();
        let guard = lock_storage().unwrap();
        let files = vec![
            ("a.json".to_owned(), b"{\"a\":1}".to_vec()),
            ("b.json".to_owned(), b"{\"b\":2}".to_vec()),
        ];
        staged_commit(&guard, &root, &files).unwrap();
        assert_eq!(fs::read(root.join("a.json")).unwrap(), b"{\"a\":1}");
        assert_eq!(fs::read(root.join("b.json")).unwrap(), b"{\"b\":2}");
        assert!(!root.join(STAGED_MANIFEST_FILE).exists());
        assert_eq!(fs::read_dir(&root).unwrap().count(), 2);
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn failed_staged_commit_is_not_replayed_over_later_writes() {
        let root = std::env::temp_dir().join(format!("bili-stage-fail-{}", uuid::Uuid::new_v4()));
        fs::create_dir_all(root.join("a.json")).unwrap();
        fs::write(root.join("b.json"), b"old").unwrap();
        let guard = lock_storage().unwrap();
        let files = [
            ("a.json".to_owned(), b"stale".to_vec()),
            ("b.json".to_owned(), b"stale".to_vec()),
        ];
        assert!(staged_commit(&guard, &root, &files).is_err());
        fs::remove_dir(root.join("a.json")).unwrap();
        write_bytes_atomic(&guard, &root.join("b.json"), b"newer").unwrap();
        let outcome = recover_staged_commit(&guard, &root).unwrap();
        assert_eq!(fs::read(root.join("b.json")).unwrap(), b"newer");
        assert_eq!(outcome, RecoveryOutcome::NoManifest);
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn recover_staged_commit_handles_all_crash_points_without_mixed_state() {
        let guard = lock_storage().unwrap();
        let files = vec![
            ("a.json".to_owned(), b"{\"a\":\"new\"}".to_vec()),
            ("b.json".to_owned(), b"{\"b\":\"new\"}".to_vec()),
            ("c.json".to_owned(), b"{\"c\":\"new\"}".to_vec()),
        ];
        let old_content = [
            ("a.json", b"{\"a\":\"old\"}" as &[u8]),
            ("b.json", b"{\"b\":\"old\"}"),
            ("c.json", b"{\"c\":\"old\"}"),
        ];

        // 崩溃点 1：写完临时文件后、未写清单前崩溃 -> 保持全旧并清理临时文件。
        let root1 = std::env::temp_dir().join(format!("bili-crash1-{}", uuid::Uuid::new_v4()));
        fs::create_dir_all(&root1).unwrap();
        for (name, old) in old_content {
            fs::write(root1.join(name), old).unwrap();
        }
        let _manifest1 = stage_temp_files(&guard, &root1, &files).unwrap();
        assert_eq!(
            recover_staged_commit(&guard, &root1).unwrap(),
            RecoveryOutcome::NoManifest
        );
        for (name, old) in old_content {
            assert_eq!(fs::read(root1.join(name)).unwrap(), old);
        }
        assert_eq!(fs::read_dir(&root1).unwrap().count(), 3);
        fs::remove_dir_all(root1).unwrap();

        // 崩溃点 2：写完清单后、未开始替换前崩溃 -> 恢复为全新并删除清单。
        let root2 = std::env::temp_dir().join(format!("bili-crash2-{}", uuid::Uuid::new_v4()));
        fs::create_dir_all(&root2).unwrap();
        for (name, old) in old_content {
            fs::write(root2.join(name), old).unwrap();
        }
        let manifest2 = stage_temp_files(&guard, &root2, &files).unwrap();
        write_staged_manifest(&guard, &root2, &manifest2).unwrap();
        assert_eq!(
            recover_staged_commit(&guard, &root2).unwrap(),
            RecoveryOutcome::CompletedRemaining
        );
        for (name, new_bytes) in &files {
            assert_eq!(fs::read(root2.join(name)).unwrap(), *new_bytes);
        }
        assert!(!root2.join(STAGED_MANIFEST_FILE).exists());
        assert_eq!(fs::read_dir(&root2).unwrap().count(), 3);
        fs::remove_dir_all(root2).unwrap();

        // 崩溃点 3：替换到一半崩溃（仅替换第 1 个文件）-> 恢复前为混合态，恢复后全为新。
        let root3 = std::env::temp_dir().join(format!("bili-crash3-{}", uuid::Uuid::new_v4()));
        fs::create_dir_all(&root3).unwrap();
        for (name, old) in old_content {
            fs::write(root3.join(name), old).unwrap();
        }
        let manifest3 = stage_temp_files(&guard, &root3, &files).unwrap();
        write_staged_manifest(&guard, &root3, &manifest3).unwrap();
        fs::rename(
            root3.join(&manifest3.entries[0].temp),
            root3.join(&manifest3.entries[0].target),
        )
        .unwrap();
        assert_eq!(fs::read(root3.join("a.json")).unwrap(), files[0].1);
        assert_eq!(fs::read(root3.join("b.json")).unwrap(), old_content[1].1);
        assert_eq!(
            recover_staged_commit(&guard, &root3).unwrap(),
            RecoveryOutcome::CompletedRemaining
        );
        for (name, new_bytes) in &files {
            assert_eq!(fs::read(root3.join(name)).unwrap(), *new_bytes);
        }
        assert!(!root3.join(STAGED_MANIFEST_FILE).exists());
        assert_eq!(fs::read_dir(&root3).unwrap().count(), 3);
        fs::remove_dir_all(root3).unwrap();

        // 崩溃点 4：全部替换完成但删除清单前崩溃 -> 直接删除清单且保持全新。
        let root4 = std::env::temp_dir().join(format!("bili-crash4-{}", uuid::Uuid::new_v4()));
        fs::create_dir_all(&root4).unwrap();
        let manifest4 = stage_temp_files(&guard, &root4, &files).unwrap();
        write_staged_manifest(&guard, &root4, &manifest4).unwrap();
        for entry in &manifest4.entries {
            fs::rename(root4.join(&entry.temp), root4.join(&entry.target)).unwrap();
        }
        assert_eq!(
            recover_staged_commit(&guard, &root4).unwrap(),
            RecoveryOutcome::AlreadyCompleted
        );
        for (name, new_bytes) in &files {
            assert_eq!(fs::read(root4.join(name)).unwrap(), *new_bytes);
        }
        assert!(!root4.join(STAGED_MANIFEST_FILE).exists());
        fs::remove_dir_all(root4).unwrap();
    }

    #[test]
    fn recover_staged_commit_rejects_corrupt_temp_without_overwriting_target() {
        let root = std::env::temp_dir().join(format!("bili-corrupt-{}", uuid::Uuid::new_v4()));
        fs::create_dir_all(&root).unwrap();
        let guard = lock_storage().unwrap();
        fs::write(root.join("a.json"), b"{\"a\":\"keep\"}").unwrap();
        let manifest = stage_temp_files(
            &guard,
            &root,
            &[("a.json".to_owned(), b"{\"a\":\"new\"}".to_vec())],
        )
        .unwrap();
        write_staged_manifest(&guard, &root, &manifest).unwrap();
        fs::write(root.join(&manifest.entries[0].temp), b"tampered").unwrap();
        assert!(recover_staged_commit(&guard, &root).is_err());
        assert_eq!(fs::read(root.join("a.json")).unwrap(), b"{\"a\":\"keep\"}");
        fs::remove_dir_all(root).unwrap();
    }
}
