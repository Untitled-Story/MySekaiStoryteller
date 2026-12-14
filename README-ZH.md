<div align="center">
  <img src="docs/icon_gb@wh512.png" width="128" height="128" alt="MySekaiStoryteller Logo" />
  <h1>MySekaiStoryteller</h1>
  <p>适用于《Project SEKAI》的 Live2D 同人故事编辑器。</p>

  <p>
    <img src="https://img.shields.io/badge/Tauri-24C8D8?style=for-the-badge&logo=tauri&logoColor=white" alt="Tauri" />
    <img src="https://img.shields.io/badge/React-20232A?style=for-the-badge&logo=react&logoColor=61DAFB" alt="React" />
    <img src="https://img.shields.io/badge/TypeScript-3178C6?style=for-the-badge&logo=typescript&logoColor=white" alt="TypeScript" />
    <img src="https://img.shields.io/badge/PixiJS-E91E63?style=for-the-badge&logo=pixiv&logoColor=white" alt="PixiJS" />
  </p>
</div>

[English](README.md) | **简体中文** | [日本語](README-JA.md)

---

用 Live2D 模型、背景、语音、转场和视觉特效，拼出你想讲的故事，并实时预览效果。支持桌面端和 Android。

## 功能

- 用片段搭故事：对话、场景切换、动作、特效……想加什么加什么
- 支持多款游戏的 Live2D 模型，不只是 Project SEKAI
- 支持 Parallel 并行片段，让多个动画同时进行
- 拖拽调整片段顺序
- 支持唇形同步
- 对话文本支持颜色与字号标记
- 视觉特效，包括基于 Natsume 的特效包（`.msfx`）
- 扩展（`.mssx`）：可添加页面、片段、特效与命令，详见[扩展开发指南](docs/extension-development.md)
- 视频导出：MP4、WebM、MOV（H.264、HEVC、VP9、AV1、ProRes），支持混入音频，可选 WebCodecs 或 FFmpeg 引擎
- 内置 Live2D 模型下载
- 分步新手引导；界面支持 English、日本語、简体中文、繁體中文
- 编辑器内实时预览；独立播放器窗口完整放映

## 下载

从 [GitHub Releases](https://github.com/Untitled-Story/MySekaiStoryteller/releases) 下载最新版本。

## 社区

- Discord：[加入服务器](https://discord.gg/cGWNG6fFdP)
- QQ 群：[753850881](https://qm.qq.com/q/TIFODIZkKk)

## 技术栈

- [Tauri v2](https://v2.tauri.app/)（Rust）：应用外壳与后端
- React、TypeScript、Vite、Tailwind CSS：界面
- [PixiJS v8](https://pixijs.com/)：渲染
- [untitled-pixi-live2d-engine](https://github.com/Untitled-Story/untitled-pixi-live2d-engine)：基于 PixiJS v8 的 Live2D（Cubism 2–5）
- [Natsume](https://github.com/Untitled-Story/Natsume)：基于 PixiJS v8 的 Unity 粒子特效、动画与 Timeline

## 开发

需要 Node.js 22.15+、pnpm 10、Rust，以及 [Tauri v2 对应平台的系统依赖](https://v2.tauri.app/start/prerequisites/)。

```bash
pnpm install
pnpm tauri dev
```

常用检查命令：

```bash
pnpm test
pnpm typecheck
pnpm lint
pnpm build
cd src-tauri && cargo check
```

构建原生安装包：

```bash
pnpm tauri build
```

### Android

额外需要 Android SDK / NDK、JDK，以及对应 Rust Android targets。

```bash
# 首次初始化 Android 工程（已有 gen/android 时跳过）
pnpm android:init

# 连接设备或模拟器后运行
pnpm android:dev

# 生产构建 APK/AAB
pnpm tauri android build --apk --target aarch64
```

说明：

- 首次构建会下载 Gradle 及 Android 依赖。国内网络可走本地代理，或使用已配置好的阿里云 Maven 镜像（`src-tauri/gen/android/build.gradle.kts`）。
- 导航在 WebView 内进行，路由到 `#/editor/:project` 和 `#/player/:project`，不开多窗口。
- 播放器自动推进时序，没有点击翻页。
- 本地预览移动端样式：在浏览器控制台执行 `localStorage.setItem('mss.mobileShell','1')`，或 URL 加 `?mobileShell=1`。

## 鸣谢

- [Sekai-World/sekai-viewer](https://github.com/Sekai-World/sekai-viewer)
- [sekai.best](https://sekai.best)：内置模型下载使用其 Live2D 模型资源
- [lezzthanthree/SEKAI-Stories](https://github.com/lezzthanthree/SEKAI-Stories)
- 构建于 [Tauri](https://tauri.app)、[React](https://react.dev)、[PixiJS](https://pixijs.com)、[untitled-pixi-live2d-engine](https://github.com/Untitled-Story/untitled-pixi-live2d-engine) 和 [Live2D Cubism SDK](https://www.live2d.com/en/sdk/)
- 每一位参与测试、贡献代码，以及用它讲出自己故事的人

## 许可

- 源代码：[GNU GPL v3.0](LICENSE)
- 项目自有材料与项目输出内容：[POMOLA](POMOLA-CN.md)
- 第三方软件：所包含的开源软件的许可证列在应用内的「关于」→「开源许可」中。修改依赖后，用 `pnpm licenses:generate` 重新生成该列表。
