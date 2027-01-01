<div align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="design/banner-dark.svg" />
    <img src="design/banner-light.svg" width="100%" alt="Bili Music" />
  </picture>

  <p>基于 B 站内容的第三方音乐播放器，支持 Windows、macOS 和 Android。</p>

  <p>
    <a href="https://github.com/Jmiao11/bili-music/releases/latest"><img src="https://img.shields.io/github/v/release/Jmiao11/bili-music?style=flat-square&label=release" alt="Release" /></a>
    <a href="https://github.com/Jmiao11/bili-music/actions/workflows/ci.yml"><img src="https://img.shields.io/github/actions/workflow/status/Jmiao11/bili-music/ci.yml?branch=master&style=flat-square&label=CI" alt="CI" /></a>
    <a href="https://github.com/Jmiao11/bili-music/releases"><img src="https://img.shields.io/github/downloads/Jmiao11/bili-music/total?style=flat-square" alt="Downloads" /></a>
    <a href="LICENSE"><img src="https://img.shields.io/github/license/Jmiao11/bili-music?style=flat-square" alt="License" /></a>
  </p>

  <p>
    <a href="#截图">截图</a> ·
    <a href="#安装">安装</a> ·
    <a href="#功能">功能</a> ·
    <a href="#常见问题">常见问题</a> ·
    <a href="#开发">开发</a> ·
    <a href="CHANGELOG.md">更新日志</a>
  </p>
</div>

Bili Music 把 B 站的音乐视频当作音频来播放，提供播放队列、歌单、滚动歌词和多设备同步。默认使用游客身份，不登录也能搜索和播放公开内容。

> [!NOTE]
> 这是非官方项目，与哔哩哔哩没有任何关联。

## 截图

<p align="center">
  <img src="screenshots/hero.webp" width="100%" alt="电脑首页和手机播放页" />
</p>

| 原视频与弹幕 | 双语歌词 |
| :---: | :---: |
| ![播放页，开启原视频和弹幕](screenshots/player.webp) | ![播放页，双语歌词](screenshots/lyrics.webp) |

<p align="center">
  <img src="screenshots/mobile.webp" width="100%" alt="平板横屏播放页、手机播放页和手机资料库" />
</p>

<details>
<summary>四种主题</summary>

<p align="center">
  <img src="screenshots/themes.webp" width="100%" alt="动态、浅色、深色和背景图四种主题" />
</p>

</details>

<sub>截图中的歌曲为演示数据，封面照片来自 Wikimedia Commons。</sub>

## 安装

从 [Releases](https://github.com/Jmiao11/bili-music/releases/latest) 下载：

| 平台 | 文件 |
| --- | --- |
| Windows 安装版 | `Bili-Music-v*-windows-x64-setup.exe` |
| Windows 免安装版 | `Bili-Music-v*-windows-x64.zip` |
| macOS Apple 芯片 | `Bili-Music-v*-macos-arm64.dmg` |
| macOS Intel 芯片 | `Bili-Music-v*-macos-x64.dmg` |
| Android | `Bili-Music-v*-android-arm64.apk` |

系统要求见[平台支持](#平台支持)。从 v1.1.0 升级前，请先导出备份并完全退出旧版。安装版和免安装版共用同一份资料。

macOS 首次打开会被系统拦下，处理方法见[常见问题](#常见问题)。

## 功能

**播放**

- 多 P 视频自动连播，合集可以作为一个条目收藏、加入歌单和整体播放
- 默认自动选最高音质，也可手动选 Hi-Res 无损、杜比或三档 AAC，并显示实际编码和码率。Hi-Res 和杜比需要登录、大会员和视频支持，杜比还要设备支持
- 播放队列支持拖动排序、插播和撤销，重启后恢复上次的队列
- 断网或接口受限时停在当前歌曲，不会连续跳歌
- 响度平衡减少不同歌曲之间的音量差异，可选关闭、标准或较轻
- 听过的歌自动缓存到本机，可以离线播放。上限 2 GB，可以调整或关闭

**歌词**

- 从 QQ 音乐、网易云音乐和 LRCLIB 自动匹配，优先选分句清楚、带逐字时间的版本，同时查询视频字幕。歌名、歌手和版本对得上才采用，拿不准时优先显示可用的字幕
- 用字幕校准歌词时间，也可以手动微调、换歌词或重新搜索
- 中文歌词、字幕和译文默认显示简体，手选繁体字幕可保留繁体。外语歌可同时显示原文和中文，来源提供逐字时间时逐字高亮

**原视频与弹幕**

- 播放页可以显示当前歌曲的原视频，支持选择清晰度、大画面和全屏
- 弹幕只读，可以单独开启，密度、字号、透明度和显示区域可调

**搜索与发现**

- 在音乐分区内搜索，可以按单曲和合集筛选，也可以直接粘贴 BV 号
- 首页包含今日精选、为你推荐、热门榜、新歌和音乐频道
- 可以接入自己的 AI 服务生成推荐，选择服务商后自动填写接口地址，支持 OpenAI 和 Anthropic 格式的接口

**资料库**

- 收藏、歌单和最近播放保存在本地，删除后可以撤销
- 导入 B 站收藏夹，或关联后跟随来源更新
- 通过 WebDAV 在多台设备间同步，也可以导出为 ZIP 备份

**外观**

- 浅色、深色、动态和背景图四种主题，六种强调色
- 动态主题从当前封面取色，切歌时跟着变化
- 背景图可以调节模糊和遮罩，文字深浅按图片亮度自动切换

**桌面版**

- 迷你窗置顶显示当前歌词，可以调整大小
- 全局快捷键可自定义
- Windows 支持系统托盘和任务栏播放控制
- macOS 支持菜单栏图标和标准快捷键，关闭窗口后继续播放

**Android 版**

- 锁屏和后台播放，在通知栏和锁屏上控制
- 断网时保留进度，5 分钟内恢复网络会自动续播
- 手机和平板分别适配，平板横屏时画面和歌词并排显示

**更新**

- Windows 安装版、macOS 和 Android 可以在应用内更新。确认后才下载，下载时照常播放，校验通过并再次确认后才安装
- 安装前先保存播放队列，保存失败时由你决定是否继续

## 平台支持

| | Windows | macOS | Android |
| --- | :---: | :---: | :---: |
| 系统要求 | 10 / 11，x64 | Safari 17 及以上 | 9 及以上，arm64 |
| 系统媒体控制 | ✅ | ✅ | ✅ |
| 全局快捷键、迷你窗 | ✅ | ✅ | — |
| 后台播放 | 缩到托盘 | 关闭窗口后继续 | 锁屏和后台 |
| 应用内更新 | 安装版支持，免安装版跳转下载 | 支持，需放在「应用程序」文件夹 | 支持，由系统确认安装 |
| 登录方式 | 扫码 | 扫码 | B 站登录页 |

v2.0.0 及更早的 macOS 和 Android 版没有应用内更新，需要手动安装一次 v2.1.1。iPhone 和 Linux 目前没有安装包。

## 常见问题

<details>
<summary>macOS 首次打开被拦下，或提示「已损坏」</summary>
<br />

安装包没有做 Apple 公证，首次打开需要手动放行：

1. 把 Bili Music 拖进「应用程序」文件夹，打开一次，看到提示后关掉。
2. 到「系统设置 → 隐私与安全性」，在页面下方点「仍要打开」。

仍提示「已损坏」时，在终端运行下面的命令再打开：

```bash
sudo xattr -r -d com.apple.quarantine "/Applications/Bili Music.app"
```

从 v2.0.0 或更早的版本升级后，系统可能询问一次是否允许访问钥匙串，输入登录密码并选「始终允许」即可，以后更新通常不再询问。拒绝也不会丢失登录信息，可以稍后重试。

</details>

<details>
<summary>有些视频无法播放</summary>
<br />

充电专属、付费、地区限制和已下架的视频无法播放。接口临时受限时请稍后再试。桌面版可以把 [yt-dlp](https://github.com/yt-dlp/yt-dlp) 放在程序旁作为备用。

</details>

<details>
<summary>如何配置 WebDAV 同步</summary>
<br />

桌面版在「设置 → 云同步」，Android 在「我的 → 云同步」，填写地址、用户名和密码，测试连接后保存。服务必须支持 HTTPS。

| 服务 | 地址 | 说明 |
| --- | --- | --- |
| 坚果云 | `https://dav.jianguoyun.com/dav` | 使用注册邮箱，密码在「安全选项 → 第三方应用管理」中生成 |
| Nextcloud | `https://你的域名/remote.php/dav/files/用户名` | 使用 Nextcloud 用户名和对应的 WebDAV 密码 |
| 群晖 NAS | `https://NAS地址:5006` | 在 WebDAV Server 套件中开启 HTTPS |

收藏、歌单和听歌记录会同步。登录信息、API Key 和缓存不会。

</details>

<details>
<summary>数据保存在哪里</summary>
<br />

- Windows：`%APPDATA%\bili-music\`
- macOS：`~/Library/Application Support/bili-music/`
- Android：应用私有目录，卸载时一并删除，请先导出备份

登录信息保存在系统凭据管理器、钥匙串或 Android 的加密存储中，只留在本机。

</details>

## 开发

界面使用 Vue 3 和 TypeScript，后端使用 Rust，通过 Tauri v2 打包。三个平台共用同一套界面和核心逻辑，桌面端由网页播放器配合本地流代理播放，Android 由 Media3 播放。

需要 [Rust](https://www.rust-lang.org/tools/install)、[Node.js](https://nodejs.org/) 22（版本见 `.nvmrc`）和 [Tauri CLI](https://tauri.app/)：

```bash
git clone https://github.com/Jmiao11/bili-music.git
cd bili-music
npm ci
cargo tauri dev      # 开发
cargo tauri build    # 构建，产物在 target/release/
```

| 目录 | 内容 |
| --- | --- |
| `ui/` | 界面 |
| `src-tauri/` | 桌面和 Android 应用、接口、歌词、存储与同步 |
| `playback/` | Android 播放队列与取流 |
| `docs/` | 设计文档 |
| `tests/` | 前端测试 |

Android 构建见[后端架构](docs/backend-architecture.md#安卓)。更多文档：[前端架构](docs/frontend-architecture.md) · [界面规范](docs/ui-spec.md) · [存储规则](docs/storage.md) · [改功能指南](docs/where-to-change.md)

## 参与贡献

问题和建议请提 [Issue](https://github.com/Jmiao11/bili-music/issues)。提交代码前请阅读[贡献指南](CONTRIBUTING.md)。

<table>
  <tr>
    <td align="center" width="180">
      <a href="https://github.com/liyu-1028">
        <img src="https://github.com/liyu-1028.png?size=200" width="110" alt="liyu-1028" /><br />
        <b>@liyu-1028</b>
      </a><br />
      <sub>macOS 平台负责人</sub>
    </td>
    <td>
      <b>没有 @liyu-1028，就没有 Bili Music 的 macOS 版本。</b>从数据目录、原生标题栏到 WKWebView 下的播放兼容，整个 macOS 平台由他一手适配、测试和维护；Windows + macOS 双平台自动构建也由他搭建，项目从此能稳定地同时发布三份安装包。
      <br /><br />
      他的贡献还远不止平台适配：
      <ul>
        <li>🍎 macOS 跨平台支持、原生红绿灯标题栏与全局快捷键</li>
        <li>🔊 修复 macOS 上新投稿无 DASH 音轨、mcdn 节点漂移、octet-stream 被拒绝解码导致的无法播放</li>
        <li>🏗️ Windows + macOS 双平台自动构建与发布流水线</li>
        <li>🤖 AI 推荐支持 OpenAI Responses 与 Anthropic Messages 接口规范（#28），修复推荐重排超时并提供降级（#64）</li>
        <li>🆕 首页新版本提示（#70）</li>
        <li>🪶 迷你窗短歌名遮挡与圆角显示修复（#27）；队列边界提示（#23）；搜索词恢复与加入歌单提示（#14）</li>
        <li>🧰 固定 Node.js 开发版本，统一本地与 CI 环境（#63）</li>
      </ul>
    </td>
  </tr>
  <tr>
    <td align="center" width="180">
      <a href="https://github.com/mosix1918">
        <img src="https://github.com/mosix1918.png?size=200" width="110" alt="mosix1918" /><br />
        <b>@mosix1918</b>
      </a><br />
      <sub>云同步与 Android</sub>
    </td>
    <td>
      <b>WebDAV 云同步和 Android 版的起点都来自 @mosix1918。</b>他在自己的分支上先做出了可用的版本，再带着代码和问题分析提交给上游（#75、#76），2.0 的相关功能在此基础上重新整理和扩展。
      <ul>
        <li>☁️ WebDAV 云同步：按修改时间合并、删除记录传播、坚果云兼容</li>
        <li>📱 Android 移植：网络与证书、系统媒体会话、手机和平板的方向处理</li>
        <li>🔗 歌单保存 B 站收藏夹来源链接</li>
        <li>🔍 排查多端合并时的播放记录覆盖和歌单顺序问题</li>
      </ul>
    </td>
  </tr>
</table>

感谢 [@justasuka](https://github.com/justasuka) 贡献的迷你悬浮播放器（#18）。

<a href="https://github.com/Jmiao11/bili-music/graphs/contributors">
  <img src="https://contrib.rocks/image?repo=Jmiao11/bili-music" alt="贡献者" />
</a>

## 致谢

- [bilibili-API-collect](https://github.com/SocialSisterYi/bilibili-API-collect)：接口整理参考
- QQ 音乐、网易云音乐、[落月 API](https://doc.vkeys.cn/)、[LRCLIB](https://lrclib.net/)：歌词数据
- [Tauri](https://tauri.app/)、[Vue](https://vuejs.org/)、[Symphonia](https://github.com/pdeljanov/Symphonia)、[Media3](https://github.com/androidx/media)、[Lucide](https://lucide.dev/)

## 许可与声明

代码以 [MIT 许可证](LICENSE)开源。许可范围只包括本项目的代码，不包括 B 站的内容、接口和商标。

- 本项目为非官方第三方客户端，出于个人学习与研究目的开发，使用时请遵守 B 站及相关第三方服务的条款。
- 内容版权归原作者所有。本项目不提供音视频下载和导出，本地缓存仅用于播放。
- 如权利人认为存在侵权或合规问题，请通过 Issue 联系，我会及时处理。

第三方依赖中采用非 MIT 许可证的有 [OpenCC 繁简词典](src-tauri/src/lyrics/OPENCC-LICENSE)（Apache-2.0）、Symphonia（MPL-2.0）、Media3（Apache-2.0）、tauri-plugin-global-shortcut（Apache-2.0 或 MIT）和 Lucide（ISC，部分源自 [Feather](https://github.com/feathericons/feather)，MIT）。
