# 主页新版本提示

每次启动最多检查一次更新。Rust 匿名请求 `https://api.github.com/repos/Jmiao11/bili-music/releases/latest`，不阻塞主窗就绪、推荐或播放。自动检查失败只记日志，下次启动重试。没有新版时，6 小时内再次启动跳过检查。「设置 → 关于」的手动检查始终请求最新结果，原位显示版本、失败或下载入口。手动检查开始后，忽略之前启动的自动检查结果，直到手动请求结束才重新启用按钮。

## 判断与跳转

- 当前版本取 Tauri `package_info().version`，随 `tauri.conf.json` 打包；按数字比较主/次/补丁版本，支持同数字版本从预发布升级到正式版。
- 发布版本遵循仓库 `vMAJOR.MINOR.PATCH` 标签规范，忽略草稿、预发布、无效标签及相同/更低版本。
- 必须有当前平台 `state=uploaded` 且 `size>0` 的产物：`Bili-Music-v{version}-windows-x64.zip`、`...-macos-arm64.dmg`、`...-macos-x64.dmg`。安卓匹配 `...-android-arm64.apk` 或 `...-android-x64.apk`，也接受通用包 `...-android.apk`。arm64 另接受旧构建文件名 `app-release.apk`。源码压缩包不算可用构建。没有可用产物时返回 `pending`，手动检查提示稍后再试，自动检查不提示，下次启动复查。复查失败保留上次发现的更新入口。
- 检测客户端独立于 B站客户端，连接超时 8 秒、总超时 12 秒，不传 cookie、登录态或令牌，不跟随 API 重定向。404 视为无正式发布，连接失败、超时、408、429 和 5xx 自动再试两次，仍不行或遇到其他非 200 状态、无效 JSON 或请求错误返回日志错误。
- `installable` 为 false 时，点击更新调用无 URL 参数的 `open_update_download`，复用系统浏览器助手打开固定 `https://github.com/Jmiao11/bili-music/releases/latest`。不读取版本检查响应中的外链。「查看更新内容」只传版本号，由 Rust 拼出对应标签的发布页。
- 打开过程中防止重复点击，系统跳转助手返回错误时原位提供重试。安卓由系统处理打开网页的请求，电脑沿用原有子进程。跳转成功只代表系统接收了请求。

## 网络提示

确认下载时说明安装包来自 GitHub，下载慢或失败可以换个网络或打开代理后重试。检查更新失败、下载中断或超时给同样的建议，签名错误、空间不足等不提。不另外探测网络。

## Windows 安装与升级

发布时先用 `tauri build --no-bundle` 把单个 `bili-music.exe` 放入免安装 ZIP，再构建 `Bili-Music-v{version}-windows-x64-setup.exe`。NSIS 使用简体中文，仅为当前用户安装，缺少 WebView2 时下载引导程序。运行时以 `bundle_type()` 的 `Nsis` 标记识别安装版。两版[共用资料](../storage.md#windows-安装版与免安装版)，免安装版仍检查 ZIP。

Windows 只为合并了非空 `plugins.updater.pubkey` 的 NSIS 安装版注册更新插件。更新包与 `latest.json` 均已上传且非空时，返回 `installable: true` 和更新包大小，否则退回手动包及其大小。用户确认下载后，插件读取 `latest.json`，只下载与页面版本一致的新版。连接超时 10 秒，读取超时 15 秒。网络故障自动再试两次（隔 1 秒、3 秒），每次从头下载；签名、版本和格式不对不再试。每次检查和下载都新建客户端，重新读取系统代理，打开代理后点「重试」即可生效。一次只下载一份，进度每 100 毫秒最多报告一次，最后一块可立即报告。取消会丢弃下载内容。验签通过后可以稍后再装。确认安装先等待队列保存，失败或超过 3 秒仍保持播放，提示可取消或仍要安装。继续后按[桌面更新流程](../backend-architecture.md#桌面托盘与退出)尝试云同步，未完成不阻止安装。同步后暂停播放并最终保存队列，失败或超时时，除非用户已选「仍要安装」，否则再次提示风险。安装完成自动重启。校验失败丢弃包，安装失败保留包并允许直接重试或打开下载页。

从 v1.1.0 升级时，请先退出旧版。它不识别[资料目录锁](../storage.md#全局锁与令牌)。Windows 正式版启动时检测到未标记的同名进程会提示并默认退出，仅当确认对方使用不同资料时才可继续。旧版改名或在新版之后启动时无法检测。

替换程序前请等待[桌面退出流程](../backend-architecture.md#桌面托盘与退出)完成。Windows 缩到托盘时程序仍在运行，可右键单击托盘图标选择「退出」。

实现入口与测试见[改功能指南](../where-to-change.md)的主页版本更新提示行。

## macOS 安装与升级

只有合并了更新公钥的构建注册插件。插件按运行架构选择 `darwin-aarch64` 或 `darwin-x86_64`，更新包名为 `Bili-Music-v{version}-macos-{arm64,x64}.app.tar.gz`。撤下对应更新包或不合并更新配置时，仍可打开下载页。应用从磁盘映像、临时隔离位置或「应用程序」以外的位置运行，或父目录不可写时，显示原因并提供手动下载。若此时 DMG 也没准备好，手动检查提示等待。

插件只检查、下载和验签。系统 tar 在应用所在目录的私有临时目录内解包，只允许一个应用包，检查路径、链接、标识、版本和代码签名，并按 `CFBundleExecutable` 核对主程序含当前编译架构的 64 位 Mach-O 可执行切片。下载完成后仅保留内存中的原始包，安装时重新解包校验。只用原子交换替换应用，不支持时原版留在原位置，提示手动安装。系统拦截时提示检查「App 管理」，不请求管理员权限。重启助手等旧进程退出再打开新版。

正式版固定用同一张自签名证书签名，钥匙串按「应用标识 + 证书」认出新版，更新后不再询问。旧的临时签名每版都不同，所以从旧版升上来会询问一次。更新器只要求代码签名完整，不绑定这张证书：证书丢失或更换后仍能更新，用户会再被询问一次。包是否可信由更新签名决定。自签名证书不能代替 Apple 公证。

`scripts/release/macos/` 负责签名。系统的 `codesign` 不接受未受信任的证书，打包时由同目录的同名脚本接管 Tauri 的签名调用，改用固定版本的 `rcodesign`（MPL-2.0，只在打包机器上运行，不进产物）。应用先签好，再生成 DMG、更新包和更新签名。每次打包都核对应用由指定证书签名、架构正确，并使用 macOS 26 SDK。同目录的 `hdiutil` 也接管系统命令：磁盘映像短暂被占用时多等几次，其他错误立即原样报出。

两种芯片的包都在 GitHub 的 Intel 机器（`macos-15-intel`）上打，arm64 机器经常排不到。这台机器默认用 SDK 15，会让窗口按钮和标题栏变成旧样式，所以 `desktop.sh` 固定使用 Xcode 26.3。`macos-update.yml` 用真实的 Intel 应用走一遍更新，只在直接改动 macOS 更新、签名或退出代码时自动运行，合并到 master 后也可以手动触发。回环测试在界面首次就绪时启动，即使 5 秒的启动保护已经显示窗口也会执行。等待结果超时时，脚本打印本次启动和测试版资料目录中的 `app.log`，便于定位重启前后的问题。

## 安卓安装与升级

检查时匹配本机架构的 APK，不依赖桌面更新清单。下载前显示大小和移动网络提示。Rust 仅使用本次检查选中的版本和文件名，正式包从 GitHub 的 HTTPS 发布地址下载，重定向只允许 GitHub 及其发布附件域名。测试包额外接受编译时指定的 `http://127.0.0.1` 回环源，可配合 `adb reverse` 验证。

先检查剩余空间，在 FileProvider 共享范围外的私有缓存中下载并验包。只有通过校验后，才移入 `updates/`，文件名含版本号和本次下载的随机标识，旧的只读 URI 不会指向新文件。网络故障自动再试两次，从断开处续传，服务器不支持续传就从头下。取消或最终失败时删除临时文件。下载完成、重新检查和每次安装前，Kotlin 在工作线程核对文件大小、发布信息中的 SHA-256（若有）、包名、版本名称、更高的版本号和当前签名证书集合。校验失败删除包。

只有点击安装后才检查安装权限，用户选择「去设置」后只打开本应用的授权页。返回时检查实际授权，允许后重新验包，通过 FileProvider 将只读 URI 交给系统安装界面。取消后可以直接再装。重新打开应用并检查到同一版时，可复用仍有效的包。安装成功后下次启动清理旧包，发现更新版本时也会清理。下载和授权不暂停播放，队列由[播放服务](../backend-architecture.md#安卓播放服务)保存。

## 发布与更新清单

在 GitHub Actions 的 Release 工作流中选择 `release`，按配置版本创建或复用草稿。正式构建只写草稿。已公开的版本即使重跑标签任务也不会修改，重建前须由维护者先改回草稿。尚未打标签时，重建会更新草稿的目标提交和说明。已有标签必须指向本次构建的提交。工作流需要 `contents: write` 以创建发布、上传附件和撤下旧清单。发布草稿仍由维护者确认。

正式构建必须配置仓库变量 `TAURI_UPDATER_PUBKEY` 和密钥 `TAURI_SIGNING_PRIVATE_KEY`，密码 `TAURI_SIGNING_PRIVATE_KEY_PASSWORD` 可选。安卓需要密钥 `ANDROID_KEYSTORE_BASE64`（[正式 PKCS12](../backend-architecture.md#安卓正式签名) 的 Base64）和 `ANDROID_KEYSTORE_PASSWORD`。macOS 需要密钥 `MACOS_CERTIFICATE_BASE64`（自签名代码签名证书 PKCS12 的 Base64）和 `MACOS_CERTIFICATE_PASSWORD`，以后每个版本都用同一张，请妥善备份。缺少任何一项都会停止构建。安卓构建时核对 APK 包名、版本和正式证书指纹。

Windows 安装版和两种 macOS 应用合并公钥与更新配置，清单地址为 `https://github.com/Jmiao11/bili-music/releases/latest/download/latest.json`。将仓库变量 `MACOS_IN_APP_UPDATE` 设为 `false` 可只发两个 DMG，清单只保留 Windows。重建先撤下旧清单，所有平台上传完成、远端附件状态和大小核对通过后才上传 `latest.json`，再下载核对版本、地址和签名。上传清单前后都要把各更新包的 SHA-256 与签名作业的输出逐一比对。若单独重跑旧作业导致摘要不符，请重新运行完整工作流。

## 测试更新源

手动选择 `update-test`，工作流在 `update-test-v{新版本}` 预发行版上传两套包。测试标签从 `master` 创建，仅用于存放附件，实际构建的提交短号见预发行说明。旧版取配置版本，新版补丁号加一。安装同一轮构建中以 `OLD-` 开头的旧版，在「设置 → 关于」检查更新。某个平台打包失败或排不到机器时，其他平台照样可以先测，清单只写附件齐全的平台。之后在同一次运行里只重跑失败的作业，就能补上缺少的平台。重新触发会先清空上次的附件。各平台作业为新旧版共用一把临时密钥，macOS 另共用一张一次性证书，重跑后请重新安装配套旧版。

仅测试构建同时启用 Cargo feature `update-test` 和 Tauri `--config src-tauri/update-test.conf.json`（从仓库根目录）。编译前设置 `BILI_UPDATE_TEST_RELEASE` 为测试发布 API 地址，`BILI_UPDATE_TEST_DOWNLOADS` 为不带末尾斜线的文件目录。测试构建只读 `update-test-v{version}` 标签，接受预发行版，清单和包使用同一目录。签名配置另行合并，同一批新旧测试包使用同一把一次性密钥。

桌面测试版标识为 `com.bili.music.update-test`，产品名为 `Bili Music Update Test`，主程序和资料目录为 `bili-music-update-test`。不迁移旧资料，不删除正式版资料，钥匙串服务名加 `-update-test`。安卓用 `npm run build:android -- --update-test`，应用 ID 为 `io.github.jmiao11.music.updatetest`，JNI 和 Kotlin 命名空间仍为 `com.bili.music`，签名路径单独从 `update-test-keystore.properties` 读取。用 `node scripts/check-update-source.ts release 主程序路径` 检查正式版不含测试标记，用 `test` 替换 `release` 检查测试版必须含标记。
