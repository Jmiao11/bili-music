use base64::engine::general_purpose::STANDARD;
use base64::Engine;
use image::ImageDecoder;
#[cfg(not(target_os = "android"))]
use image::{codecs::jpeg::JpegEncoder, imageops::FilterType, ImageReader};
use serde::Serialize;
use std::fs;
use std::path::{Path, PathBuf};

const MAX_SOURCE_BYTES: u64 = 50 * 1024 * 1024;
#[cfg(not(target_os = "android"))]
const MAX_IMAGE_EDGE: u32 = 2560;
#[cfg(any(target_os = "android", test))]
const ANDROID_EDGE: u32 = 1920;
const JPEG_QUALITY: u8 = 86;
#[cfg(not(target_os = "android"))]
const BACKGROUND_FILE_STEM: &str = "background";

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BackgroundImage {
    path: String,
    display_name: String,
    data_url: String,
    width: u32,
    height: u32,
}

#[tauri::command]
pub async fn choose_background_image() -> Result<Option<BackgroundImage>, String> {
    #[cfg(target_os = "android")]
    return crate::mobile::android::open_document("image/*", MAX_SOURCE_BYTES, |path, name| {
        let target = background_store_dir()?.join("background.img");
        let jpeg = crate::mobile::android::process_wallpaper(path, ANDROID_EDGE, JPEG_QUALITY)?;
        let mut image = android_image(&target, &jpeg)?;
        let guard = crate::storage::lock_storage()?;
        fs::create_dir_all(background_store_dir()?).map_err(|_| "无法创建背景图片目录")?;
        crate::storage::write_bytes_atomic(&guard, &target, &jpeg)
            .map_err(|_| "无法保存背景图片")?;
        image.display_name = name;
        Ok(image)
    })
    .await;

    #[cfg(not(target_os = "android"))]
    {
        #[cfg(desktop)]
        let path = tauri::async_runtime::spawn_blocking(|| {
            rfd::FileDialog::new()
                .set_title("选择背景图片")
                .add_filter("图片", &["jpg", "jpeg", "png", "webp", "bmp"])
                .pick_file()
        })
        .await
        .map_err(|error| format!("背景选择器启动失败：{error}"))?;
        #[cfg(mobile)]
        let path: Option<PathBuf> = None;

        match path {
            Some(path) => tauri::async_runtime::spawn_blocking(move || save_background(&path))
                .await
                .map_err(|error| format!("背景处理任务失败：{error}"))?
                .map(Some),
            None => Ok(None),
        }
    }
}

#[cfg(not(target_os = "android"))]
fn save_background(path: &Path) -> Result<BackgroundImage, String> {
    let mut image = prepare_background(path)?;
    let storage_guard = crate::storage::lock_storage()?;
    let internal = store_background_copy(&storage_guard, path)?;
    image.path = internal.to_string_lossy().into_owned();
    Ok(image)
}

#[tauri::command]
pub async fn load_background_image(path: String) -> Result<BackgroundImage, String> {
    #[cfg(target_os = "android")]
    if Path::new(&path) != background_store_dir()?.join("background.img") {
        return Err("无效的背景图片路径".to_owned());
    }
    load_background_path(PathBuf::from(path)).await
}

async fn load_background_path(path: PathBuf) -> Result<BackgroundImage, String> {
    tauri::async_runtime::spawn_blocking(move || prepare_background(&path))
        .await
        .map_err(|error| format!("背景处理任务失败：{error}"))?
}

#[cfg(not(target_os = "android"))]
pub(crate) fn decode_background(path: &Path, bytes: &[u8]) -> Result<image::DynamicImage, String> {
    let mut reader = ImageReader::new(std::io::Cursor::new(bytes));
    if let Ok(format) = image::ImageFormat::from_path(path) {
        reader.set_format(format);
    }
    let reader = reader
        .with_guessed_format()
        .map_err(|error| format!("无法识别背景图片格式：{error}"))?;
    let failure = |error| format!("背景图片解码失败：{error}");
    let mut decoder = reader.into_decoder().map_err(failure)?;
    let orientation = decoder.orientation().map_err(failure)?;
    let mut limits = image::Limits::default();
    limits.reserve(decoder.total_bytes()).map_err(failure)?;
    decoder.set_limits(limits).map_err(failure)?;
    let mut image = image::DynamicImage::from_decoder(decoder).map_err(failure)?;
    image.apply_orientation(orientation);
    Ok(image)
}

fn prepare_background(path: &Path) -> Result<BackgroundImage, String> {
    let bytes = {
        let guard = crate::storage::lock_storage()?;
        read_background_snapshot(&guard, path)?
    };
    #[cfg(target_os = "android")]
    return load_android(path, bytes, decode_android);
    #[cfg(not(target_os = "android"))]
    prepare_desktop(path, bytes)
}

#[cfg(target_os = "android")]
pub(crate) fn decode_android(bytes: &[u8]) -> Result<Vec<u8>, String> {
    crate::mobile::android::decode_wallpaper(bytes, ANDROID_EDGE, JPEG_QUALITY)
}

#[cfg(any(target_os = "android", test))]
fn android_image(path: &Path, bytes: &[u8]) -> Result<BackgroundImage, String> {
    let invalid = "背景图格式不正确或已损坏，请重新选择";
    if !bytes.ends_with(&[0xff, 0xd9]) {
        return Err(invalid.into());
    }
    let mut decoder =
        image::codecs::jpeg::JpegDecoder::new(std::io::Cursor::new(bytes)).map_err(|_| invalid)?;
    let (width, height) = decoder.dimensions();
    if width.max(height) > ANDROID_EDGE
        || decoder.orientation().map_err(|_| invalid)? != image::metadata::Orientation::NoTransforms
    {
        return Err(invalid.into());
    }
    Ok(background_image(path, bytes, width, height))
}

#[cfg(any(target_os = "android", test))]
fn load_android(
    path: &Path,
    bytes: Vec<u8>,
    decode: impl FnOnce(&[u8]) -> Result<Vec<u8>, String>,
) -> Result<BackgroundImage, String> {
    if let Ok(image) = android_image(path, &bytes) {
        return Ok(image);
    }
    let jpeg = decode(&bytes)?;
    let image = android_image(path, &jpeg)?;
    // 解码期间可能已经选了另一张图。
    let guard = crate::storage::lock_storage()?;
    if read_background_snapshot(&guard, path)? == bytes {
        crate::storage::write_bytes_atomic(&guard, path, &jpeg).map_err(|_| "无法更新背景图片")?;
    }
    Ok(image)
}

#[cfg(not(target_os = "android"))]
fn prepare_desktop(path: &Path, bytes: Vec<u8>) -> Result<BackgroundImage, String> {
    let image = decode_background(path, &bytes)?;
    drop(bytes);
    let image = if image.width() > MAX_IMAGE_EDGE || image.height() > MAX_IMAGE_EDGE {
        image.resize(MAX_IMAGE_EDGE, MAX_IMAGE_EDGE, FilterType::Triangle)
    } else {
        image
    };
    let rgb = image.into_rgb8();
    let (width, height) = rgb.dimensions();
    let mut encoded = Vec::new();
    JpegEncoder::new_with_quality(&mut encoded, JPEG_QUALITY)
        .encode(&rgb, width, height, image::ExtendedColorType::Rgb8)
        .map_err(|error| format!("背景图片压缩失败：{error}"))?;

    Ok(background_image(path, &encoded, width, height))
}

fn background_image(path: &Path, encoded: &[u8], width: u32, height: u32) -> BackgroundImage {
    let display_name = path
        .file_name()
        .and_then(|name| name.to_str())
        .unwrap_or("自定义背景")
        .to_owned();
    BackgroundImage {
        path: path.to_string_lossy().into_owned(),
        display_name,
        data_url: format!("data:image/jpeg;base64,{}", STANDARD.encode(encoded)),
        width,
        height,
    }
}

fn read_background_snapshot(
    guard: &crate::storage::StorageGuard,
    path: &Path,
) -> Result<Vec<u8>, String> {
    if !path.is_file() {
        return Err("背景图片不存在或已被移动。".to_owned());
    }
    let metadata = fs::metadata(path).map_err(|error| format!("无法读取背景图片：{error}"))?;
    if metadata.len() > MAX_SOURCE_BYTES {
        return Err("背景图片超过 50 MB，请选择尺寸更合适的图片。".to_owned());
    }
    crate::storage::read(guard, path).map_err(|error| format!("无法打开背景图片：{error}"))
}

#[cfg(not(target_os = "android"))]
fn store_background_copy(
    guard: &crate::storage::StorageGuard,
    source: &Path,
) -> Result<PathBuf, String> {
    let dir = background_store_dir()?;
    fs::create_dir_all(&dir)
        .map_err(|error| format!("无法创建背景图片目录 {}：{error}", dir.display()))?;
    let ext = source
        .extension()
        .and_then(|ext| ext.to_str())
        .map(|ext| ext.to_ascii_lowercase())
        .filter(|ext| !ext.is_empty())
        .unwrap_or_else(|| "img".to_owned());
    let internal = dir.join(BACKGROUND_FILE_STEM).with_extension(ext);
    // 来源可能就是现有副本；先复制完成，再删除旧副本。
    let tmp = crate::library::atomic_temp_path(&internal);
    let stored = crate::storage::copy(guard, source, &tmp)
        .map_err(|error| {
            format!(
                "无法保存背景图片副本 {} 到 {}：{error}",
                source.display(),
                internal.display()
            )
        })
        .and_then(|_| remove_existing_background_copies(guard, &dir))
        .and_then(|()| {
            crate::storage::rename(guard, &tmp, &internal)
                .map_err(|error| format!("无法保存背景图片副本 {}：{error}", internal.display()))
        });
    if let Err(error) = stored {
        let _ = crate::storage::remove_file(guard, &tmp);
        return Err(error);
    }
    Ok(internal)
}

#[cfg(not(target_os = "android"))]
fn remove_existing_background_copies(
    guard: &crate::storage::StorageGuard,
    dir: &Path,
) -> Result<(), String> {
    for entry in fs::read_dir(dir)
        .map_err(|error| format!("无法读取背景图片目录 {}：{error}", dir.display()))?
    {
        let path = entry
            .map_err(|error| format!("无法读取背景图片目录项：{error}"))?
            .path();
        if path.is_file()
            && path
                .file_stem()
                .and_then(|stem| stem.to_str())
                .is_some_and(|stem| stem == BACKGROUND_FILE_STEM)
        {
            crate::storage::remove_file(guard, &path)
                .map_err(|error| format!("无法删除旧背景图片副本 {}：{error}", path.display()))?;
        }
    }
    Ok(())
}

fn background_store_dir() -> Result<PathBuf, String> {
    crate::library::library_root()
}

#[cfg(test)]
mod tests {
    use super::{MAX_IMAGE_EDGE, MAX_SOURCE_BYTES};
    use image::ImageEncoder;

    fn photo(orientation: u8) -> Vec<u8> {
        let mut bytes = Vec::new();
        let mut encoder = super::JpegEncoder::new(&mut bytes);
        let mut exif =
            b"II\x2a\0\x08\0\0\0\x01\0\x12\x01\x03\0\x01\0\0\0\x01\0\0\0\0\0\0\0".to_vec();
        exif[18] = orientation;
        encoder.set_exif_metadata(exif).unwrap();
        let pixels = image::RgbImage::from_fn(32, 16, |x, y| {
            image::Rgb([if x < 16 { 255 } else { 0 }, if y < 8 { 255 } else { 0 }, 0])
        });
        encoder.encode_image(&pixels).unwrap();
        bytes
    }

    #[test]
    fn portrait_photo_rotates_clockwise_before_resize() {
        let rgb = super::decode_background(std::path::Path::new("portrait.jpg"), &photo(6))
            .unwrap()
            .into_rgb8();
        assert_eq!(rgb.dimensions(), (16, 32));
        assert!(rgb[(3, 3)][0] > 240 && rgb[(3, 3)][1] < 15);
        assert!(rgb[(12, 28)][0] < 15 && rgb[(12, 28)][1] > 240);
    }

    #[test]
    fn android_reuses_scaled_jpeg_and_migrates_only_a_matching_snapshot() {
        let root = crate::library::test_support::test_path();
        std::fs::create_dir_all(&root).unwrap();
        crate::storage::set_test_root(root.clone());
        let path = root.join("background.img");
        let jpeg = photo(1);
        let result = super::load_android(&path, jpeg.clone(), |_| panic!("不应重新解码")).unwrap();
        use base64::Engine;
        assert_eq!(
            result.data_url,
            format!("data:image/jpeg;base64,{}", super::STANDARD.encode(&jpeg))
        );
        let old = photo(6);
        std::fs::write(&path, &old).unwrap();
        assert!(super::load_android(&path, old.clone(), |_| Err("解码失败".into())).is_err());
        assert!(super::load_android(&path, old.clone(), |_| Ok(b"broken".to_vec())).is_err());
        assert_eq!(std::fs::read(&path).unwrap(), old);
        super::load_android(&path, old.clone(), |_| Ok(jpeg.clone())).unwrap();
        assert_eq!(std::fs::read(&path).unwrap(), jpeg);
        std::fs::write(&path, b"newer selection").unwrap();
        super::load_android(&path, old, |_| Ok(jpeg)).unwrap();
        assert_eq!(std::fs::read(&path).unwrap(), b"newer selection");
        std::fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn background_root_matches_library_root_without_creating_it() {
        let expected = crate::library::library_root().unwrap();
        let existed = expected.exists();
        assert_eq!(super::background_store_dir().unwrap(), expected);
        assert_eq!(expected.exists(), existed);
    }

    #[test]
    fn choosing_the_stored_background_again_keeps_it() {
        let root = crate::library::test_support::test_path();
        std::fs::create_dir_all(&root).unwrap();
        crate::storage::set_test_root(root.clone());
        let guard = crate::storage::lock_storage().unwrap();
        let stored = root.join("background.png");
        std::fs::write(&stored, b"image").unwrap();
        assert_eq!(
            super::store_background_copy(&guard, &stored).unwrap(),
            stored
        );
        assert_eq!(std::fs::read(&stored).unwrap(), b"image");
        // A source that cannot be copied must not cost the user the current background.
        assert!(super::store_background_copy(&guard, &root.join("gone.jpg")).is_err());
        assert_eq!(std::fs::read(&stored).unwrap(), b"image");

        let other = root.join("other.jpg");
        std::fs::write(&other, b"new").unwrap();
        let replaced = super::store_background_copy(&guard, &other).unwrap();
        assert_eq!(std::fs::read(&replaced).unwrap(), b"new");
        assert!(!stored.exists());
        assert_eq!(std::fs::read_dir(&root).unwrap().count(), 2);
        std::fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn background_limits_remain_bounded_for_webview_use() {
        assert_eq!(MAX_IMAGE_EDGE, 2560);
        assert_eq!(MAX_SOURCE_BYTES, 50 * 1024 * 1024);
    }

    #[test]
    fn background_image_contract_fixture() {
        crate::contract_tests::assert_fixture(
            "background-image",
            &super::BackgroundImage {
                path: "C:/data/background.jpg".into(),
                display_name: "背景".into(),
                data_url: "data:image/jpeg;base64,/9j/".into(),
                width: 1920,
                height: 1080,
            },
        );
    }
}
