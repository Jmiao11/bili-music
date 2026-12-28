# 主页新版本提示

启动时通过 Rust 匿名访问 `https://api.github.com/repos/Jmiao11/bili-music/releases/latest` 一次，前端 fire-and-forget 发起，不等待网络完成来显示主窗口、读取推荐或播放。自动检查失败只记日志，下次启动重试。没有新版时，6 小时内再次启动跳过检查。「设置 → 关于」的手动检查始终请求最新结果，原位显示版本、失败或下载入口。手动检查开始后，忽略之前启动的自动检查结果，直到手动请求结束才重新启用按钮。

## 判断与跳转

- 当前版本取 Tauri `package_info().version`，随 `tauri.conf.json` 打包；按数字比较主/次/补丁版本，支持同数字版本从预发布升级到正式版。
- 发布版本遵循仓库 `vMAJOR.MINOR.PATCH` 标签规范，忽略草稿、预发布、无效标签及相同/更低版本。
- 必须有当前平台 `state=uploaded` 且 `size>0` 的产物：`Bili-Music-v{version}-windows-x64.zip`、`...-macos-arm64.dmg`、`...-macos-x64.dmg`。安卓匹配 `...-android-arm64.apk` 或 `...-android-x64.apk`，也接受通用包 `...-android.apk`。arm64 另接受默认构建文件名 `app-release.apk`。无对应产物的平台不提示；源码压缩包不算可用构建。
- 检测客户端独立于 B站客户端，连接超时 4 秒、总超时 8 秒，不传 cookie、登录态或令牌，不跟随 API 重定向。404 视为无正式发布，其他非 200 状态、无效 JSON 或请求错误返回日志错误。
- `installable` 为 false 时，点击更新调用无 URL 参数的 `open_update_download`，复用系统浏览器助手打开固定 `https://github.com/Jmiao11/bili-music/releases/latest`。不读取版本检查响应中的外链。
- 打开过程中防止重复点击，系统跳转助手返回错误时原位提供重试。安卓由系统处理打开网页的请求，电脑沿用原有子进程。跳转成功只代表系统接收了请求。

## Windows 安装与升级

发布时先用 `tauri build --no-bundle` 把单个 `bili-music.exe` 放入免安装 ZIP，再构建 `Bili-Music-v{version}-windows-x64-setup.exe`。NSIS 使用简体中文，仅为当前用户安装，缺少 WebView2 时下载引导程序。运行时以 `bundle_type()` 的 `Nsis` 标记识别安装版。两版[共用资料](../storage.md#windows-安装版与免安装版)，新版提示仍检查 ZIP。

只有 Windows NSIS 安装版且合并配置中的 `plugins.updater.pubkey` 非空，才注册更新插件并返回 `installable: true`。用户确认下载后，插件读取 `latest.json`，只下载与页面版本一致的新版。连接超时 5 秒，读取超时 15 秒。一次只下载一份，进度每 100 毫秒最多报告一次，最后一块可立即报告。取消会丢弃下载内容。验签通过后仍须用户确认安装，再走[桌面退出流程](../backend-architecture.md#桌面托盘与退出)，安装完成自动重启。失败可重试或打开下载页。

发布工作流从仓库变量 `TAURI_UPDATER_PUBKEY` 和密钥 `TAURI_SIGNING_PRIVATE_KEY` 读取签名配置，密码 `TAURI_SIGNING_PRIVATE_KEY_PASSWORD` 可选。公私钥都缺时只发普通安装包和 ZIP，缺一项时报错停止。两者齐全时仅为安装版合并公钥、`createUpdaterArtifacts` 和 `https://github.com/Jmiao11/bili-music/releases/latest/download/latest.json`。先上传 ZIP 和安装包，成功后再上传带版本、下载地址和签名的清单。

从 v1.1.0 升级时，请先退出旧版。它不识别[资料目录锁](../storage.md#全局锁与令牌)。Windows 正式版启动时检测到未标记的同名进程会提示并默认退出，仅当确认对方使用不同资料时才可继续。旧版改名或在新版之后启动时无法检测。

替换程序前请等待[桌面退出流程](../backend-architecture.md#桌面托盘与退出)完成。Windows 缩到托盘时程序仍在运行，可右键单击托盘图标选择「退出」。

实现入口与测试见[改功能指南](../where-to-change.md)的主页版本更新提示行。
