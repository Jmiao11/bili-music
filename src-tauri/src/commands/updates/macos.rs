use std::fs;
use std::io;
use std::path::{Path, PathBuf};
#[cfg(target_os = "macos")]
use std::{
    ffi::CString,
    io::Write,
    os::unix::ffi::OsStrExt,
    process::{Command, Stdio},
};

#[cfg(target_os = "macos")]
const MOVE: &str = "请先将 Bili Music 移到「应用程序」文件夹，再打开它更新。";
const MANAGEMENT: &str = "系统阻止了更新。请到「系统设置 → 隐私与安全性 → App 管理」允许 Bili Music 更新应用，然后重试。";
#[cfg(target_os = "macos")]
const INVALID: &str = "更新包内容校验失败，请重新下载或打开下载页。";

fn location_allowed(app: &Path, home: &Path) -> bool {
    !app.starts_with("/Volumes")
        && !app.iter().any(|part| part == "AppTranslocation")
        && app.extension().is_some_and(|ext| ext == "app")
        && (app.starts_with("/Applications") || app.starts_with(home.join("Applications")))
}

fn failure(error: io::Error) -> &'static str {
    if error.raw_os_error() == Some(1) {
        MANAGEMENT
    } else if error.kind() == io::ErrorKind::PermissionDenied {
        "没有写入权限，请移到个人「应用程序」文件夹后重新打开。"
    } else {
        "无法替换应用，请检查磁盘空间和权限后重试。"
    }
}

#[cfg(target_os = "macos")]
pub(super) fn location() -> Result<PathBuf, &'static str> {
    let exe = std::env::current_exe()
        .map_err(failure)?
        .canonicalize()
        .map_err(failure)?;
    let app = exe.ancestors().nth(3).ok_or(MOVE)?;
    if !location_allowed(app, &std::env::home_dir().ok_or(MOVE)?) {
        return Err(MOVE);
    }
    let parent = CString::new(app.parent().unwrap().as_os_str().as_bytes()).unwrap();
    unsafe extern "C" {
        fn access(path: *const std::ffi::c_char, mode: i32) -> i32;
    }
    // W_OK | X_OK：替换目录项需要父目录可写、可搜索。
    if unsafe { access(parent.as_ptr(), 3) } != 0 {
        return Err(failure(io::Error::last_os_error()));
    }
    Ok(app.to_owned())
}

fn validate_tree(root: &Path, dir: &Path) -> io::Result<()> {
    for entry in fs::read_dir(dir)? {
        let path = entry?.path();
        let meta = fs::symlink_metadata(&path)?;
        if meta.is_symlink() {
            if fs::read_link(&path)?.is_absolute() || !path.canonicalize()?.starts_with(root) {
                return Err(io::ErrorKind::InvalidData.into());
            }
        } else if meta.is_dir() {
            validate_tree(root, &path)?;
        } else {
            #[cfg(unix)]
            if std::os::unix::fs::MetadataExt::nlink(&meta) != 1 {
                return Err(io::ErrorKind::InvalidData.into());
            }
            if !meta.is_file() {
                return Err(io::ErrorKind::InvalidData.into());
            }
        }
    }
    Ok(())
}

fn extracted_app(dir: &Path) -> io::Result<PathBuf> {
    let mut entries = fs::read_dir(dir)?;
    let app = entries.next().ok_or(io::ErrorKind::InvalidData)??.path();
    if entries.next().is_some()
        || app.extension().is_none_or(|ext| ext != "app")
        || !fs::symlink_metadata(&app)?.is_dir()
    {
        return Err(io::ErrorKind::InvalidData.into());
    }
    let app = app.canonicalize()?;
    validate_tree(&app, &app)?;
    Ok(app)
}

fn replace(
    current: &Path,
    new: &Path,
    swap: impl FnOnce(&Path, &Path) -> io::Result<()>,
) -> Result<(), &'static str> {
    swap(current, new).map_err(|error| {
        // Darwin 的 ENOTSUP 与 EOPNOTSUPP 可对应不同的错误码。
        if matches!(
            error.kind(),
            io::ErrorKind::Unsupported | io::ErrorKind::InvalidInput
        ) || matches!(error.raw_os_error(), Some(45 | 102))
        {
            "此位置不支持原子交换，请打开下载页手动安装。"
        } else {
            failure(error)
        }
    })
}

#[cfg(target_os = "macos")]
fn swap(current: &Path, new: &Path) -> io::Result<()> {
    unsafe extern "C" {
        fn renamex_np(
            from: *const std::ffi::c_char,
            to: *const std::ffi::c_char,
            flags: u32,
        ) -> i32;
    }
    const RENAME_SWAP: u32 = 2;
    let from = CString::new(current.as_os_str().as_bytes())?;
    let to = CString::new(new.as_os_str().as_bytes())?;
    if unsafe { renamex_np(from.as_ptr(), to.as_ptr(), RENAME_SWAP) } == 0 {
        Ok(())
    } else {
        Err(io::Error::last_os_error())
    }
}

#[cfg(target_os = "macos")]
struct Staging(PathBuf);

#[cfg(target_os = "macos")]
impl Drop for Staging {
    fn drop(&mut self) {
        if let Err(error) = fs::remove_dir_all(&self.0) {
            log_failure!("[updates] 清理更新临时目录失败：{error}");
        }
    }
}

#[cfg(target_os = "macos")]
pub(super) struct Prepared {
    _dir: Staging,
    current: PathBuf,
    new: PathBuf,
}

#[cfg(target_os = "macos")]
impl Prepared {
    pub(super) fn install(self) -> Result<(), &'static str> {
        // 先确保可以启动助手，再替换。等旧进程释放资料锁后才打开指定路径。
        let mut helper = Command::new("/bin/sh")
            .args([
                "-c",
                r#"while kill -0 "$1" 2>/dev/null; do /bin/sleep 1; done; exec /usr/bin/open "$2""#,
                "reopen",
            ])
            .arg(std::process::id().to_string())
            .arg(&self.current)
            .stdin(Stdio::null())
            .spawn()
            .map_err(failure)?;
        if let Err(error) = replace(&self.current, &self.new, swap) {
            if let Err(e) = helper.kill().and_then(|_| helper.wait()) {
                log_failure!("[updates] 停止重启助手失败：{e}");
            }
            return Err(error);
        }
        Ok(())
    }
}

const ARM64: u32 = 0x0100_000c;
const X86_64: u32 = 0x0100_0007;

fn supports_arch(bytes: &[u8], cpu: u32) -> bool {
    // 两种目标都是小端 mach_header_64，文件类型须为 MH_EXECUTE。
    let executable = |slice: &[u8]| {
        slice.len() >= 32
            && slice[..4] == 0xfeedfacfu32.to_le_bytes()
            && slice[4..8] == cpu.to_le_bytes()
            && slice[12..16] == 2u32.to_le_bytes()
    };
    if bytes.len() < 8 {
        return false;
    }
    // fat 表用大端序，不能只信表中声明的架构，还要检查对应切片。
    let stride = match u32::from_be_bytes(bytes[..4].try_into().unwrap()) {
        0xcafebabe => 20,
        0xcafebabf => 32,
        _ => return executable(bytes),
    };
    let count = u32::from_be_bytes(bytes[4..8].try_into().unwrap()) as usize;
    if count > (bytes.len() - 8) / stride {
        return false;
    }
    let end = 8 + count * stride;
    bytes[8..end].chunks_exact(stride).any(|entry| {
        if entry[..4] != cpu.to_be_bytes() {
            return false;
        }
        let (offset, size) = if stride == 20 {
            (
                u32::from_be_bytes(entry[8..12].try_into().unwrap()) as u64,
                u32::from_be_bytes(entry[12..16].try_into().unwrap()) as u64,
            )
        } else {
            (
                u64::from_be_bytes(entry[8..16].try_into().unwrap()),
                u64::from_be_bytes(entry[16..24].try_into().unwrap()),
            )
        };
        offset >= end as u64
            && offset.checked_add(size).is_some_and(|limit| {
                limit <= bytes.len() as u64 && executable(&bytes[offset as usize..limit as usize])
            })
    })
}

#[cfg(target_os = "macos")]
fn verify(app: &Path, identifier: &str, version: &str) -> Result<(), &'static str> {
    let info = app.join("Contents/Info.plist");
    let field = |key: &str| {
        let value = Command::new("/usr/bin/plutil")
            .args(["-extract", key, "raw", "-o", "-"])
            .arg(&info)
            .output()
            .map_err(failure)?;
        if !value.status.success() {
            return Err(INVALID);
        }
        let mut text = String::from_utf8(value.stdout).map_err(|_| INVALID)?;
        if text.ends_with('\n') {
            text.pop();
        }
        Ok(text)
    };
    let name = field("CFBundleExecutable")?;
    if field("CFBundleIdentifier")? != identifier
        || field("CFBundleShortVersionString")? != version
        || Path::new(&name).file_name() != Some(std::ffi::OsStr::new(&name))
    {
        return Err(INVALID);
    }
    let cpu = if cfg!(target_arch = "aarch64") {
        ARM64
    } else {
        X86_64
    };
    use std::os::unix::fs::PermissionsExt;
    let executable = app.join("Contents/MacOS").join(name);
    if fs::metadata(&executable)
        .map_err(|_| INVALID)?
        .permissions()
        .mode()
        & 0o111
        == 0
    {
        return Err(INVALID);
    }
    let binary = fs::read(executable).map_err(|_| INVALID)?;
    if !supports_arch(&binary, cpu) {
        return Err(INVALID);
    }
    let status = Command::new("/usr/bin/codesign")
        .args(["--verify", "--deep", "--strict"])
        .arg(app)
        .output()
        .map_err(failure)?
        .status;
    if !status.success() {
        return Err(INVALID);
    }
    Ok(())
}

#[cfg(target_os = "macos")]
fn tar(bytes: &[u8], mode: &str, dir: &Path) -> Result<Vec<u8>, &'static str> {
    let mut tar = Command::new("/usr/bin/tar");
    tar.args([mode, "-"]);
    if mode == "-xzf" {
        tar.arg("-C").arg(dir);
    }
    let mut child = tar
        .env_remove("TAR_OPTIONS")
        .env("COPYFILE_DISABLE", "1")
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .map_err(failure)?;
    let mut input = child.stdin.take().unwrap();
    std::thread::scope(|scope| {
        let writer = scope.spawn(move || input.write_all(bytes));
        let output = child.wait_with_output().map_err(failure)?;
        if !output.status.success() {
            return Err(INVALID);
        }
        writer.join().unwrap().map_err(failure)?;
        Ok(output.stdout)
    })
}

#[cfg(target_os = "macos")]
pub(super) fn prepare(
    bytes: &[u8],
    identifier: &str,
    version: &str,
) -> Result<Prepared, &'static str> {
    let current = location()?;
    prepare_at(current, bytes, identifier, version)
}

#[cfg(target_os = "macos")]
fn prepare_at(
    current: PathBuf,
    bytes: &[u8],
    identifier: &str,
    version: &str,
) -> Result<Prepared, &'static str> {
    use std::os::unix::fs::DirBuilderExt;
    let dir = current.with_file_name(format!(".bili-update-{}", uuid::Uuid::new_v4()));
    fs::DirBuilder::new()
        .mode(0o700)
        .create(&dir)
        .map_err(failure)?;
    let dir = Staging(dir);
    // bsdtar 可能去掉绝对路径的开头，先检查未改写的文件名。
    let names = tar(bytes, "-tzf", &dir.0)?;
    if names
        .split(|&b| b == b'\n')
        .any(|name| name.starts_with(b"/") || name.split(|&b| b == b'/').any(|part| part == b".."))
    {
        return Err(INVALID);
    }
    tar(bytes, "-xzf", &dir.0)?;
    let new = extracted_app(&dir.0).map_err(|_| INVALID)?;
    verify(&new, identifier, version)?;
    Ok(Prepared {
        _dir: dir,
        current,
        new,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp() -> PathBuf {
        let path = std::env::temp_dir().join(&uuid::Uuid::new_v4().simple().to_string()[..16]);
        fs::create_dir(&path).unwrap();
        path
    }

    fn thin(cpu: u32) -> [u8; 32] {
        let mut bytes = [0; 32];
        bytes[..4].copy_from_slice(&0xfeedfacfu32.to_le_bytes());
        bytes[4..8].copy_from_slice(&cpu.to_le_bytes());
        bytes[12..16].copy_from_slice(&2u32.to_le_bytes());
        bytes
    }

    #[test]
    fn executable_must_contain_a_matching_64_bit_slice() {
        for (cpu, other) in [(ARM64, X86_64), (X86_64, ARM64)] {
            let mut bytes = thin(cpu);
            assert!(supports_arch(&bytes, cpu));
            assert!(!supports_arch(&bytes, other));
            assert!(!supports_arch(&bytes[..31], cpu));
            bytes[12] = 6;
            assert!(!supports_arch(&bytes, cpu));
        }
        for (magic, stride) in [(0xcafebabeu32, 20), (0xcafebabf, 32)] {
            let mut fat = vec![0; 128];
            fat[..4].copy_from_slice(&magic.to_be_bytes());
            fat[4..8].copy_from_slice(&2u32.to_be_bytes());
            for (i, cpu) in [X86_64, ARM64].into_iter().enumerate() {
                let offset = fat.len();
                let entry = &mut fat[8 + i * stride..];
                entry[..4].copy_from_slice(&cpu.to_be_bytes());
                if stride == 20 {
                    entry[8..12].copy_from_slice(&(offset as u32).to_be_bytes());
                    entry[12..16].copy_from_slice(&32u32.to_be_bytes());
                } else {
                    entry[8..16].copy_from_slice(&(offset as u64).to_be_bytes());
                    entry[16..24].copy_from_slice(&32u64.to_be_bytes());
                }
                fat.extend(thin(cpu));
            }
            assert!(supports_arch(&fat, X86_64));
            assert!(supports_arch(&fat, ARM64));
            assert!(!supports_arch(&fat[..fat.len() - 1], ARM64));
            fat[160..].copy_from_slice(&thin(X86_64));
            assert!(!supports_arch(&fat, ARM64));
            fat[16..24].fill(0xff);
            assert!(!supports_arch(&fat, X86_64));
            fat[4..8].fill(0xff);
            assert!(!supports_arch(&fat, ARM64));
        }
    }

    #[test]
    fn only_applications_and_user_applications_are_allowed() {
        let home = Path::new("/Users/test");
        for app in [
            "/Applications/Music.app",
            "/Users/test/Applications/Music.app",
        ] {
            assert!(location_allowed(Path::new(app), home));
        }
        for app in [
            "/Volumes/DMG/Music.app",
            "/Users/test/Downloads/Music.app",
            "/Applications/AppTranslocation/id/Music.app",
            "/ApplicationsFake/Music.app",
        ] {
            assert!(!location_allowed(Path::new(app), home));
        }
    }

    #[test]
    fn exactly_one_real_app_directory() {
        let root = temp();
        assert!(extracted_app(&root).is_err());
        fs::write(root.join("file.app"), "bad").unwrap();
        assert!(extracted_app(&root).is_err());
        fs::remove_file(root.join("file.app")).unwrap();
        fs::create_dir(root.join("Music.app")).unwrap();
        assert!(extracted_app(&root).is_ok());
        fs::create_dir(root.join("Other.app")).unwrap();
        assert!(extracted_app(&root).is_err());
        fs::remove_dir_all(root).unwrap();
    }

    #[cfg(unix)]
    #[test]
    fn rejects_escape_absolute_broken_and_hard_links_and_special_files() {
        use std::os::unix::fs::symlink;
        let root = temp();
        let app = root.join("Music.app");
        fs::create_dir(&app).unwrap();
        let file = app.join("file");
        fs::write(&file, "ok").unwrap();
        let link = app.join("link");
        for path in [Path::new(".."), &file, Path::new("missing")] {
            symlink(path, &link).unwrap();
            assert!(extracted_app(&root).is_err());
            fs::remove_file(&link).unwrap();
        }
        fs::hard_link(&file, &link).unwrap();
        assert!(extracted_app(&root).is_err());
        fs::remove_file(&link).unwrap();
        symlink("file", &link).unwrap();
        assert!(extracted_app(&root).is_ok());
        let _socket = std::os::unix::net::UnixDatagram::bind(app.join("socket")).unwrap();
        assert!(extracted_app(&root).is_err());
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn unsupported_swap_and_permission_denial_leave_original_in_place() {
        let root = temp();
        let current = root.join("Music.app");
        let new = root.join("New.app");
        fs::create_dir(&current).unwrap();
        fs::write(current.join("data"), "old").unwrap();
        let unsupported = |_: &Path, _: &Path| Err(io::ErrorKind::Unsupported.into());
        assert!(replace(&current, &new, unsupported).is_err());
        assert_eq!(fs::read(current.join("data")).unwrap(), b"old");
        fs::create_dir(&new).unwrap();
        fs::write(new.join("data"), "new").unwrap();
        assert_eq!(
            replace(&current, &new, |_, _| Err(io::Error::from_raw_os_error(1))),
            Err(MANAGEMENT)
        );
        assert_eq!(fs::read(current.join("data")).unwrap(), b"old");
        assert!(replace(&current, &new, unsupported)
            .unwrap_err()
            .contains("手动安装"));
        assert_eq!(fs::read(current.join("data")).unwrap(), b"old");
        for code in [45, 102] {
            assert!(
                replace(&current, &new, |_, _| Err(io::Error::from_raw_os_error(
                    code
                )))
                .unwrap_err()
                .contains("手动安装")
            );
        }
        assert_eq!(fs::read(new.join("data")).unwrap(), b"new");
        assert_eq!(fs::read_dir(&root).unwrap().count(), 2);
        fs::remove_dir_all(root).unwrap();
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn verifies_real_adhoc_signature_and_identity_before_swap() {
        let root = temp();
        let app = root.join("Test.app");
        let info = app.join("Contents");
        fs::create_dir_all(info.join("MacOS")).unwrap();
        let bin = info.join("MacOS/Test");
        fs::copy("/usr/bin/true", &bin).unwrap();
        use std::os::unix::fs::PermissionsExt;
        fs::set_permissions(&bin, fs::Permissions::from_mode(0o755)).unwrap();
        fs::write(
            info.join("Info.plist"),
            r#"<plist version="1.0"><dict>
            <key>CFBundleIdentifier</key><string>com.example.test</string>
            <key>CFBundleExecutable</key><string>Test</string>
            <key>CFBundleVersion</key><string>1</string>
            <key>CFBundlePackageType</key><string>APPL</string>
            <key>CFBundleShortVersionString</key><string>2.1.0</string>
            </dict></plist>"#,
        )
        .unwrap();
        assert!(Command::new("/usr/bin/codesign")
            .args(["--force", "--sign", "-"])
            .arg(&app)
            .status()
            .unwrap()
            .success());
        verify(&app, "com.example.test", "2.1.0").unwrap();
        assert!(verify(&app, "com.example.other", "2.1.0").is_err());
        assert!(verify(&app, "com.example.test", "2.0.0").is_err());
        let current = root.join("Old.app");
        fs::create_dir(&current).unwrap();
        let package = Command::new("/usr/bin/tar")
            .args(["-czf", "-", "-C"])
            .arg(&root)
            .arg("Test.app")
            .env("COPYFILE_DISABLE", "1")
            .output()
            .unwrap();
        assert!(package.status.success());
        let staged = prepare_at(
            current.clone(),
            &package.stdout,
            "com.example.test",
            "2.1.0",
        )
        .unwrap();
        replace(&current, &staged.new, swap).unwrap();
        drop(staged);
        verify(&current, "com.example.test", "2.1.0").unwrap();
        fs::write(current.join("Contents/MacOS/Test"), "tampered").unwrap();
        assert!(verify(&current, "com.example.test", "2.1.0").is_err());
        fs::remove_dir_all(root).unwrap();
    }
}
