use ebur128::{EbuR128, Mode};
use std::io::{self, Cursor, Read};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};
use symphonia::core::audio::GenericAudioBufferRef;
use symphonia::core::errors::Error as DecodeError;
use symphonia::core::formats::{probe::Hint, TrackType};
use symphonia::core::io::{MediaSource, MediaSourceStream, ReadOnlySource};

// 按实测分布采用 -14 LUFS，仍只衰减、不放大。
#[cfg(any(target_os = "android", test))]
pub const TARGET_LUFS: f64 = -14.0;
// 最多衰减 12 dB，避免极响音源导致音量降得过低。
#[cfg(any(target_os = "android", test))]
pub const MIN_GAIN_DB: f64 = -12.0;

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct LoudnessMeasurement {
    pub integrated_lufs: f64,
}

/// 按顺序喂入交错 f32 样本；每批必须包含完整帧，沿用 ebur128 默认声道映射。
/// Ok(None) 表示静音、低于门限或数据不足等无法测量的情况。
/// 配置、样本格式或喂入失败返回 Err；本函数不解码、不执行 IO。
#[cfg(test)]
pub fn analyze<'a>(
    channels: u32,
    sample_rate: u32,
    batches: impl IntoIterator<Item = &'a [f32]>,
) -> Result<Option<LoudnessMeasurement>, String> {
    let mut meter = LoudnessAnalyzer::new(channels, sample_rate)?;
    for samples in batches {
        meter.feed(samples)?;
    }
    Ok(meter.finish())
}

// 原切片入口与解码入口共用同一分析器；只保留 R128 能量历史，不保存 PCM。
struct LoudnessAnalyzer(EbuR128);

impl LoudnessAnalyzer {
    fn new(channels: u32, sample_rate: u32) -> Result<Self, String> {
        EbuR128::new(channels, sample_rate, Mode::I)
            .map(Self)
            .map_err(|error| format!("无法初始化响度分析器：{error}"))
    }

    fn feed(&mut self, samples: &[f32]) -> Result<(), String> {
        if samples.len() % self.0.channels() as usize != 0 {
            return Err("交错样本必须包含完整声道帧。".to_owned());
        }
        if samples.iter().any(|sample| !sample.is_finite()) {
            return Err("音频样本不能包含 NaN 或无穷值。".to_owned());
        }
        self.0
            .add_frames_f32(samples)
            .map_err(|error| format!("无法分析音频样本：{error}"))
    }

    fn finish(&self) -> Option<LoudnessMeasurement> {
        self.0
            .loudness_global()
            .ok()
            .filter(|lufs| lufs.is_finite())
            .map(|integrated_lufs| LoudnessMeasurement { integrated_lufs })
    }
}

/// 无法测量（None 或非有限值）保持原音量；其余只衰减，最多 12 dB。
/// 与 ui/playback-policy.js::lufsToGain 有两份公式实现，改一处必须同步。
#[cfg(any(target_os = "android", test))]
pub fn lufs_to_gain(lufs: Option<f64>) -> f64 {
    let Some(lufs) = lufs.filter(|value| value.is_finite()) else {
        return 1.0;
    };
    let gain_db = (TARGET_LUFS - lufs).clamp(MIN_GAIN_DB, 0.0);
    10.0_f64.powf(gain_db / 20.0)
}

// Media3 已经解码，直接计入同一套 R128 测量，不再取流或解码。
#[cfg(any(target_os = "android", test))]
pub(crate) struct PlaybackMeter {
    pub token: u64,
    pub key: String,
    pub samples: Vec<i16>,
    analyzer: Option<LoudnessAnalyzer>,
    frames: u64,
}

#[cfg(any(target_os = "android", test))]
impl PlaybackMeter {
    pub fn new(token: u64, key: String) -> Self {
        Self {
            token,
            key,
            samples: Vec::new(),
            analyzer: None,
            frames: 0,
        }
    }

    pub fn feed(&mut self, channels: u32, rate: u32) -> Result<(), String> {
        if self.analyzer.is_none() {
            self.analyzer = Some(LoudnessAnalyzer::new(channels, rate)?);
        }
        let meter = &mut self.analyzer.as_mut().unwrap().0;
        if channels != meter.channels() || rate != meter.rate() {
            return Err("音轨中途改变声道数或采样率。".into());
        }
        meter
            .add_frames_i16(&self.samples)
            .map_err(|error| error.to_string())?;
        self.frames += self.samples.len() as u64 / u64::from(channels);
        Ok(())
    }

    pub fn estimate(&self) -> Option<(f64, u64)> {
        let meter = self.analyzer.as_ref()?;
        let measured_ms = self.frames * 1000 / u64::from(meter.0.rate());
        Some((meter.finish()?.integrated_lufs, measured_ms))
    }

    pub fn finish(self, token: u64, duration_ms: u64) -> Option<(String, f64)> {
        let (lufs, measured_ms) = self.estimate()?;
        // 容许编码补帧和时长取整，不保存只收到一部分 PCM 的结果。
        if token != self.token || duration_ms == 0 || measured_ms.abs_diff(duration_ms) > 200 {
            return None;
        }
        Some((self.key, lufs))
    }
}

const ANALYSIS_TIMEOUT: Duration = Duration::from_secs(5 * 60);

// 仅接受当前进程发出的代理 URL，防止手动命令变成任意 HTTP 请求入口。
fn proxy_token<'a>(audio_url: &'a str, proxy_base_url: &str) -> Result<&'a str, String> {
    let token = audio_url
        .strip_prefix(&format!("{proxy_base_url}/audio/"))
        .filter(|token| token.len() == 32 && token.bytes().all(|byte| byte.is_ascii_hexdigit()))
        .ok_or_else(|| "只接受当前应用的本地音频代理 URL。".to_owned())?;
    Ok(token)
}

fn remaining(deadline: Instant) -> io::Result<Duration> {
    deadline
        .checked_duration_since(Instant::now())
        .filter(|duration| !duration.is_zero())
        .ok_or_else(|| io::Error::new(io::ErrorKind::TimedOut, "响度分析超时"))
}

// 只保留当前播放的一条旁路。最多排队 1024 × 16 KiB，转发线程永不等待解码。
const CHUNK_SIZE: usize = 16 * 1024;
const QUEUE_DEPTH: usize = 1024;
type Block = (u64, u64, Vec<u8>);
type Sender = std::sync::mpsc::SyncSender<Block>;

struct Analysis {
    token: String,
    key: String,
    input: Arc<Sender>,
    blocks: Option<std::sync::mpsc::Receiver<Block>>,
    updates: Option<Updates>,
    cancelled: Arc<AtomicBool>,
}

impl Analysis {
    fn new(token: String, key: String) -> Self {
        let (input, blocks) = std::sync::mpsc::sync_channel(QUEUE_DEPTH);
        Self {
            token,
            key,
            input: Arc::new(input),
            blocks: Some(blocks),
            updates: None,
            cancelled: Arc::default(),
        }
    }
}

impl Drop for Analysis {
    fn drop(&mut self) {
        self.cancelled.store(true, Ordering::Release);
    }
}

static CURRENT: Mutex<Option<Analysis>> = Mutex::new(None);

pub(crate) struct Tap {
    input: std::sync::Weak<Sender>,
    offset: u64,
    end: u64,
    total: u64,
}

impl Tap {
    pub(crate) fn open(
        token: &str,
        response: &reqwest::Response,
        requested: Option<&str>,
    ) -> Option<Self> {
        let current = CURRENT.try_lock().ok()?;
        let analysis = current.as_ref().filter(|a| a.token == token)?;
        let value = response
            .headers()
            .get(reqwest::header::CONTENT_RANGE)
            .and_then(|v| v.to_str().ok());
        let (offset, end, total) = crate::proxy::analysis_range(
            response.status(),
            requested,
            value,
            response.content_length(),
        )?;
        Some(Self {
            input: Arc::downgrade(&analysis.input),
            offset,
            end,
            total,
        })
    }

    pub(crate) fn push(&mut self, data: &[u8]) -> Option<()> {
        let input = self.input.upgrade()?;
        if data.len() as u64 > self.end - self.offset {
            return None;
        }
        for chunk in data.chunks(CHUNK_SIZE) {
            input
                .try_send((self.offset, self.total, chunk.to_vec()))
                .ok()?;
            self.offset += chunk.len() as u64;
        }
        Some(())
    }
}

struct Prefix {
    blocks: Mutex<std::sync::mpsc::Receiver<Block>>,
    chunk: Cursor<Vec<u8>>,
    position: u64,
    total: Option<u64>,
    complete: Arc<AtomicBool>,
}

impl Prefix {
    fn new(blocks: std::sync::mpsc::Receiver<Block>, complete: Arc<AtomicBool>) -> Self {
        Self {
            blocks: Mutex::new(blocks),
            chunk: Cursor::default(),
            position: 0,
            total: None,
            complete,
        }
    }
}

impl Read for Prefix {
    fn read(&mut self, buf: &mut [u8]) -> io::Result<usize> {
        if buf.is_empty() || Some(self.position) == self.total {
            return Ok(0);
        }
        let deadline = Instant::now() + Duration::from_secs(10);
        loop {
            let n = self.chunk.read(buf)?;
            if n > 0 {
                self.position += n as u64;
                if Some(self.position) == self.total {
                    self.complete.store(true, Ordering::Release);
                }
                return Ok(n);
            }
            let (offset, total, bytes) = self
                .blocks
                .get_mut()
                .unwrap()
                .recv_timeout(remaining(deadline)?)
                .map_err(|_| io::Error::new(io::ErrorKind::UnexpectedEof, "音频旁路中断"))?;
            // 拖动时跳过缺口和重复前缀，重叠的请求只接上尚未读取的部分。
            if offset > self.position || self.total.is_some_and(|len| len != total) {
                continue;
            }
            self.total = Some(total);
            self.chunk = Cursor::new(bytes);
            self.chunk.set_position(self.position - offset);
        }
    }
}

fn copy_pcm(decoded: GenericAudioBufferRef<'_>, samples: &mut Vec<f32>) -> Result<(), String> {
    samples.resize(decoded.samples_interleaved(), 0.0);
    // Symphonia 负责 i16/i32/浮点等样本格式的归一化与交错排列。
    decoded.copy_to_slice_interleaved(samples.as_mut_slice());
    for sample in samples {
        if !sample.is_finite() {
            return Err("解码输出包含非有限音频样本。".to_owned());
        }
        *sample = sample.clamp(-1.0, 1.0);
    }
    Ok(())
}

fn decode_loudness(
    source: Box<dyn MediaSource>,
    deadline: Instant,
    cancelled: &AtomicBool,
    mut estimate: impl FnMut(f64),
) -> Result<Option<f64>, String> {
    // MediaSourceStream 默认环形缓冲为 64 KiB；不缓存整首压缩音频。
    let stream = MediaSourceStream::new(source, Default::default());
    let mut hint = Hint::new();
    hint.with_extension("m4a");
    let mut format = match symphonia::default::get_probe().probe(
        &hint,
        stream,
        Default::default(),
        Default::default(),
    ) {
        Ok(format) => format,
        Err(DecodeError::Unsupported(_)) => return Ok(None),
        Err(error) => return Err(error.to_string()),
    };
    let Some(track) = format.default_track(TrackType::Audio) else {
        return Ok(None);
    };
    let Some(params) = track
        .codec_params
        .as_ref()
        .and_then(|params| params.audio())
    else {
        return Ok(None);
    };
    let track_id = track.id;
    let mut decoder =
        match symphonia::default::get_codecs().make_audio_decoder(params, &Default::default()) {
            Ok(decoder) => decoder,
            Err(DecodeError::Unsupported(_)) => return Ok(None),
            Err(error) => return Err(error.to_string()),
        };
    let mut meter: Option<LoudnessAnalyzer> = None;
    let mut samples = Vec::new();
    let mut frames = 0u64;
    let mut next_seconds = 5;
    loop {
        if cancelled.load(Ordering::Acquire) || remaining(deadline).is_err() {
            return Ok(None);
        }
        let Some(packet) = format.next_packet().map_err(|error| error.to_string())? else {
            break;
        };
        while !format.metadata().is_latest() {
            format.metadata().pop();
        }
        if packet.track_id != track_id {
            continue;
        }
        let decoded = match decoder.decode(&packet) {
            Ok(decoded) => decoded,
            Err(DecodeError::Unsupported(_)) => return Ok(None),
            Err(error) => return Err(error.to_string()),
        };
        let channels = decoded.spec().channels().count() as u32;
        let rate = decoded.spec().rate();
        if meter.is_none() {
            meter = Some(LoudnessAnalyzer::new(channels, rate)?);
        }
        let meter = meter.as_mut().expect("meter initialized above");
        if meter.0.channels() != channels || meter.0.rate() != rate {
            return Err("音轨中途改变声道数或采样率。".to_owned());
        }
        // 复用单个解码包大小的 PCM 缓冲，用后覆盖，不按时长累积。
        copy_pcm(decoded, &mut samples)?;
        meter.feed(&samples)?;
        frames += samples.len() as u64 / u64::from(channels);
        if frames >= next_seconds * u64::from(rate) {
            if let Some(result) = meter.finish() {
                estimate(result.integrated_lufs);
            }
            next_seconds *= 2;
        }
    }
    Ok(meter
        .and_then(|meter| meter.finish())
        .map(|result| result.integrated_lufs))
}

fn local_audio_source(path: &std::path::Path) -> Result<Box<dyn MediaSource>, String> {
    std::fs::File::open(path)
        .map(|file| Box::new(file) as Box<dyn MediaSource>)
        .map_err(|error| format!("无法读取音频缓存文件 {}：{error}", path.display()))
}

struct AnalysisGuard(Arc<AtomicBool>);

impl Drop for AnalysisGuard {
    fn drop(&mut self) {
        self.0.store(false, Ordering::Release);
    }
}

async fn analyze_exclusively<F, Fut>(
    busy: Arc<AtomicBool>,
    analyze: F,
) -> Result<Option<f64>, String>
where
    F: FnOnce(Arc<AnalysisGuard>) -> Fut,
    Fut: std::future::Future<Output = Result<Option<f64>, String>>,
{
    if busy
        .compare_exchange(false, true, Ordering::AcqRel, Ordering::Acquire)
        .is_err()
    {
        return Ok(None);
    }
    let guard = Arc::new(AnalysisGuard(busy));
    analyze(Arc::clone(&guard)).await
}

#[derive(Clone, Copy, serde::Deserialize, PartialEq)]
#[serde(rename_all = "lowercase")]
pub enum Phase {
    Capture,
    Next,
    Cancel,
    Ended,
}

#[derive(Debug, serde::Serialize)]
pub struct Reading {
    lufs: f64,
    complete: bool,
}

type Updates = tokio::sync::mpsc::UnboundedReceiver<Result<Reading, String>>;

async fn next_reading(
    updates: &mut Updates,
    cancelled: &AtomicBool,
    phase: Phase,
    save: impl FnOnce(f64) -> Result<(), String>,
) -> Result<Option<Reading>, String> {
    while let Some(result) = updates.recv().await {
        if cancelled.load(Ordering::Acquire) {
            return Ok(None);
        }
        let reading = result?;
        if reading.complete {
            save(reading.lufs)?;
        } else if phase == Phase::Ended {
            continue;
        }
        return Ok(Some(reading));
    }
    Ok(None)
}

fn start_decoder(
    busy: Arc<AtomicBool>,
    blocks: Option<std::sync::mpsc::Receiver<Block>>,
    path: Option<std::path::PathBuf>,
    cancelled: Arc<AtomicBool>,
) -> Updates {
    // 每次翻倍才报告，消息数只随时长对数增长。
    let (tx, rx) = tokio::sync::mpsc::unbounded_channel();
    tauri::async_runtime::spawn(async move {
        let progress = tx.clone();
        let result = analyze_exclusively(busy, |guard| async move {
            tauri::async_runtime::spawn_blocking(move || {
                let _guard = guard;
                let complete = Arc::new(AtomicBool::new(path.is_some()));
                let source = if let Some(path) = path {
                    local_audio_source(&path)?
                } else if let Some(blocks) = blocks {
                    Box::new(ReadOnlySource::new(Prefix::new(blocks, complete.clone())))
                        as Box<dyn MediaSource>
                } else {
                    return Ok(None);
                };
                let result = decode_loudness(
                    source,
                    Instant::now() + ANALYSIS_TIMEOUT,
                    &cancelled,
                    |lufs| {
                        let _ = progress.send(Ok(Reading {
                            lufs,
                            complete: false,
                        }));
                    },
                );
                if complete.load(Ordering::Acquire) {
                    result
                } else {
                    Ok(None)
                }
            })
            .await
            .map_err(|error| format!("响度分析任务异常：{error}"))?
        })
        .await;
        if let Some(result) = result.transpose() {
            let _ = tx.send(result.map(|lufs| Reading {
                lufs,
                complete: true,
            }));
        }
    });
    rx
}

#[tauri::command]
pub async fn analyze_track_loudness(
    state: tauri::State<'_, crate::AppState>,
    audio_url: String,
    key: String,
    audio_id: Option<i64>,
    phase: Phase,
) -> Result<Option<Reading>, String> {
    let token = proxy_token(&audio_url, &state.proxy_base_url)?;
    let Some(measurement_key) = crate::library::loudness_store::measurement_key(&key, audio_id)?
    else {
        return Ok(None);
    };
    if phase == Phase::Capture {
        *CURRENT.lock().unwrap() = Some(Analysis::new(token.to_owned(), measurement_key));
        return Ok(None);
    }
    let (blocks, updates, cancelled) = {
        let mut current = CURRENT.lock().unwrap();
        let active = current
            .as_mut()
            .filter(|a| a.token == token && a.key == measurement_key);
        if phase == Phase::Cancel {
            if active.is_some() {
                *current = None;
            }
            return Ok(None);
        }
        match active {
            Some(a) if phase == Phase::Ended => {
                // 移交给播完补测，关闭字节入口。若有缺口立即结束，不占用下一首的分析槽。
                let pending = (
                    a.blocks.take(),
                    a.updates.take(),
                    std::mem::take(&mut a.cancelled),
                );
                *current = None;
                pending
            }
            Some(a) => (a.blocks.take(), a.updates.take(), a.cancelled.clone()),
            None if phase == Phase::Ended => (None, None, Arc::default()),
            None => return Ok(None),
        }
    };
    let mut updates = if let Some(updates) = updates {
        updates
    } else {
        if let Some(lufs) = crate::library::get_track_loudness(key, audio_id)? {
            return Ok(Some(Reading {
                lufs,
                complete: true,
            }));
        }
        let (_, auth) = state.account.active_playback_auth().await;
        let path = crate::audio_cache::cached_file_path_for_analysis(
            &measurement_key,
            auth.map(|auth| auth.uid),
        )?;
        if path.is_none() && blocks.is_none() {
            return Ok(None);
        }
        start_decoder(state.loudness_busy.clone(), blocks, path, cancelled.clone())
    };
    let result = next_reading(&mut updates, &cancelled, phase, |lufs| {
        crate::library::save_track_loudness(&measurement_key, lufs)
    })
    .await?;
    if result.as_ref().is_some_and(|reading| !reading.complete) {
        let mut current = CURRENT.lock().unwrap();
        let Some(a) = current
            .as_mut()
            .filter(|a| Arc::ptr_eq(&a.cancelled, &cancelled))
        else {
            return Ok(None);
        };
        a.updates = Some(updates);
    }
    Ok(result)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::f64::consts::TAU;
    use std::io::{Seek, SeekFrom};

    const RATE: u32 = 48_000;

    #[test]
    fn playback_pcm_matches_desktop_and_rejects_partial_or_late_audio() {
        let key = "BV1234567890:7:30280";
        let pcm: Vec<i16> = (0..RATE)
            .map(|i| if i % 48 < 24 { 16384 } else { -16384 })
            .collect();
        let desktop: Vec<f32> = pcm.iter().map(|&v| v as f32 / 32768.0).collect();
        let expected = analyze(1, RATE, [desktop.as_slice()]).unwrap().unwrap();
        let play = || {
            let mut meter = PlaybackMeter::new(42, key.into());
            for chunk in pcm.chunks(1024) {
                meter.samples = chunk.to_vec();
                meter.feed(1, RATE).unwrap();
            }
            meter
        };
        let meter = play();
        assert_eq!(meter.estimate().unwrap().1, 1000);
        let (measured_key, lufs) = meter.finish(42, 1000).unwrap();
        assert_eq!(measured_key, key);
        assert!((expected.integrated_lufs - lufs).abs() < 0.01);
        assert!(lufs_to_gain(Some(lufs)) < 1.0);
        assert!(play().finish(42, 10_000).is_none());
        assert!(play().finish(43, 1000).is_none());
        assert!(play().feed(2, RATE).is_err());
    }

    #[test]
    fn decode_loudness_reads_native_and_isobmff_flac() {
        use base64::{engine::general_purpose::STANDARD, Engine};
        // FFmpeg 合成的 8 kHz 单声道方波，每 512 个采样在 ±8192 间切换，10 帧。
        let mp4 = STANDARD.decode(concat!(
            "AAAAHGZ0eXBpc29tAAACAGlzb21pc28ybXA0MQAAAAhmcmVlAAAAdm1kYXT/+JQIACABAAl9ev/4lAgBJwEADxEW//iUCAIu",
            "AQAJpYr/+JQIAykBAA/J5v/4lAgEPAEACUyf//iUCAU7AQAPIPP/+JQIBjIBAAmUb//4lAgHNQEAD/gD//iUCAgYAQAJHrD/",
            "+JQICR8BAA9y3AAAAqhtb292AAAAbG12aGQAAAAAAAAAAAAAAAAAAB9AAAAUAAABAAABAAAAAAAAAAAAAAAAAQAAAAAAAAAA",
            "AAAAAAAAAAEAAAAAAAAAAAAAAAAAAEAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAACAAAB93RyYWsAAABcdGtoZAAA",
            "AAMAAAAAAAAAAAAAAAEAAAAAAAAUAAAAAAAAAAAAAAAAAQEAAAAAAQAAAAAAAAAAAAAAAAAAAAEAAAAAAAAAAAAAAAAAAEAA",
            "AAAAAAAAAAAAAAAAACRlZHRzAAAAHGVsc3QAAAAAAAAAAQAAFAAAAAAAAAEAAAAAAW9tZGlhAAAAIG1kaGQAAAAAAAAAAAAA",
            "AAAAAB9AAAAUAFXEAAAAAAAtaGRscgAAAAAAAAAAc291bgAAAAAAAAAAAAAAAFNvdW5kSGFuZGxlcgAAAAEabWluZgAAABBz",
            "bWhkAAAAAAAAAAAAAAAkZGluZgAAABxkcmVmAAAAAAAAAAEAAAAMdXJsIAAAAAEAAADec3RibAAAAHpzdHNkAAAAAAAAAAEA",
            "AABqZkxhQwAAAAAAAAABAAAAAAAAAAAAAQAQAAAAAB9AAAAAAAAyZGZMYQAAAACAAAAiAgACAAAACwAACwH0APAAABQA96Ea",
            "naXLEoI1vL6tqJskzgAAABRidHJ0AAAAAAAB9AAAAAVfAAAAGHN0dHMAAAAAAAAAAQAAAAoAAAIAAAAAHHN0c2MAAAAAAAAA",
            "AQAAAAEAAAAKAAAAAQAAABRzdHN6AAAAAAAAAAsAAAAKAAAAFHN0Y28AAAAAAAAAAQAAACwAAAA9dWR0YQAAADVtZXRhAAAA",
            "AAAAACFoZGxyAAAAAAAAAABtZGlyYXBwbAAAAAAAAAAAAAAAAAhpbHN0",
        )).unwrap();
        let atom = |name: &[u8]| mp4.windows(4).position(|bytes| bytes == name).unwrap();
        let metadata = atom(b"dfLa") + 8;
        let native = [
            b"fLaC".as_slice(),
            &mp4[metadata..metadata + 38],
            &mp4[atom(b"mdat") + 4..atom(b"moov") - 4],
        ]
        .concat();
        let decode = |bytes| {
            decode_loudness(
                Box::new(Cursor::new(bytes)),
                Instant::now() + ANALYSIS_TIMEOUT,
                &AtomicBool::default(),
                |_| {},
            )
            .unwrap()
            .unwrap()
        };
        let lufs = decode(mp4);
        assert!(lufs.is_finite() && (-70.0..0.0).contains(&lufs));
        assert!((decode(native) - lufs).abs() < 0.01);
    }

    fn tap(analysis: &Analysis, offset: u64, total: u64) -> Tap {
        Tap {
            input: Arc::downgrade(&analysis.input),
            offset,
            end: total,
            total,
        }
    }

    #[test]
    fn ranges_only_extend_the_contiguous_prefix() {
        let mut a = Analysis::new("token".into(), "key".into());
        let complete = Arc::new(AtomicBool::default());
        let mut source = Prefix::new(a.blocks.take().unwrap(), complete.clone());
        tap(&a, 0, 8).push(b"abc").unwrap();
        tap(&a, 6, 8).push(b"XX").unwrap();
        tap(&a, 3, 9).push(b"wrong").unwrap();
        tap(&a, 1, 8).push(b"bcde").unwrap();
        let mut bytes = [0; 5];
        source.read_exact(&mut bytes).unwrap();
        assert_eq!(&bytes, b"abcde");
        assert!(!complete.load(Ordering::Acquire));
        tap(&a, 5, 8).push(b"fgh").unwrap();
        let mut tail = vec![];
        source.read_to_end(&mut tail).unwrap();
        assert_eq!(&tail, b"fgh");
        assert!(complete.load(Ordering::Acquire));
    }

    #[test]
    fn bounded_tap_stops_when_full_or_cancelled() {
        let a = Analysis::new("token".into(), "key".into());
        let mut tap = tap(&a, 0, u64::MAX);
        for _ in 0..QUEUE_DEPTH {
            tap.push(&[0; CHUNK_SIZE]).unwrap();
        }
        assert_eq!(tap.offset, 16 * 1024 * 1024);
        assert!(tap.push(b"overflow").is_none());
        let cancelled = a.cancelled.clone();
        drop(a);
        assert!(tap.push(b"late").is_none());
        assert!(cancelled.load(Ordering::Acquire));
    }

    #[tokio::test]
    async fn partial_fragmented_aac_reports_before_the_tail_arrives() {
        use base64::{engine::general_purpose::STANDARD, Engine};
        // FFmpeg 合成 13 秒 8 kHz 单声道 1 kHz 正弦，AAC 分片 MP4，每片约 1 秒。
        let compressed = STANDARD.decode(concat!(
            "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",
        )).unwrap();
        let mut bytes = vec![];
        flate2::read::ZlibDecoder::new(&compressed[..])
            .read_to_end(&mut bytes)
            .unwrap();
        let split = 11011;
        for interrupted in [true, false] {
            let mut a = Analysis::new("token".into(), "key".into());
            let mut tap = tap(&a, 0, bytes.len() as u64);
            let started = Instant::now();
            tap.push(&bytes[..split]).unwrap();
            let mut updates =
                start_decoder(Arc::default(), a.blocks.take(), None, a.cancelled.clone());
            let first = next_reading(&mut updates, &a.cancelled, Phase::Next, |_| {
                panic!("临时值不能保存")
            })
            .await
            .unwrap()
            .unwrap();
            eprintln!(
                "AAC prefix {split}/{} bytes: {first:?}, {:?}",
                bytes.len(),
                started.elapsed()
            );
            assert!(!first.complete && first.lufs.is_finite());
            if interrupted {
                drop(a);
                assert!(updates.recv().await.is_none());
                continue;
            }
            tap.push(&bytes[split..]).unwrap();
            let second = next_reading(&mut updates, &a.cancelled, Phase::Next, |_| {
                panic!("临时值不能保存")
            })
            .await
            .unwrap()
            .unwrap();
            assert!(!second.complete);
            let mut saved = vec![];
            let last = next_reading(&mut updates, &a.cancelled, Phase::Next, |lufs| {
                saved.push(lufs);
                Ok(())
            })
            .await
            .unwrap()
            .unwrap();
            assert!(last.complete && (last.lufs - first.lufs).abs() < 0.5);
            assert_eq!(saved, [last.lufs]);
            assert!(updates.recv().await.is_none());
        }
    }

    #[tokio::test]
    async fn ended_skips_estimates_and_cancel_discards_an_already_queued_final() {
        for cancelled in [false, true] {
            let (tx, mut updates) = tokio::sync::mpsc::unbounded_channel();
            tx.send(Ok(Reading {
                lufs: -8.0,
                complete: false,
            }))
            .unwrap();
            tx.send(Ok(Reading {
                lufs: -9.0,
                complete: true,
            }))
            .unwrap();
            drop(tx);
            let mut saved = None;
            let result = next_reading(
                &mut updates,
                &AtomicBool::new(cancelled),
                Phase::Ended,
                |lufs| {
                    saved = Some(lufs);
                    Ok(())
                },
            )
            .await
            .unwrap();
            assert_eq!(saved, (!cancelled).then_some(-9.0));
            assert_eq!(result.map(|r| r.lufs), saved);
        }
    }

    #[test]
    fn lufs_gain_matches_shared_fixture() {
        let cases: Vec<serde_json::Value> =
            serde_json::from_str(include_str!("../../tests/fixtures/lufs-gain.json")).unwrap();
        for case in cases {
            let lufs = match &case["lufs"] {
                serde_json::Value::Null => None,
                serde_json::Value::String(value) => Some(match value.as_str() {
                    "NaN" => f64::NAN,
                    "Infinity" => f64::INFINITY,
                    "-Infinity" => f64::NEG_INFINITY,
                    other => panic!("unknown LUFS fixture value: {other}"),
                }),
                value => Some(value.as_f64().unwrap()),
            };
            assert!(
                (lufs_to_gain(lufs) - case["gain"].as_f64().unwrap()).abs() < 1e-12,
                "{case}"
            );
        }
    }

    #[test]
    fn proxy_tokens_match_shared_fixture() {
        let cases: Vec<serde_json::Value> =
            serde_json::from_str(include_str!("../../tests/fixtures/proxy-token.json")).unwrap();
        for case in cases {
            assert_eq!(
                proxy_token(
                    case["url"].as_str().unwrap(),
                    case["base"].as_str().unwrap()
                )
                .ok(),
                case["token"].as_str(),
                "{case}"
            );
        }
    }

    #[test]
    fn concurrent_analysis_skips_download_and_releases_after_error() {
        let busy = Arc::new(AtomicBool::new(false));
        tauri::async_runtime::block_on(async {
            let result = analyze_exclusively(busy.clone(), |_guard| async {
                let second = analyze_exclusively(busy.clone(), |_| {
                    panic!("第二个请求不得启动下载");
                    #[allow(unreachable_code)]
                    async {
                        Ok(None)
                    }
                })
                .await;
                assert_eq!(second, Ok(None));
                Err("模拟分析失败".to_owned())
            })
            .await;
            assert!(result.is_err());
            assert!(!busy.load(Ordering::Acquire));
            assert_eq!(
                analyze_exclusively(busy.clone(), |_| async { Ok(Some(-10.0)) }).await,
                Ok(Some(-10.0))
            );
            assert!(!busy.load(Ordering::Acquire));
        });
    }

    #[test]
    fn analysis_slot_remains_busy_until_worker_guard_drops() {
        let busy = Arc::new(AtomicBool::new(false));
        let mut worker_guard = None;
        tauri::async_runtime::block_on(async {
            assert_eq!(
                analyze_exclusively(busy.clone(), |guard| {
                    worker_guard = Some(guard);
                    async { Ok(None) }
                })
                .await,
                Ok(None)
            );
        });
        assert!(busy.load(Ordering::Acquire));
        drop(worker_guard);
        assert!(!busy.load(Ordering::Acquire));
    }

    fn sine(amplitude: f64) -> Vec<f32> {
        (0..RATE * 3)
            .map(|n| (amplitude * (TAU * 1_000.0 * n as f64 / RATE as f64).sin()) as f32)
            .collect()
    }

    #[test]
    fn local_media_source_reads_synthetic_sine_file() {
        let path = std::env::temp_dir().join(format!(
            "bili-music-loudness-{}-{}.pcm",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        let samples = sine(0.1);
        let bytes: Vec<u8> = samples
            .iter()
            .flat_map(|sample| sample.to_le_bytes())
            .collect();
        std::fs::write(&path, &bytes).unwrap();

        let mut source = local_audio_source(&path).unwrap();
        let mut first_sample = [0; 4];
        source.read_exact(&mut first_sample).unwrap();
        assert_eq!(first_sample, samples[0].to_le_bytes());
        source.seek(SeekFrom::Start(4)).unwrap();
        source.read_exact(&mut first_sample).unwrap();
        assert_eq!(first_sample, samples[1].to_le_bytes());
        drop(source);
        std::fs::remove_file(path).unwrap();
    }

    fn measured(samples: &[f32]) -> f64 {
        analyze(1, RATE, [samples])
            .unwrap()
            .expect("测试正弦应可测量")
            .integrated_lufs
    }

    fn assert_gain(lufs: Option<f64>, expected: f64) {
        let gain = lufs_to_gain(lufs);
        assert!((10.0_f64.powf(MIN_GAIN_DB / 20.0)..=1.0).contains(&gain));
        if expected == 1.0 {
            assert_eq!(gain, 1.0);
        } else {
            assert!((gain - expected).abs() < 1e-12, "gain={gain}");
        }
    }

    #[test]
    fn gain_at_target_is_unity() {
        assert_gain(Some(TARGET_LUFS), 1.0);
    }

    #[test]
    fn gain_attenuates_louder_audio() {
        assert_gain(Some(-12.0), 10.0_f64.powf(-2.0 / 20.0));
    }

    #[test]
    fn gain_does_not_amplify_quieter_audio() {
        assert_gain(Some(-30.0), 1.0);
    }

    #[test]
    fn gain_clamps_at_floor() {
        for lufs in [TARGET_LUFS - MIN_GAIN_DB, 100.0, f64::MAX] {
            assert_gain(Some(lufs), 10.0_f64.powf(MIN_GAIN_DB / 20.0));
        }
    }

    #[test]
    fn gain_unmeasurable_is_unity() {
        for lufs in [
            None,
            Some(f64::NAN),
            Some(f64::INFINITY),
            Some(f64::NEG_INFINITY),
        ] {
            assert_gain(lufs, 1.0);
        }
    }

    #[test]
    fn gain_stays_in_bounds() {
        let floor = 10.0_f64.powf(MIN_GAIN_DB / 20.0);
        for step in -2_000..=2_000 {
            assert!((floor..=1.0).contains(&lufs_to_gain(Some(step as f64 / 10.0))));
        }
        assert_gain(Some(-f64::MAX), 1.0);
    }

    #[test]
    fn silence_is_unmeasurable() {
        assert_eq!(
            analyze(1, RATE, [vec![0.0; RATE as usize].as_slice()]),
            Ok(None)
        );
    }

    #[test]
    fn below_absolute_gate_is_unmeasurable() {
        assert_eq!(analyze(1, RATE, [sine(1e-6).as_slice()]), Ok(None));
    }

    #[test]
    fn empty_and_short_audio_are_unmeasurable() {
        assert_eq!(analyze(1, RATE, std::iter::empty()), Ok(None));
        assert_eq!(analyze(1, RATE, [&[][..]]), Ok(None));
        assert_eq!(analyze(1, RATE, [&sine(0.1)[..100]]), Ok(None));
    }

    #[test]
    fn sine_matches_expected_lufs() {
        // ITU-R BS.1770 参考条件：997 Hz、峰值 0.5、单声道，-9.03 LUFS。
        // 这是规范参考值而非自行推算值；容差 ±0.5 LU。
        let samples: Vec<f32> = (0..RATE * 3)
            .map(|n| (0.5 * (TAU * 997.0 * n as f64 / RATE as f64).sin()) as f32)
            .collect();
        let lufs = measured(&samples);
        assert!((lufs - (-9.03)).abs() <= 0.5, "lufs={lufs}");
    }

    #[test]
    fn halving_amplitude_lowers_lufs_by_six() {
        let difference = measured(&sine(0.05)) - measured(&sine(0.1));
        // 能量变成 1/4，因此 10*log10(1/4)=20*log10(1/2)≈-6.0206 LU。
        assert!((difference - 20.0_f64 * 0.5_f64.log10()).abs() <= 0.5);
    }

    #[test]
    fn batched_and_single_pass_match() {
        // 双声道交错，右声道静音：也验证声道数与帧排列被正确解释。
        let mono = sine(0.1);
        let stereo: Vec<f32> = mono.iter().flat_map(|&sample| [sample, 0.0]).collect();
        let whole = analyze(2, RATE, [stereo.as_slice()]).unwrap().unwrap();
        for frames in [1, 137, 1_024, 7_777] {
            let batched = analyze(2, RATE, stereo.chunks(frames * 2))
                .unwrap()
                .unwrap();
            assert!((whole.integrated_lufs - batched.integrated_lufs).abs() < 1e-9);
        }
        assert!((whole.integrated_lufs - measured(&mono)).abs() < 1e-9);
    }

    #[test]
    fn invalid_inputs_return_errors() {
        for (channels, rate) in [(0, RATE), (1, 0), (u32::MAX, RATE), (1, u32::MAX)] {
            assert!(analyze(channels, rate, std::iter::empty()).is_err());
        }
        assert!(analyze(2, RATE, [&[0.1][..]]).is_err());
        for sample in [f32::NAN, f32::INFINITY, f32::NEG_INFINITY] {
            assert!(analyze(1, RATE, [&[sample][..]]).is_err());
        }
    }

    #[test]
    fn proxy_url_is_restricted_to_current_origin_and_token() {
        let base = "http://127.0.0.1:10857";
        let token = "0123456789abcdef0123456789abcdef";
        assert_eq!(
            proxy_token(&format!("{base}/audio/{token}"), base),
            Ok(token)
        );
        for url in [
            format!("http://127.0.0.1:10858/audio/{token}"),
            format!("https://127.0.0.1:10857/audio/{token}"),
            format!("http://localhost:10857/audio/{token}"),
            format!("https://example.com/audio/{token}"),
            format!("{base}/audio/{token}?extra=1"),
            format!("{base}/audio/{token}#fragment"),
            format!("{base}/audio/../{token}"),
            format!("{base}/audio/short"),
        ] {
            assert!(proxy_token(&url, base).is_err(), "{url}");
        }
    }

    #[test]
    fn only_full_or_valid_partial_http_responses_feed_the_tap() {
        use crate::proxy::analysis_range;
        for code in [200, 206, 301, 400, 401, 403, 404, 410, 416, 500, 502] {
            let status = reqwest::StatusCode::from_u16(code).unwrap();
            let range = (code == 206).then_some("bytes 0-999/1000");
            assert_eq!(
                analysis_range(status, Some("bytes=0-"), range, Some(1000)).is_some(),
                matches!(code, 200 | 206)
            );
        }
    }

    #[test]
    fn range_response_must_match_requested_position_and_length() {
        let parse = |range| {
            crate::proxy::analysis_range(
                reqwest::StatusCode::PARTIAL_CONTENT,
                Some("bytes=100-"),
                range,
                Some(900),
            )
        };
        assert_eq!(parse(Some("bytes 100-999/1000")), Some((100, 1000, 1000)));
        for range in [
            None,
            Some("bytes 0-999/1000"),
            Some("bytes 100-99/1000"),
            Some("bytes 100-1000/1000"),
            Some("bytes 100-998/1000"),
            Some("bytes */1000"),
            Some("bytes 100-18446744073709551615/1000"),
        ] {
            assert!(parse(range).is_none(), "{range:?}");
        }
        // 总长度还需与已接收的前缀相同。
        let mut a = Analysis::new("token".into(), "key".into());
        tap(&a, 0, 1000).push(&[1; 100]).unwrap();
        tap(&a, 100, 2000).push(&[2; 900]).unwrap();
        tap(&a, 100, 1000).push(&[3; 900]).unwrap();
        let mut source = Prefix::new(a.blocks.take().unwrap(), Arc::default());
        let mut bytes = vec![];
        source.read_to_end(&mut bytes).unwrap();
        assert_eq!(&bytes[100..], &[3; 900]);
    }

    #[test]
    fn seek_offsets_are_checked_without_network() {
        let range = |request, response| {
            crate::proxy::analysis_range(
                reqwest::StatusCode::PARTIAL_CONTENT,
                Some(request),
                Some(response),
                None,
            )
        };
        assert_eq!(range("bytes=50-", "bytes 50-99/100"), Some((50, 100, 100)));
        assert_eq!(range("bytes=5-9", "bytes 5-9/100"), Some((5, 10, 100)));
        assert_eq!(range("bytes=-1", "bytes 99-99/100"), Some((99, 100, 100)));
        assert!(range("bytes=-1", "bytes 99-99/*").is_none());
        assert!(range("bytes=-0", "bytes 0-99/100").is_none());
        assert!(range("bytes=100-", "bytes 100-100/100").is_none());
        assert!(range("bytes=18446744073709551616-", "bytes 0-1/100").is_none());
        assert!(range("bytes=5-9", "bytes 5-10/100").is_none());
        let a = Analysis::new("token".into(), "key".into());
        assert!(tap(&a, u64::MAX - 1, u64::MAX).push(b"xx").is_none());
    }

    #[tokio::test]
    async fn disconnected_tap_still_forwards_every_byte() {
        let a = Analysis::new("token".into(), "key".into());
        let data = vec![42; 96 * 1024];
        let body = crate::proxy::tapped_body(
            axum::body::Body::from(data.clone()),
            tap(&a, 0, data.len() as u64),
        );
        drop(a);
        assert_eq!(axum::body::to_bytes(body, data.len()).await.unwrap(), data);
    }

    #[test]
    fn expired_deadline_stops_work() {
        assert_eq!(
            remaining(Instant::now()).unwrap_err().kind(),
            io::ErrorKind::TimedOut
        );
        assert!(remaining(Instant::now() + ANALYSIS_TIMEOUT).is_ok());
    }

    #[test]
    fn energy_history_hour_size_estimate() {
        let blocks = 1 + (3_600_000 - 400) / 100;
        assert_eq!(blocks * std::mem::size_of::<f64>(), 287_976);
        // ebur128 Queue 初始容量 5000；测量当前平台 VecDeque 的扩容开销。
        let mut history = std::collections::VecDeque::<f64>::with_capacity(5_000);
        for _ in 0..blocks {
            history.push_back(1.0);
        }
        let bytes = history.capacity() * std::mem::size_of::<f64>()
            + std::mem::size_of_val(&history)
            + std::mem::size_of::<usize>();
        assert!(bytes < 1_048_576);
        eprintln!(
            "[loudness-memory] blocks={blocks} capacity={} queue_bytes={bytes}",
            history.capacity()
        );
    }

    #[test]
    fn pcm_formats_are_normalized_and_interleaved() {
        use symphonia::core::audio::{layouts::CHANNEL_LAYOUT_STEREO, AudioBuffer, AudioSpec};
        let spec = AudioSpec::new(RATE, CHANNEL_LAYOUT_STEREO);
        let mut samples = Vec::new();
        let mut s16 = AudioBuffer::<i16>::new(spec.clone(), 2);
        s16.render(Some(2), &[i16::MIN, 16_384]);
        copy_pcm(GenericAudioBufferRef::S16(&s16), &mut samples).unwrap();
        assert_eq!(samples, [-1.0, 0.5, -1.0, 0.5]);
        let mut s32 = AudioBuffer::<i32>::new(spec.clone(), 1);
        s32.render(Some(1), &[i32::MIN, 1_073_741_824]);
        copy_pcm(GenericAudioBufferRef::S32(&s32), &mut samples).unwrap();
        assert_eq!(samples, [-1.0, 0.5]);
        let mut floats = AudioBuffer::<f32>::new(spec.clone(), 1);
        floats.render(Some(1), &[-0.25, 0.75]);
        copy_pcm(GenericAudioBufferRef::F32(&floats), &mut samples).unwrap();
        assert_eq!(samples, [-0.25, 0.75]);
        let mut overshoot = AudioBuffer::<f64>::new(spec, 1);
        overshoot.render(Some(1), &[-1.5, 1.5]);
        copy_pcm(GenericAudioBufferRef::F64(&overshoot), &mut samples).unwrap();
        assert_eq!(samples, [-1.0, 1.0]);
    }

    #[test]
    fn non_finite_decoded_pcm_is_rejected() {
        use symphonia::core::audio::{layouts::CHANNEL_LAYOUT_MONO, AudioBuffer, AudioSpec};
        for sample in [f32::NAN, f32::INFINITY, f32::NEG_INFINITY] {
            let mut buffer = AudioBuffer::<f32>::new(AudioSpec::new(RATE, CHANNEL_LAYOUT_MONO), 1);
            buffer.render(Some(1), &[sample]);
            assert!(copy_pcm(GenericAudioBufferRef::F32(&buffer), &mut Vec::new()).is_err());
        }
    }
}
