use crate::{
    engine::{valid_queue, Engine, Phase},
    pages::VideoPage,
    queue::Track,
};
use serde::{Deserialize, Serialize};
use std::{
    fs::{self, File, OpenOptions},
    io::{self, Write},
    path::Path,
};

const SERVICE: &str = "playback-service.json";
const JOURNAL: &str = "playback-journal.jsonl";
pub const MERGED: &str = "playback-journal-merged.json";
pub const PROGRESS: &str = "playback-progress.json";

#[derive(Debug, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum Change {
    Favorite { track: Track, liked: bool },
    Played { track: Track, page: VideoPage },
    Progress { change: serde_json::Value },
    ClearProgress,
    Loudness { key: String, lufs: f64 },
    Available { bvid: String },
    Unavailable { bvid: String, reason: String },
}

#[derive(Debug, Serialize, Deserialize)]
pub struct Record {
    pub seq: u64,
    pub at: u64,
    #[serde(flatten)]
    pub change: Change,
}

#[derive(Serialize, Deserialize)]
pub struct Cursor {
    pub seq: u64,
}

#[derive(Serialize, Deserialize)]
pub struct Service {
    version: u8,
    pub engine: Engine,
    pending: Vec<Record>,
}

fn read(path: &Path) -> io::Result<Option<Vec<u8>>> {
    match fs::read(path) {
        Ok(bytes) => Ok(Some(bytes)),
        Err(e) if e.kind() == io::ErrorKind::NotFound => Ok(None),
        Err(e) => Err(e),
    }
}

fn atomic(root: &Path, name: &str, bytes: &[u8]) -> io::Result<()> {
    let temp = root.join(format!("{name}.tmp"));
    let mut file = File::create(&temp)?;
    file.write_all(bytes)?;
    file.sync_all()?;
    drop(file);
    fs::rename(temp, root.join(name))?;
    #[cfg(unix)]
    File::open(root)?.sync_all()?;
    Ok(())
}

fn backup_name(root: &Path, name: &str, now: u64) -> io::Result<String> {
    let mut stamp = now;
    loop {
        let filename = format!("{name}.corrupt-{stamp}.backup");
        if !root.join(&filename).try_exists()? {
            return Ok(filename);
        }
        stamp += 1;
    }
}

fn isolate(root: &Path, name: &str, now: u64) -> io::Result<()> {
    let backup = backup_name(root, name, now)?;
    // 日志修复失败或再次被杀时，完整行仍须留在原位。
    if name == JOURNAL {
        return atomic(root, &backup, &fs::read(root.join(name))?);
    }
    fs::rename(root.join(name), root.join(backup))
}

// 序号也会交给网页，超出精确整数范围的值不能拿来推进游标。
const MAX_SEQ: u64 = 9_007_199_254_740_991;

fn cursor(root: &Path) -> io::Result<Option<u64>> {
    if let Some(bytes) = read(&root.join(MERGED))? {
        return Ok(serde_json::from_slice::<Cursor>(&bytes)
            .ok()
            .map(|c| c.seq)
            .filter(|seq| *seq < MAX_SEQ));
    }
    // 隔离游标和写回新游标之间可能崩溃，不能把这种缺失当成首次运行。
    for entry in fs::read_dir(root)? {
        if entry?
            .file_name()
            .to_string_lossy()
            .starts_with(&format!("{MERGED}.corrupt-"))
        {
            return Ok(None);
        }
    }
    Ok(Some(0))
}

struct Journal {
    entries: Vec<Record>,
    last: u64,
    damaged: bool,
}

fn scan(root: &Path, merged: u64, valid: fn(&Change) -> bool) -> io::Result<Journal> {
    let mut journal = Journal {
        entries: vec![],
        last: merged,
        damaged: false,
    };
    let bytes = read(&root.join(JOURNAL))?.unwrap_or_default();
    let mut previous = None;
    for line in bytes.split_inclusive(|b| *b == b'\n') {
        // 半行可能是正在追加的内容，界面不能读它，更不能截断它。
        if !line.ends_with(b"\n") {
            journal.damaged = true;
            break;
        }
        let Ok(entry) = serde_json::from_slice::<Record>(line) else {
            journal.damaged = true;
            continue;
        };
        if entry.seq == 0 || entry.seq >= MAX_SEQ {
            journal.damaged = true;
            continue;
        }
        journal.damaged |= previous.is_some_and(|seq| entry.seq != seq + 1);
        previous = Some(entry.seq);
        if entry.seq <= merged {
            continue;
        }
        journal.damaged |= entry.seq != journal.last + 1;
        if entry.seq <= journal.last {
            continue;
        }
        journal.last = entry.seq;
        if !valid(&entry.change) {
            journal.damaged = true;
            continue;
        }
        journal.entries.push(entry);
    }
    Ok(journal)
}

// 播放服务只读游标，不能触发界面进程的修复逻辑。
pub fn pending_change<T>(
    root: &Path,
    find: impl FnMut(Change) -> Option<T>,
) -> io::Result<Option<T>> {
    let Some(merged) = cursor(root)? else {
        return Ok(None);
    };
    Ok(scan(root, merged, |_| true)?
        .entries
        .into_iter()
        .rev()
        .map(|entry| entry.change)
        .find_map(find))
}

pub fn pending_like(root: &Path, bvid: &str) -> io::Result<Option<bool>> {
    pending_change(root, |change| match change {
        Change::Favorite { track, liked } if track.bvid.eq_ignore_ascii_case(bvid) => Some(liked),
        _ => None,
    })
}

// 只有界面进程能修复游标。无法判断旧记录是否已计数时，从现有最大序号之后重新开始。
pub fn unmerged(root: &Path, now: u64, valid: fn(&Change) -> bool) -> io::Result<Vec<Record>> {
    if !root.try_exists()? {
        return Ok(vec![]);
    }
    if let Some(merged) = cursor(root)? {
        return Ok(scan(root, merged, valid)?.entries);
    }
    let snapshot = read(&root.join(SERVICE))?
        .and_then(|bytes| Service::decode(&bytes).map(|(s, _)| s))
        .filter(Service::valid)
        .map_or(0, |s| s.engine.journal_seq);
    let seq = snapshot.max(scan(root, 0, valid)?.last);
    if root.join(MERGED).try_exists()? {
        isolate(root, MERGED, now)?;
    }
    atomic(root, MERGED, &serde_json::to_vec(&Cursor { seq })?)?;
    Ok(vec![])
}

fn lines(entries: &[Record]) -> io::Result<Vec<u8>> {
    let mut bytes = Vec::new();
    for entry in entries {
        serde_json::to_writer(&mut bytes, entry)?;
        bytes.push(b'\n');
    }
    Ok(bytes)
}

impl Service {
    fn decode(bytes: &[u8]) -> Option<(Self, bool)> {
        if let Ok(service) = serde_json::from_slice(bytes) {
            return Some((service, false));
        }
        // 仅响度选项损坏时保留队列和待写日志，其他字段仍按原规则校验。
        let mut snapshot: serde_json::Value = serde_json::from_slice(bytes).ok()?;
        let config = snapshot
            .get_mut("engine")?
            .get_mut("config")?
            .as_object_mut()?;
        let mode = config.remove("loudness");
        if config.remove("normalization").is_none() && mode.is_none() {
            return None;
        }
        Some((serde_json::from_value(snapshot).ok()?, true))
    }

    fn valid(&self) -> bool {
        let e = &self.engine;
        self.version == 1
            && valid_queue(&e.queue)
            && (e.queue.current_page_index == 0 || e.queue.current_page_index < e.pages.len())
            && (!e.queue.collection_needs_refresh
                || e.queue
                    .queue
                    .get(e.queue.current_index as usize)
                    .is_some_and(|t| t.collection.is_some()))
            && e.position <= i64::MAX as u64 / 1000
            && e.duration <= i64::MAX as u64 / 1000
            && e.journal_seq < MAX_SEQ
            && e.revision < u64::MAX
    }

    pub fn open(root: &Path, now: u64) -> io::Result<(Self, Vec<Record>)> {
        Self::open_checked(root, now, |_| true)
    }

    pub fn open_checked(
        root: &Path,
        now: u64,
        valid: fn(&Change) -> bool,
    ) -> io::Result<(Self, Vec<Record>)> {
        fs::create_dir_all(root)?;
        let path = root.join(SERVICE);
        let mut service = Self {
            version: 1,
            engine: Engine::default(),
            pending: vec![],
        };
        if let Some(bytes) = read(&path)? {
            match Self::decode(&bytes) {
                Some((mut s, repaired)) if s.valid() => {
                    if repaired {
                        atomic(root, &backup_name(root, SERVICE, now)?, &bytes)?;
                        atomic(root, SERVICE, &serde_json::to_vec(&s)?)?;
                        s.engine.message("响度平衡设置损坏，已保留原文件。", true);
                    }
                    service = s;
                }
                _ => {
                    isolate(root, SERVICE, now)?;
                    service
                        .engine
                        .message("播放快照损坏或版本不受支持，已保留原文件。", true);
                }
            }
        }
        let merged = cursor(root)?;
        let Journal {
            mut entries,
            mut last,
            mut damaged,
        } = scan(root, merged.unwrap_or(0), valid)?;
        for record in service.pending.drain(..) {
            if record.seq > last {
                if record.seq > service.engine.journal_seq || !valid(&record.change) {
                    damaged = true;
                    continue;
                }
                damaged |= record.seq != last + 1;
                last = record.seq;
                entries.push(record);
            }
        }
        let e = &mut service.engine;
        damaged |= e.journal_seq > last;
        // 游标未知时把旧记录封存，防止界面恰好在日志换名期间重建了一个更小的游标。
        if merged.is_none() {
            entries.clear();
        }
        let journal = root.join(JOURNAL);
        if (damaged || merged.is_none()) && journal.try_exists()? && journal.metadata()?.len() != 0
        {
            isolate(root, JOURNAL, now)?;
        }
        if damaged || merged.is_none() {
            e.message("部分播放记录无法确认，已跳过。", true);
        }
        e.journal_seq = last.max(e.journal_seq);
        if e.seed == 0 {
            e.seed = now;
        }
        e.token = now;
        if e.queue.current_index >= 0 {
            e.phase = Phase::Paused;
        }
        atomic(root, JOURNAL, &lines(&entries)?)?;
        Ok((service, entries))
    }
    pub fn record(&mut self, change: Change, at: u64) {
        self.engine.journal_seq += 1;
        self.pending.push(Record {
            seq: self.engine.journal_seq,
            at,
            change,
        });
    }
    pub fn save(&mut self, root: &Path) -> io::Result<()> {
        // 先把计数标志和本次新增日志一起落盘，进程中断时按 seq 补写且只补一次。
        atomic(root, SERVICE, &serde_json::to_vec(self)?)?;
        if !self.pending.is_empty() {
            let mut journal = OpenOptions::new()
                .append(true)
                .create(true)
                .open(root.join(JOURNAL))?;
            let start = journal.metadata()?.len();
            if let Err(error) = journal
                .write_all(&lines(&self.pending)?)
                .and_then(|_| journal.sync_all())
            {
                journal.set_len(start)?;
                return Err(error);
            }
            self.pending.clear();
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn loudness_snapshot_restores_queue_with_legacy_missing_or_damaged_mode() {
        use crate::engine::LoudnessMode::*;
        use serde_json::json;
        let root = std::env::temp_dir().join(format!("pb-loudness-{}", std::process::id()));
        let (mut s, _) = Service::open(&root, 1).unwrap();
        assert_eq!(s.engine.config.loudness, Standard);
        assert_eq!(
            s.engine.config.quality,
            crate::source::AudioQuality::Highest
        );
        s.engine.queue.queue.push(Track {
            bvid: "BV1234567890".into(),
            ..Default::default()
        });
        s.engine.queue.current_index = 0;
        s.engine.position = 1234;
        for (options, mode, damaged) in [
            (json!({}), Standard, false),
            (json!({"normalization":true}), Standard, false),
            (json!({"normalization":false}), Off, false),
            (json!({"loudness":"off"}), Off, false),
            (json!({"loudness":"standard"}), Standard, false),
            (json!({"loudness":"light"}), Light, false),
            (json!({"loudness":"bad"}), Standard, true),
            (json!({"normalization":null}), Standard, true),
        ] {
            let mut snapshot = json!(s);
            let config = snapshot["engine"]["config"].as_object_mut().unwrap();
            config.remove("loudness");
            config.extend(options.as_object().unwrap().clone());
            let bytes = serde_json::to_vec(&snapshot).unwrap();
            fs::write(root.join(SERVICE), &bytes).unwrap();
            let (mut restored, _) = Service::open(&root, 2).unwrap();
            assert_eq!(restored.engine.config.loudness, mode);
            assert_eq!(restored.engine.notice.is_some(), damaged);
            assert_eq!(restored.engine.bvid(), "BV1234567890");
            assert_eq!(restored.engine.position, 1234);
            if damaged {
                assert!(fs::read_dir(&root).unwrap().flatten().any(|e| e
                    .file_name()
                    .to_string_lossy()
                    .ends_with(".backup")
                    && fs::read(e.path()).unwrap() == bytes));
            }
            restored.save(&root).unwrap();
            assert_eq!(
                Service::open(&root, 3).unwrap().0.engine.config.loudness,
                mode
            );
        }
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn interrupted_journal_repair_keeps_complete_prefix() {
        let root = std::env::temp_dir().join(format!("pb-journal-repair-{}", std::process::id()));
        let (mut service, _) = Service::open(&root, 1).unwrap();
        for at in 2..=3 {
            service.record(Change::ClearProgress, at);
            service.save(&root).unwrap();
        }
        let journal = root.join(JOURNAL);
        let mut rows = fs::read(&journal).unwrap();
        rows.truncate(rows.len() - 2);
        fs::write(&journal, rows).unwrap();
        // 修复时新日志无法落盘，原日志中的完整行仍可恢复。
        let blocked = root.join(format!("{JOURNAL}.tmp"));
        fs::create_dir(&blocked).unwrap();
        assert!(Service::open(&root, 4).is_err());
        assert_eq!(
            fs::read(&journal).unwrap(),
            fs::read(root.join(format!("{JOURNAL}.corrupt-4.backup"))).unwrap()
        );
        fs::remove_dir(blocked).unwrap();
        let (_, pending) = Service::open(&root, 5).unwrap();
        fs::remove_dir_all(root).unwrap();
        assert_eq!(pending.iter().map(|r| r.seq).collect::<Vec<_>>(), [1, 2]);
    }

    #[test]
    fn legacy_snapshot_uses_null_and_freeze_time_survives_restart() {
        let root = std::env::temp_dir().join(format!("pb-frozen-{}", std::process::id()));
        let (mut s, _) = Service::open(&root, 1).unwrap();
        s.engine.seed = 765;
        let mut legacy = serde_json::json!(s);
        legacy["engine"].as_object_mut().unwrap().remove("frozenAt");
        fs::write(root.join(SERVICE), legacy.to_string()).unwrap();
        let (mut s, _) = Service::open(&root, 2).unwrap();
        assert_eq!(s.engine.seed, 765);
        assert!(s.engine.state(0).get("frozenAt").unwrap().is_null());
        s.engine.frozen_at = Some(123);
        s.save(&root).unwrap();
        let (s, _) = Service::open(&root, 3).unwrap();
        assert_eq!(s.engine.state(0)["frozenAt"], 123);
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn damaged_records_do_not_block_playback_or_reuse_sequence_numbers() {
        let root = std::env::temp_dir().join(format!("pb-repair-{}", std::process::id()));
        let (mut s, _) = Service::open(&root, 1).unwrap();
        for at in 1..=5 {
            s.record(Change::ClearProgress, at);
        }
        s.save(&root).unwrap();
        s.save(&root).unwrap();
        let journal = root.join(JOURNAL);
        let original = fs::read_to_string(&journal).unwrap();
        let rows: Vec<_> = original.lines().collect();
        let damaged = format!("{}\nbad\n{}\n{}\n", rows[0], rows[2], rows[2]);
        fs::write(&journal, &damaged).unwrap();
        let (mut repaired, entries) = Service::open(&root, 2).unwrap();
        assert_eq!(entries.iter().map(|r| r.seq).collect::<Vec<_>>(), [1, 3]);
        assert_eq!(
            fs::read_to_string(root.join(format!("{JOURNAL}.corrupt-2.backup"))).unwrap(),
            damaged
        );
        repaired.record(Change::ClearProgress, 6);
        repaired.save(&root).unwrap();
        assert_eq!(repaired.engine.journal_seq, 6);
        fs::write(root.join(MERGED), b"broken").unwrap();
        let (service, records) = Service::open(&root, 3).unwrap();
        assert!(records.is_empty());
        assert_eq!(service.engine.journal_seq, 6);
        assert_eq!(fs::read(root.join(MERGED)).unwrap(), b"broken");
        assert!(!root.join(format!("{MERGED}.corrupt-3.backup")).exists());
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn missing_journal_with_pending_gap_keeps_the_known_tail() {
        let root = std::env::temp_dir().join(format!("pb-gap-{}", std::process::id()));
        let (mut service, _) = Service::open(&root, 1).unwrap();
        service.record(Change::ClearProgress, 1);
        service.save(&root).unwrap();
        service.record(Change::ClearProgress, 2);
        service.save(&root).unwrap();
        fs::remove_file(root.join(JOURNAL)).unwrap();
        let (service, pending) = Service::open(&root, 2).unwrap();
        assert_eq!(service.engine.journal_seq, 2);
        assert_eq!(pending.len(), 1);
        assert_eq!(pending[0].seq, 2);
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn partial_journal_and_corrupt_snapshot_survive_restart() {
        let root = std::env::temp_dir().join(format!("pb-native-store-{}", std::process::id()));
        fs::create_dir(&root).unwrap();
        let (mut s, _) = Service::open(&root, 10).unwrap();
        s.record(Change::ClearProgress, 11);
        s.save(&root).unwrap();
        fs::write(root.join(JOURNAL), b"{\"seq\":").unwrap();
        for _ in 0..2 {
            let (_, pending) = Service::open(&root, 12).unwrap();
            assert_eq!(pending.len(), 1);
            assert_eq!(pending[0].seq, 1);
        }
        fs::write(root.join(MERGED), br#"{"seq":1}"#).unwrap();
        assert!(Service::open(&root, 13).unwrap().1.is_empty());
        assert_eq!(fs::metadata(root.join(JOURNAL)).unwrap().len(), 0);
        for (now, bytes) in [(14, b"bad".as_slice()), (15, br#"{"version":99}"#)] {
            fs::write(root.join(SERVICE), bytes).unwrap();
            let (service, _) = Service::open(&root, now).unwrap();
            assert!(service.engine.notice.is_some());
            assert_eq!(
                fs::read(root.join(format!("{SERVICE}.corrupt-{now}.backup"))).unwrap(),
                bytes
            );
        }
        fs::remove_dir_all(root).unwrap();
    }
}
