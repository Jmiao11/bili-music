# 贡献指南

感谢你的贡献。提交代码即表示同意遵守本文件和 [AGENTS.md](AGENTS.md)（其中「维护者流程」一节除外）。拿不准的地方先开 Issue 问，不用猜。

## 开始前

1. 看 [README](README.md) 了解运行方式，用[改功能指南](docs/where-to-change.md)找到入口。
2. 从最新的 `master` 建分支，一个分支只做一件事。
3. 下面这些先和维护者确认再动手：
   - 取流、播放队列、切歌取消、搜索、存储格式、窗口控制；
   - 新增依赖、改锁文件、改 Tauri 权限或窗口配置；
   - 新增对外网络请求。PR 里写明地址、时机、发送内容和失败处理，不得携带 cookie、登录态或 Key。

## 本地开发

需要 Node 22（版本见 `.nvmrc`）、Rust、Tauri CLI 和平台构建工具。首次检出或锁文件变化后执行 `npm ci`。

| 命令 | 作用 |
| --- | --- |
| `cargo tauri dev` | 启动 Vite（固定端口 1420）和应用，不用提前构建 |
| `cargo tauri build` | 构建前端并打包，只要单个 exe 加 `--no-bundle` |
| `npm run preview:mobile` | 用合成数据在浏览器里看手机和平板界面：http://127.0.0.1:1430/phone |
| `npm run build:android` | 打安卓包，环境要求见[后端架构](docs/backend-architecture.md#安卓) |

- 端口 1420 被占用时会启动失败，不要另外开 Vite。
- 开发版的界面偏好和正式版分开，资料写在 `.local-data/`。
- 只在浏览器里看页面，不能代替在应用里测命令、播放和窗口。
- `cargo build` 和 `cargo test` 不会构建前端，也不需要 `dist`。

## 改界面

1. 先看[设计系统](docs/design/system/README.md)的三条原则，再到[界面规则](docs/ui-spec.md)找对应页面。
2. 用现成的公共组件和页面骨架。没有合适的，先考虑扩展公共组件，不在页面里另写一套。
3. 颜色、字号、间距、圆角、阴影、动画时长只用 `--ds-*`。缺数值就改 `tokens.json` 再重新生成。
4. 四种主题都看一遍，再检查：窗口宽 1080px 时打开队列、系统缩放 125%、很长的标题、没有封面、列表为空、加载中、出错、只用键盘，以及开启「减少动态效果」。
5. 动到的页面在手机上也看一遍。要用真手机试手势，运行 `npm run preview:mobile -- --host`，手机连同一个网络打开终端里的地址；同一网络的设备都能访问，用完按 Ctrl+C 停掉。
6. 提示、加载、错误和确认按[操作反馈规范](docs/notification-guidelines.md)写。不用浏览器原生的 `alert`、`confirm`、`prompt`，设置导入已有的 `window.confirm` 除外。

## 验证

```bash
npm ci
node --test
npm run test:dom
npm run typecheck
npm run lint:css
npm run verify:dist
```

- 改了 Rust 再跑 `cargo fmt --all -- --check` 和 `cargo test --workspace`。改了命令，按[契约清单](docs/contract.md#新增或修改命令)同步类型和样例。
- 新行为和修复都要有测试。开发时可以只跑相关的 DOM 测试：`npm run test:dom -- mobile`。
- `verify:dist` 会核对启动基线。基线变了说明启动行为变了，先和维护者确认，不要直接改样例。
- 播放、迷你窗、快捷键、窗口和平台差异需要手测。没法执行的检查在 PR 里写明原因和风险。

## 提交 PR

- 一个 PR 解决一个问题，由维护者用 Squash and merge 合并。
- 描述写清：问题和方案、影响哪些行为、测试结果、还有什么限制。
- 行为或规则变了，在同一个 PR 里更新对应文档。
- 不提交 cookie、密钥、个人资料、构建产物和下载的工具。
