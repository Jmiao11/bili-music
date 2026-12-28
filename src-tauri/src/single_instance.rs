//! 桌面进程在读写资料前抢锁。锁留在 run 的栈上，唤醒监听失败也不会提前放锁。
use platform::acquire;
use std::io;
use std::path::Path;

pub(crate) fn start() -> Option<(platform::Lock, platform::Wake)> {
    let result = crate::library::library_root()
        .and_then(|root| acquire(&root).map_err(|error| error.to_string()));
    match result {
        Ok(instance) => instance,
        Err(error) => {
            rfd::MessageDialog::new()
                .set_title("无法启动 Bili Music")
                .set_level(rfd::MessageLevel::Error)
                .set_description(format!(
                    "无法确认资料目录的使用状态，为保护资料已停止启动。\n{error}"
                ))
                .show();
            None
        }
    }
}

pub(crate) fn listen(app: tauri::AppHandle, wake: platform::Wake) -> io::Result<()> {
    std::thread::Builder::new()
        .name("instance-wake".into())
        .spawn(move || loop {
            if let Err(error) = platform::wait(&wake) {
                log_failure!("[single-instance] wait failed: {error}");
                break;
            }
            crate::main_window::wake(&app);
        })?;
    Ok(())
}

#[cfg(windows)]
mod platform {
    use super::*;
    use std::collections::HashSet;
    use std::os::windows::io::{AsRawHandle, FromRawHandle, OwnedHandle};
    use windows::core::{w, Owned, HSTRING};
    use windows::Win32::Foundation::{
        GetLastError, ERROR_ALREADY_EXISTS, ERROR_FILE_NOT_FOUND, ERROR_NO_MORE_FILES, HANDLE,
        WAIT_OBJECT_0,
    };
    use windows::Win32::System::Diagnostics::ToolHelp::{
        CreateToolhelp32Snapshot, Process32FirstW, Process32NextW, PROCESSENTRY32W,
        TH32CS_SNAPPROCESS,
    };
    use windows::Win32::System::Threading::{
        CreateEventW, CreateMutexW, OpenMutexW, SetEvent, WaitForSingleObject, INFINITE,
        SYNCHRONIZATION_SYNCHRONIZE,
    };
    use windows::Win32::UI::WindowsAndMessaging::{
        AllowSetForegroundWindow, MessageBoxW, ASFW_ANY, IDYES, MB_DEFBUTTON2, MB_ICONWARNING,
        MB_YESNO,
    };

    pub(crate) struct Lock {
        _mutex: Owned<HANDLE>,
        _marker: Owned<HANDLE>,
    }
    pub(super) type Wake = OwnedHandle;

    fn mutex(name: HSTRING) -> io::Result<(Owned<HANDLE>, bool)> {
        unsafe {
            let handle = CreateMutexW(None, false, &name)?;
            let existed = GetLastError() == ERROR_ALREADY_EXISTS;
            Ok((Owned::new(handle), existed))
        }
    }

    fn marker(pid: u32) -> HSTRING {
        HSTRING::from(format!(r"Local\bili-music-instance-{pid}"))
    }

    pub(super) fn acquire(root: &Path) -> io::Result<Option<(Lock, Wake)>> {
        // 连续启动时，连只负责唤醒的进程也要先标明自己是新版。
        let process_marker = mutex(marker(std::process::id()))?.0;
        std::fs::create_dir_all(root)?;
        let path = root.canonicalize()?.to_string_lossy().to_lowercase();
        let name = format!(r"Local\bili-music-{:x}", md5::compute(path));
        // 先保留自动重置事件，重复启动即使早于 setup，信号也会留到首次等待。
        let event = unsafe {
            OwnedHandle::from_raw_handle(
                CreateEventW(None, false, false, &HSTRING::from(format!("{name}-wake")))?.0,
            )
        };
        let (handle, existed) = mutex(HSTRING::from(name))?;
        if existed {
            unsafe {
                // 系统可能不允许后台进程转交前台权限，仍须发送唤醒。
                if !cfg!(test) && AllowSetForegroundWindow(ASFW_ANY).is_err() {
                    eprintln!("系统未允许切换前台窗口");
                }
                SetEvent(HANDLE(event.as_raw_handle()))?;
            }
            return Ok(None);
        }

        let lock = Lock {
            _mutex: handle,
            _marker: process_marker,
        };
        if !cfg!(any(debug_assertions, test))
            && has_legacy_instance(possible_legacy_instance)?
            && !confirm_separate_data()
        {
            return Ok(None);
        }
        Ok(Some((lock, event)))
    }

    fn has_legacy_instance(
        mut snapshot: impl FnMut() -> io::Result<HashSet<u32>>,
    ) -> io::Result<bool> {
        let first = snapshot()?;
        if first.is_empty() {
            return Ok(false);
        }
        std::thread::sleep(std::time::Duration::from_millis(200));
        Ok(!first.is_disjoint(&snapshot()?))
    }

    #[test]
    fn only_the_same_unmarked_pid_in_both_snapshots_counts_as_legacy() {
        for (second, expected) in [([30, 40], false), ([30, 20], true)] {
            let mut snapshots = [[10, 20], second].into_iter();
            assert_eq!(
                has_legacy_instance(|| Ok(HashSet::from(snapshots.next().unwrap()))).unwrap(),
                expected
            );
        }
    }

    fn possible_legacy_instance() -> io::Result<HashSet<u32>> {
        let mut unmarked = HashSet::new();
        let snapshot = unsafe { Owned::new(CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0)?) };
        let mut entry = PROCESSENTRY32W {
            dwSize: std::mem::size_of::<PROCESSENTRY32W>() as u32,
            ..Default::default()
        };
        unsafe { Process32FirstW(*snapshot, &mut entry)? };
        loop {
            let pid = entry.th32ProcessID;
            let name = entry.szExeFile.split(|&c| c == 0).next().unwrap();
            // 不同资料目录的新版（包括开发版）也有自己的进程标记。
            if pid != std::process::id()
                && String::from_utf16_lossy(name).eq_ignore_ascii_case("bili-music.exe")
            {
                match unsafe { OpenMutexW(SYNCHRONIZATION_SYNCHRONIZE, false, &marker(pid)) } {
                    Ok(handle) => drop(unsafe { Owned::new(handle) }),
                    Err(error) if error.code() == ERROR_FILE_NOT_FOUND.to_hresult() => {
                        unmarked.insert(pid);
                    }
                    Err(error) => return Err(error.into()),
                }
            }
            match unsafe { Process32NextW(*snapshot, &mut entry) } {
                Ok(()) => {}
                Err(error) if error.code() == ERROR_NO_MORE_FILES.to_hresult() => {
                    return Ok(unmarked)
                }
                Err(error) => return Err(error.into()),
            }
        }
    }

    fn confirm_separate_data() -> bool {
        unsafe {
            MessageBoxW(
                None,
                w!("检测到可能是旧版的 bili-music.exe。请先退出旧版再打开，否则可能损坏收藏、歌单和播放记录。\n\n仅当确认该进程没有使用同一份资料时才可继续。仍要打开吗？"),
                w!("Bili Music"),
                MB_ICONWARNING | MB_YESNO | MB_DEFBUTTON2,
            ) == IDYES
        }
    }

    pub(super) fn wait(event: &Wake) -> io::Result<()> {
        if unsafe { WaitForSingleObject(HANDLE(event.as_raw_handle()), INFINITE) } != WAIT_OBJECT_0
        {
            return Err(io::Error::last_os_error());
        }
        Ok(())
    }
}

#[cfg(unix)]
mod platform {
    use super::*;
    use std::time::Duration;

    pub(super) type Lock = std::fs::File;
    pub(super) type Wake = std::os::unix::net::UnixDatagram;

    pub(super) fn acquire(root: &Path) -> io::Result<Option<(Lock, Wake)>> {
        std::fs::create_dir_all(root)?;
        let socket = root.join(".s");
        if let Some(primary) = crate::storage::try_lock_instance(root, &socket)? {
            return Ok(Some(primary));
        }
        let sender = Wake::unbound()?;
        sender.set_nonblocking(true)?;
        // 首个进程可能刚拿到文件锁，还没替换上次留下的套接字。
        let deadline = std::time::Instant::now() + Duration::from_millis(500);
        while let Err(error) = sender.send_to(&[1], &socket) {
            use io::ErrorKind::{ConnectionRefused, NotFound, WouldBlock};
            if !matches!(error.kind(), NotFound | ConnectionRefused | WouldBlock)
                || std::time::Instant::now() >= deadline
            {
                return Err(error);
            }
            std::thread::sleep(Duration::from_millis(10));
        }
        Ok(None)
    }

    pub(super) fn wait(socket: &Wake) -> io::Result<()> {
        socket.recv(&mut [0]).map(|_| ())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn exclusive_per_directory_and_released_on_drop() {
        let root = std::env::temp_dir().join(uuid::Uuid::new_v4().to_string());
        let first = acquire(&root).unwrap().unwrap();
        assert!(acquire(&root.join(".")).unwrap().is_none());
        assert!(acquire(&root.join("other")).unwrap().is_some());
        drop(first);
        assert!(acquire(&root).unwrap().is_some());
        std::fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn wake_sent_before_listening_is_delivered_once() {
        const CHILD_ID: &str = "BILI_TEST_INSTANCE_ID";
        if let Ok(id) = std::env::var(CHILD_ID) {
            let root = std::env::temp_dir().join(uuid::Uuid::parse_str(&id).unwrap().to_string());
            assert!(acquire(&root).unwrap().is_none());
            return;
        }
        let id = uuid::Uuid::new_v4().to_string();
        let root = std::env::temp_dir().join(&id);
        let (lock, wake) = acquire(&root).unwrap().unwrap();
        let status = std::process::Command::new(std::env::current_exe().unwrap())
            .args(["--exact", std::thread::current().name().unwrap()])
            .env(CHILD_ID, id)
            .status()
            .unwrap();
        assert!(status.success());
        #[cfg(windows)]
        {
            use std::os::windows::io::AsRawHandle;
            use windows::Win32::Foundation::{HANDLE, WAIT_OBJECT_0, WAIT_TIMEOUT};
            use windows::Win32::System::Threading::WaitForSingleObject;
            let event = HANDLE(wake.as_raw_handle());
            assert_eq!(unsafe { WaitForSingleObject(event, 0) }, WAIT_OBJECT_0);
            assert_eq!(unsafe { WaitForSingleObject(event, 0) }, WAIT_TIMEOUT);
        }
        #[cfg(unix)]
        {
            wake.set_nonblocking(true).unwrap();
            platform::wait(&wake).unwrap();
            assert_eq!(
                platform::wait(&wake).unwrap_err().kind(),
                io::ErrorKind::WouldBlock
            );
        }
        drop((lock, wake));
        std::fs::remove_dir_all(root).unwrap();
    }
}
