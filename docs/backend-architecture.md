# 后端架构

桌面主窗隐藏启动，前端没有直接显示窗口的权限。`main_window.rs` 的 `main_window_ready` 和 5 秒超时回调共用 `ReadyGate`。窗口显示并获得焦点后，重复的就绪或超时信号不再改变窗口状态。

启动错误写stderr、现有前端诊断（可用时）及startup-errors.log。只写固定启动原因；未知窗口/路径错误详情用ai::safe_error整段脱敏，不读取API Key配置。head不传ErrorEvent或error对象，只记失败标志。日志每次写入覆盖旧记录，消息最多1024字符（UTF-8加时间不超过4128字节）。开发版写在 .local-data/，NSIS 安装版写在[资料目录](storage.md#windows-安装版与免安装版)，其他桌面正式版写在程序旁。startup-errors.* 已忽略。日志写入失败也不阻止watchdog显示窗口，失败详情同样脱敏。

桌面 `run` 安装 panic hook 后立即由 `single_instance.rs` 取得[资料目录锁](storage.md#全局锁与令牌)，再初始化代理、日志、cookie 和资料恢复。重复启动只通知原进程并退出。原进程若尚未完成 `ReadyGate`，由正常启动流程显示窗口。就绪后由 `main_window::wake` 恢复、显示并聚焦主窗，按 `exit_mini_player` 收起小窗。macOS 的重新打开事件也走这条路径。

## 桌面托盘与退出

Windows 托盘和 macOS 菜单栏图标共用 `desktop_shell.rs` 的同一套菜单动作。Windows 托盘左键和「显示主窗口」共用 `main_window::wake`。选择「小窗」时优先聚焦已有小窗。主窗隐藏或最小化时由系统安排新小窗的位置。托盘不可用时拒绝隐藏，关窗直接退出。

`desktop_shell.rs` 拦截主窗 `CloseRequested`。有托盘时先通知页面，3 秒内未收到[页面确认、隐藏或退出命令](contract.md#事件)就开始退出。普通退出先等页面暂停并保存队列（最多 3 秒），再做[退出前补同步](design/sync.md)，最后调用 `app.exit(0)`。安装更新时先补同步，再暂停并确认队列保存。每轮只接收同一编号的确认。最终保存失败或超时且用户未选择「仍要安装」时解除退出状态，保留安装包。

Windows 上 tao 0.35.3 只把 `WM_CLOSE` 转成关窗请求。`WM_QUERYENDSESSION` 交给系统默认处理，`WM_ENDSESSION` 确认结束时直接结束事件循环，注销和关机无需等待页面或同步。

macOS 的差异在 `desktop_shell/macos.rs`：

- 关闭主窗不询问，默认收起并继续播放，Dock 图标保留，点 Dock 走 `wake`。菜单栏图标创建失败不影响关窗。全屏时先退出全屏，收到系统的完成通知再隐藏。未收到通知时每 3 秒检查一次 `NSWindow.styleMask`，退出全屏后才隐藏。15 秒后仍在全屏就放弃本次隐藏。唤醒或退出应用会取消待隐藏操作。
- 应用菜单和菜单栏的退出走 `quit()`。Dock 的退出会发 `terminate:`，而 tao 0.35.3 没有实现 `applicationShouldTerminate:`，由应用在启动时补上：普通退出先取消，改走 `quit()`，重复退出只跳过同步。注销、重启和关机直接放行，不等页面和同步，与 Windows 一致。升级 tao 时要重新核对。
- 菜单栏图标是 `icons/menubar.png`（18pt 的 @2x 模板图），源文件在 `design/menubar.svg`。

`commands/updates/installer.rs` 用 `tauri-plugin-updater`（MIT 或 Apache-2.0）下载并验签，调用 `Exit::install` 完成[桌面更新](design/updates.md#windows-安装与升级)。Windows 启动安装器前隐藏托盘图标，启动失败时恢复图标，窗口仍可操作。重启时若发现同一资料目录的安装标记，最多等 5 秒再按原规则抢锁。

## 运行日志与窗口安全

`diagnostics.rs` 把关键失败（`log_failure!`）、Rust panic 与前端未捕获错误写入数据目录的 `logs/app.log`。单文件上限 512 KiB，写满后轮转为 `app.log.1`，只保留这两个。写入前统一去掉地址、凭据、长令牌和用户主目录，单条最多 600 字符，连续重复只计数。「设置 → 关于 → 导出诊断信息」合并版本、取流方式、搜索请求统计、启动错误和日志，由用户选择保存位置，不上传。

CSP 写在 `tauri.conf.json`，只对正式构建生效，开发页面由 Vite 直接提供。脚本只允许随包文件；图片允许 data URL 与 `hdslb.com`、`biliimg.com`；音频允许 127.0.0.1 任意端口的本地代理。Vue 与 reka-ui 使用内联样式，因此保留 `style-src` 的 `unsafe-inline`，并关闭 Tauri 对该项追加 nonce，否则 nonce 会使 `unsafe-inline` 失效。新增外部图片域名时须同步修改。

应用命令默认对所有窗口开放，`mini_player::restrict_mini_commands` 在统一入口只放行迷你窗自己调用的命令；窗口 API 权限见 `capabilities/mini.json`，大小范围在 `mini_player.rs` 和 `ui/mini/view-model.ts` 各写一份，由测试保证一致。

## 安卓

安卓和电脑用同一个 crate、同一份前端。系统差异只放在三处：

| 位置 | 内容 |
| --- | --- |
| `src-tauri/src/mobile.rs` | 拒绝不支持的命令，接收私有目录。外链、文件选择、状态栏深浅和启动画面交给 Kotlin |
| `src-tauri/gen/android/app/src/main/java/com/bili/music/` | `MainActivity` 管安全区、键盘、屏幕方向、刷新率和启动画面，`SystemPlugin` 供 Rust 调用，`UpdateWebViewActivity` 是 WebView 太旧时的原生提示页，`LoginActivity` 是 B 站登录页，`AccountVault` 分别保存登录凭据与 WebDAV 密码。不写业务 |
| `#[cfg(desktop)]` / `#[cfg(mobile)]` | 桌面钥匙串和文件对话框、全局快捷键、小窗、任务栏、退出前补同步、旧数据迁移和本机音频代理只在电脑上编译或启动 |

- **数据目录**：`MainActivity` 在 Tauri 启动前把 `filesDir` 交给核心库的 `set_user_data_base`，资料在其下的 `bili-music/`，文件格式和电脑相同。不参与系统云备份。
- **播放**：电脑仍是网页播放器加本机代理。安卓由播放服务负责声音，不启动音频代理。仅播放页需要画面时启动[视频代理](design/video.md)，只监听 127.0.0.1。弹幕照常可用，是否出过声以播放服务的状态为准。
- **WebView**：最低 Chromium 113。`AppFactory` 在创建主界面之前检查，太旧就换成提示页，这时 Rust 和网页都不启动。华为等厂商的组件版本号和内核不同，看着偏低时以内核自报的版本为准。
- **开屏**只在主界面进程首次创建且没有恢复状态时播放。`SplashView` 在独立线程用 EGL 和 Choreographer 出帧，不受 WebView 初始化影响，首帧交换后才通知系统撤走启动画面。安卓 12 起在退场回调里起跑，500 毫秒没回调就自行开始；鸿蒙从不回调，画好第一帧就开始。关闭系统动画、恢复界面或 EGL 失败时沿用 `holdSplash`。网页画好立即报告就绪并开洞，不等动作播完，10 秒未就绪也退出，暂停后不重播。上次首页就绪比主体动作快时，下次最多加速 1.3 倍，让灯来得及亮完。
- **开屏封面**：播放服务的 `SplashCoverLoader` 借用通知封面，在缓存目录存一张最大 384 像素的方图和地址，不另发请求。换歌或清空队列时立即作废，所以它总是下次恢复的那首歌。首页就绪时用 `SplashTarget.kt` 核对播放条，还空着或是同一首歌才起飞，400 毫秒内核对不上就淡出。播放状态比首页晚约 0.8 秒到，唱片落进播放条后停在原位，等页面的封面显示出来再撤，最多停 2.2 秒。飞行期间用限时动画遮住页面原图，中断后自动恢复。
- **对外请求**：客户端都用 `http::client_builder()` 创建，不直接用 `reqwest::Client::builder()`。安卓在这里换成系统自带的根证书；默认的校验方式在安卓上没有初始化，直接用会崩溃。
- 安卓通过系统文件选择器读写背景图、资料备份和诊断信息。只访问用户选中的文档，无需存储权限。备份内容和失败恢复见[存储规则](storage.md)。
- [检查更新](design/updates.md#安卓安装与升级)沿用首页提示和「设置 → 关于」。Rust 下载到私有缓存，`UpdateApk` 核对 APK，`SystemPlugin` 处理安装授权，系统安装界面由用户确认。
- **同步**：仅界面进程运行 [WebDAV 同步](design/sync.md)，先归并播放日志。
- **方向与刷新率**：创建 WebView 前按窗口尺寸决定方向，平板跟随系统，手机通常竖屏，播放页全屏时允许旋转。分屏时交给系统，退出分屏再按全屏状态恢复。窗口挂载时请求当前分辨率支持的最高刷新率，最终由系统决定。
- **打包**：`npm run build:android` 出 arm64 包，加 `-- --emulator` 出模拟器包，加 `-- --debuggable` 可以调试，加 `-- --preview` 换成单独的包名，能和正式版装在一起手测。先执行 `npm ci`，安装 Android SDK 37、NDK 和 JDK 17 以上版本，设置 `ANDROID_HOME`、`NDK_HOME` 和 `JAVA_HOME`。按目标运行 `rustup target add aarch64-linux-android` 或 `rustup target add x86_64-linux-android`。
- 每次打包根据 `src-tauri/tauri.conf.json` 的 version 生成 `app/tauri.properties`。versionName 沿用原版本号，versionCode 按主版本 × 1,000,000 + 次版本 × 1,000 + 修订号计算。缺失时 Gradle 会停止构建。
- Cargo 成功后先检查 Kotlin、Gradle、版本和混淆保留规则，再替换动态库。换目录共用缓存时，若提示缺文件，请为当前工作目录设置独立的新空 `CARGO_TARGET_DIR` 后重跑。缺少 `app/proguard-tauri.pro` 时 R8 会移除启动所需的 `getPluginManager`。

### 安卓正式签名

安卓应用 ID 为 `io.github.jmiao11.music`。Kotlin 命名空间、JNI、插件注册和桌面应用标识仍为 `com.bili.music`。

1. 在仓库外保存 PKCS12 密钥库和单独的密码文件，限制为仅本人可读。密钥别名为 `bili-music`，密钥和密钥库用同一个密码。密码文件只写一行密码，使用 UTF-8 无 BOM。妥善备份密钥和密码，后续更新须沿用同一签名。
2. 在已被 Git 忽略的 `src-tauri/gen/android/keystore.properties` 中填入两个绝对路径。Windows 路径请用正斜杠，无需引号。

   ```properties
   storeFile=<仓库外的 PKCS12 密钥库绝对路径>
   passwordFile=<仓库外的密码文件绝对路径>
   ```

3. 运行 `npm run build:android`。Gradle 直接读取文件，密码不经命令行或构建日志。不要把密钥或密码复制进仓库。配置存在但内容无效时构建失败。
4. 从 `src-tauri/gen/android/build/app/outputs/apk/release/` 取出 `Bili-Music-v版本号-android-arm64.apk`，用 Android SDK 的 `apksigner verify --print-certs` 核对证书指纹。正式发布由 [Release 工作流](design/updates.md#发布与更新清单)打包、核对指纹并上传，本机打包只用于测试。

没有 `keystore.properties` 时使用测试签名，构建会显示警告，文件名以 `-TEST-SIGNED.apk` 结尾，不能发布。测试签名和正式签名不能互相覆盖安装，切换前先导出资料。

### 安卓播放服务

`PlaybackService` 在独立进程 `:playback`，加载同一个动态库，但不启动 Tauri。锁屏、回桌面或界面被系统回收时照常播放。从最近任务划掉应用时，Media3 通过 dismiss 指令保留曲目和分 P、清零位置、停止服务并收起通知。系统回收不触发此指令，恢复时保留服务快照中的位置。

| 位置 | 负责什么 |
| --- | --- |
| `playback/`（crate `bili-playback`） | 队列规则、分 P 选择、状态机、音质选择和取流、播放进程自己的文件。不依赖安卓、JNI 和进程模型 |
| `src-tauri/src/playback_android.rs` | JNI 导出，以及界面进程的 `playback_*` 命令和日志合并 |
| `PlaybackService.kt` | Media3 播放、通知、焦点、耳机和唤醒。只执行 Rust 给出的动作，不自己决定下一首，也不把音频地址交给系统 |
| `PlaybackPlugin.kt` | 界面隐藏时通知服务停止推送，保留连接。回到前台时先连接新控制器，再释放旧控制器，暂停时也保留通知 |

- **谁说了算**：队列、下一首、取地址、失败处理都在 Rust。界面只发指令、显示推回来的状态。播放日志归并失败时，同一序号只重试一次，再失败就等新序号。同一界面会话内相同错误只提示一次。首次监听超时后，收到状态推送时补上设置订阅并发送当前配置。
- 服务只向当前可见的本应用控制器发送状态，不使用 Media3 的周期进度推送。新连接收到最新状态和后台积累的缓存变化标记。连接或指令 10 秒无响应就报错并弃用对应连接，下条指令重新连接。
- **规则只有一套**：`playback/src/queue.rs` 从 `playback-queue-state.ts` 移植，`tests/fixtures/playback-queue-cases.json` 由前端实现生成，两边跑同一份。改队列规则要两边一起改，再重新生成用例。
- **迟到的结果**：每次加载有递增的编号，旧编号的取流结果和播放器事件一律丢弃。
- 接口返回 5xx 或无法解析的响应时按网络故障处理。明确的 WBI 签名错误只刷新一次密钥，仍被拒绝时不标记视频失效。分 P 按返回顺序和 CID 选择，页码可以跳号。
- 已出声的音频遇到 HTTP 错误时，从原位置重新取流一次。稳定播放 30 秒或用户再次点播放后恢复这次机会。本地文件发生读写、解析或内容解码错误时，只作废当前 BV、CID 和音轨对应的文件，通知界面更新缓存标记。切换音质时优先接回原音轨，没有原音轨才按原位置在线取流。解码器初始化或音频输出设备故障保留缓存。
- **失败**：逐个试候选地址，同一主机失败就跳过。探测成功但正式读流时发生网络错误，出声前继续尝试剩余候选。已知长度的响应提前中断按断流处理。全部返回 HTTP 错误才跳过这首歌，连续五首停止。播放中断网先尝试快速恢复两次，稳定播放 30 秒后归还次数。风控立即停，不重试、不换身份。
- **等待网络**：切歌断网或快速恢复未能接上时，仍有播放意图就保留进度等 5 分钟。按开机时间计时，不写入磁盘。默认网络恢复或通过验证时重置重试间隔。连续回调至少间隔 2 秒，太早的回调由心跳补试。系统拒绝注册回调时仍靠心跳重试。没有回调时按 5、15、30、60 秒递增，此后每 60 秒重试。一次只取一个地址，手动点播放立即重试并重新计时 5 分钟，拖动只更新位置。取到地址后进入缓冲，真正出声才结束计时。超时后需要手动播放。
- 等待自动续播时，应用显示暂停按钮，进度和歌词停在原位。点暂停取消等待，再点播放立即重试。失去或重新取得音频焦点时清除此前的其他应用出声记录，避免通话结束后丢弃有效地址。
- 等待时媒体会话显示缓冲，保留焦点、唤醒锁和前台服务，仅取流时持有 Wi-Fi 锁，不计为系统冻结。暂停、停止、拔耳机、失去焦点、清空队列或划掉应用都会取消等待。短暂的导航提示不取消等待。检测到其他应用出声时暂缓重试并丢弃刚取到的地址，连续出声 5 秒才取消等待。来电期间暂停，恢复焦点时若未超时立即再试。
- [响度平衡](design/audio-quality.md#响度平衡)优先用 B 站响度，缺少数据时边播边测。音频线程只投递 Media3 解码后的 PCM，由独立线程计算，跟不上就放弃本次测量。播放进程记录完整结果，界面进程归并，不另下载音频。
- **首次播放**：服务启动时在工作线程读取系统根证书，与 Media3 初始化并行，不提前发网络请求。缓存的多 P 列表出声后再按 [CID 刷新](storage.md#安卓播放进程的文件)。
- **提前准备**：`prepare.rs` 在剩余 30 秒内克隆一份引擎预演换歌，把每一步的请求和结果记下来，真正换歌时请求完全相同才用。队列、随机、循环变了，对不上的结果自然用不到。不多发请求，风控等到换歌时才按原规则停下，网络错误不记。
- **换歌没有空档**：下一首的地址准备好以后作为 ExoPlayer 的第二项提前缓冲。旧歌放完会停住，等 Rust 决定，决定的正是这一首就直接接着放。
- **后台**：播放前先取得音频焦点。来电期间暂停，连接失效也等到焦点恢复再取流，耳机断开或手动暂停会取消恢复。播放、换歌、取流和重试期间持有唤醒锁，只在取流或网络媒体播放、预加载时持有 Wi-Fi 锁。暂停、来电或停止后立即释放。
- **被系统冻结**：播放时每秒有一次心跳。两次之间开机时间过了 30 秒以上、进度却没怎么动，就记下时间，下次打开界面说明一次，并能跳到系统的后台管理页（`SystemPlugin.openBackgroundSettings`）。厂商页面打不开时去应用详情页。
- **本机测试**：调试包里往应用私有目录写 `playback-port`，取流就改走本机这个端口的假服务。正式包没有这个开关。
- **服务手测**：用未缓存的合成音频，分别在切歌时断网和播放中让假服务停止响应。确认通知显示缓冲、进度不走、提示只出一次。拖动后恢复网络，确认从新位置继续。另测网络仍连接而假服务恢复、第一次解析失败后通过网络验证、首选线路断开后切到备线。
- 重复断网，分别暂停、停止、拔耳机、断开蓝牙、让其他应用拿走焦点或连续出声 5 秒、清空队列、划掉应用，再恢复网络，均不应出声。短提示音结束后应能续播。等待将满 5 分钟时点播放应重新计时。来电后在期限内和超时后分别挂断，只有前者自动恢复。超时或取消后检查唤醒锁与音频焦点已释放，等待空闲时不持有 Wi-Fi 锁。
- 系统拒绝网络回调时检查服务能启动、可依靠心跳重试。两次长暂停之间只播放 10 秒，分别让旧地址返回 403，均应在原位置接上。模拟缓存文件丢失和解码器初始化失败，只有前者应作废对应缓存。
- **后台冻结手测**：播放长音频后将界面退到后台，用 `am freeze` 仅冻结界面进程 8 分钟以上。观察 Binder 的 free async space 不持续下降，通知栏进度继续走。后台完成一次缓存后解冻并打开界面，检查进度、缓存标记、暂停、下一首和拖动。暂停时反复切后台和前台，确认通知没有消失。模拟指令无响应，确认约 10 秒后提示失败，下条指令能重新连接。用缺少 FLAC 解码器的设备播放已缓存的 Hi-Res，确认回退 AAC 并保留文件。

### 安卓登录

手机不扫码。`account_web_login` 打开 `LoginActivity`，用户在 B 站官方登录页用短信登录，登录后取走 Cookie，用 nav 确认，再交给和电脑一样的账号服务。

- **隔离**：登录页在独立进程 `:login`，不加载 Rust 和 Tauri，网页数据目录单独一份。主页面只能去 `bilibili.com` 的 https 地址，不拉起其他应用，不注入脚本。
- **Cookie**：每半秒看一次系统的 `CookieManager`，凑齐就返回。打开前和关闭后都清空网页数据。值只经过 Activity 结果和 JNI，不进主界面网页和日志。
- **存储**：见[登录凭据](storage.md#登录凭据)。播放进程只在请求[高规格音轨](design/audio-quality.md#安卓播放服务)时带登录态。界面进程的[视频取流](design/video.md#安卓)与电脑版共用身份和选档逻辑。
- **本机测试**：调试包里往应用私有目录写 `login-port`，登录页和账号接口都改走本机这个端口。

## 组合与依赖

`src-tauri/src/lib.rs` 的 `run` 是组合根，`main.rs` 只调用它，安卓由系统加载动态库后进入同一个 `run`：创建共享客户端和 `AppState`，完成初始化并注册 Tauri 命令。桌面启动时绑定音频回环代理，安卓只在需要画面时启动视频代理。播放命令按 `resolve::prepare_audio` / `resolve::cancel_prepare_audio` 等子模块路径注册；debug 本地流命令仍仅在 `debug_assertions` 下注册。去注释扫描器、错误契约测试和 `contract_tests` 模块声明位于 `src-tauri/src/lib.rs`。

| 模块 | 职责与直接依赖 |
| --- | --- |
| proxy.rs | Axum 流代理与 StreamEntry / StreamLocation；远程域名白名单、Referer、Range 和响应头透传；本地缓存文件的字节范围；token TTL 与诊断。 |
| ytdlp_adapter.rs | 用 spawn_blocking 适配核心库的可取消、可选分P解析；保持取消错误及原日志文本，不下载整首音频。 |
| resolve.rs | prepare / cancel 命令、ResolveCoordinator、AudioResponse、debug 本地流注册；依赖 state、audio_cache、guest_playurl、proxy、ytdlp_adapter。 |
| guest_playurl.rs | 同一客户端的游客身份、WBI 缓存、视频/分P信息与音频直链解析和探测；输出核心库 StreamAudioInfo。 |
| video.rs | 播放页视频的取地址和释放。复用游客身份、签名、线路探测和代理，令牌表独立，和音频的请求、取消互不影响；代理路由 `/video/{token}` 把类型改成 video/mp4。 |
| danmaku.rs | 弹幕读取。独立客户端，游客身份，只请求一次；解压和解析 XML，只留普通弹幕的纯文本。 |
| wbi.rs | 共用 WBI key 获取与参数签名；guest 与 search 复用算法。 |
| search.rs、account/search.rs | 搜索请求、按身份隔离的原始结果缓存与受限状态；游客沿用共用客户端，账号搜索走账号会话。规则见[搜索状态](design/search-state.md)。 |
| state.rs | AppState 和 auto / guest / yt-dlp 运行时模式；保存共享游客客户端与解析协调器。 |
| src/lib.rs | Cargo workspace 核心库：yt-dlp 音频直链解析、取消、既有资源路径策略。遗留 download_bilibili_audio 不是真实播放入口。 |

桌面取流由 `resolve` 调用 `guest_playurl`、`ytdlp_adapter`、`audio_cache` 和 `proxy`。`run` 安装代理的本地路由。代理在线透传远程流，不回退为先下载再播放。向 B 站音频 CDN 请求必须携带 `Referer: https://www.bilibili.com`，直链在登记 token 前通过域名校验。

## prepare 入口与可注入测试边界

`prepare_audio` 只准备参数并调用内部 `prepare_audio_with_dependencies`，生产传 `RealPrepareDependencies`。私有 `PrepareDependencies` 只替代缓存查找、游客 resolve 与 yt-dlp 适配调用；真实实现直接转发既有函数。内部入口及依赖定义留在 resolve，不为测试扩大外部可见性。

缓存命中登记本地 token；缓存条目损坏回退取流。guest 模式游客失败直接返回错误；auto 仅在游客真实失败且 job 仍当前、未取消时回退 yt-dlp；没有 yt-dlp 时返回游客侧的失败原因；游客侧是断网或受限、yt-dlp 又无法运行时同样返回游客侧原因。

前端 `playback-policy.ts` 的 `environmentFailure` 对断网、接口 5xx、空体或无效 JSON、刷新签名后仍被拒绝以及 412、429、验证码等受限响应保留歌曲和断点，不计入连续失败。普通 CDN 业务错误、下架、无权限等仍按原规则处理。探测最多读取 4096 字节，HTML 或普通 JSON 换下一条线路，明确的验证挑战停止取流。音源无法加载时先重新取流一次再判断。取流方式存于 `localStorage` 的 `bilibili-music.stream-source`，启动时恢复，缺少 yt-dlp 时临时改用游客，保存值不变。

离线切歌失败后，播放栏和迷你窗使用等待重试的曲目。缺少分 P 列表时将已知 CID 同时用于取流与缓存。回退到同一视频的历史分 P 时清除旧断点。重新取流和等待新源元数据期间，以用户最后一次播放或暂停操作为准，换源自身的暂停事件不改变续播意图。旧源播放请求被切歌中断时不会覆盖新歌提示。

yt-dlp 单次最多运行 90 秒，取消或超时会结束进程树，不等待残留子进程关闭输出管道。缓存文件长度与索引不符时按未命中处理。每次 prepare 开始替换并取消旧任务；在 streams 写锁前、后分别核验身份，旧请求不得登记 token；finish 只清除对应 id，不清除新任务。

两处 `#[cfg(test)]` 钩子在缓存/远程登记路径的首轮 job 核验之后、streams 写锁之前调用 `before_streams_lock`；非测试构建不存在。测试用假依赖及通道闸门控制替换/取消交错，不用 sleep。

resolve 内的测试覆盖缓存命中与损坏、guest/auto 分流、取消/非当前时不 fallback、CDN 拒绝不登记 token、两轮身份核验间替换、旧 finish 不清除新 job。允许的 CDN fixture 只作为字符串校验与登记断言，不发请求或解析 DNS；真实字节传输测试仅用本机回环假上游与临时目录。

## 推荐请求预算

`ai.rs` 保留 AI 配置、HTTP 鉴权、响应提取与推荐提示词；`ai/protocol.rs` 保留三种 API 的消息/token 结构，按内部请求用途选择可选思考参数。仅推荐调用对已验证的“服务商主机 + 模型”关闭思考：阿里云 qwen3.8-27b 的 Chat 使用 enable_thinking=false，DeepSeek 官方 deepseek-flash 的 Chat 使用 thinking.type=disabled；两家的 Responses 使用 reasoning.effort=none，Anthropic 使用 thinking.type=disabled。未知组合和连接测试保持原请求参数，不从模型名猜测网关能力，不改变已保存配置或自动改写 Base URL。测试和保存共用域名检查：已有 Key 且未填新 Key 时，只允许沿用原主机。连接测试与推荐只跟随同源重定向。

`ai/recommendation.rs` 是推荐编排入口，开始时建立 75 秒绝对截止时间，包含口味和配置读取。意图、全部候选搜索、重排阶段分别最多 20、30、20 秒，均受总剩余时间约束。配置在同一任务内只读一次。搜索复用 SearchClient、游客身份和 WBI，最多五个关键词，各取全站第一页。无口味记录也没有本次描述时，只从已缓存的音乐热门和新歌交错选取最多 12 首，不请求模型或搜索。

默认请模型给出三个口味词、一个相邻风格的陌生歌手和一个大众热门词。有本次描述时，所有词都服从描述。每页先按[发现音乐的规则](design/discover-dashboard.md#推荐来源)筛选并按相关性排序，各页轮流取一条，排除[已有歌曲](design/discover-dashboard.md#去重)和重复录音，最多三十条。进程内记住最近推荐的 100 个 BV，重启沿用上次保存的一批。先用未推荐过的候选，全用完再优先回用最早出现的。部分搜索超时保留已得到的候选。

模型看到 BV、标题、UP 主和时长，只接受候选内的有效 BV 并去重。默认每六首尽量给相邻风格和大众热门各留一席，模型少选时按本地相关性补到十二首，候选不足就少给。有本次描述且模型选出了有效结果时，只取模型所选，不插入探索。重排失败、无效、超时或没有剩余预算时沿用筛过的候选。无有效关键词或搜索候选返回错误，不覆盖旧缓存。

所有等待都在当前 future 内由 timeout_at 截止，超时丢弃实际 HTTP/检索 future，不 spawn 后台重排；HTTP timeout 同时覆盖响应体读取。成功后仍由 discovery command 保存非空推荐，参数、Vec<SearchVideo> 返回与缓存格式不变。同步文件系统阻塞不能由异步计时器强行中止；本地丢弃 future 也不保证服务商取消生成/计费。新推荐日志仅记录阶段、结果、耗时和数量，推荐错误不回显服务端正文。

前端保留 95 秒最终兜底，推荐有独立请求版本与 busy 防重入；迟到结果不影响重试，失败恢复旧列表。超时/网络错误在首页提示，只有配置/鉴权等错误提供设置入口。复用现有列表投影，不更改播放队列或播放请求版本。

本地测试的 Dependencies 仅替换意图/搜索/重排外部调用，共用真实编排、deadline、候选校验和降级代码；覆盖剩余总预算、部分搜索超时、重排挂起与 future 丢弃。协议测试覆盖六种已验证组合及未知主机/模型；回环 HTTP 测试覆盖三协议关键词解析、截断、错误正文保密和响应体超时。自动测试不读取真实 AI 配置或调用外网业务服务。

## 播放契约和验证

AudioResponse 序列化契约仍由原 JSON fixture 校验，字段命名保持 camelCase。跨模块只开放实际需要的 pub(crate) 项；I/O 和 command 契约守卫扫描实际子模块路径，不通过搬迁绕过规则。

proxy 的缺失 token 返回空体 404，过期返回空体 410，会话 TTL 为一小时。远程上游每次等待数据最多 15 秒，读到数据重新计时，暂停读取时不计时，整个响应不限时。上游断流后由媒体错误触发已有恢复流程。回环测试与模拟媒体事件分别验证两层，真实 WebView 的错误码和暂停超过 TTL 后的断点恢复仍需手测。

验收范围见 [AGENTS](../AGENTS.md#ci-分档)。测试不访问外网、不启动真实 yt-dlp；真实平台媒体与 IPC 行为仍需手测。
