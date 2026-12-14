<div align="center">
  <img src="docs/icon_gb@wh512.png" width="128" height="128" alt="MySekaiStoryteller logo" />
  <h1>MySekaiStoryteller</h1>
  <p>A fan story editor for Project SEKAI — Live2D, voices, effects, and more.</p>

  <p>
    <img src="https://img.shields.io/badge/Tauri-24C8D8?style=for-the-badge&logo=tauri&logoColor=white" alt="Tauri" />
    <img src="https://img.shields.io/badge/React-20232A?style=for-the-badge&logo=react&logoColor=61DAFB" alt="React" />
    <img src="https://img.shields.io/badge/TypeScript-3178C6?style=for-the-badge&logo=typescript&logoColor=white" alt="TypeScript" />
    <img src="https://img.shields.io/badge/PixiJS-E91E63?style=for-the-badge&logo=pixiv&logoColor=white" alt="PixiJS" />
  </p>
</div>

**English** | [简体中文](README-ZH.md) | [日本語](README-JA.md)

---

MySekaiStoryteller lets you build fan stories using Live2D models, backgrounds, voices, transitions, and visual effects — then preview them in real time. Available on desktop and Android.

## Features

- Compose stories from snippets: dialogue, scene changes, motions, effects, and more
- Live2D support — works with models from multiple games, not just Project SEKAI
- Parallel snippets for running animations simultaneously
- Drag-and-drop snippet ordering
- Lip-sync support
- Color and size markup in dialogue text
- Visual effects, including Natsume-based effect packages (`.msfx`)
- Extensions (`.mssx`) that add pages, snippets, effects and commands — see the [extension development guide](docs/extension-development.md) (Chinese)
- Video export to MP4, WebM or MOV (H.264, HEVC, VP9, AV1, ProRes) with mixed audio, using WebCodecs or FFmpeg
- Built-in Live2D model downloads
- Guided onboarding tours; the interface is available in English, 日本語, 简体中文 and 繁體中文
- Real-time preview in the editor; full playback via a dedicated player window

## Download

Get the latest release from [GitHub Releases](https://github.com/Untitled-Story/MySekaiStoryteller/releases).

## Community

- Discord: [Join the server](https://discord.gg/cGWNG6fFdP)
- QQ group: [753850881](https://qm.qq.com/q/TIFODIZkKk)

## Tech Stack

- [Tauri v2](https://v2.tauri.app/) (Rust) for the app shell and backend
- React, TypeScript, Vite and Tailwind CSS for the UI
- [PixiJS v8](https://pixijs.com/) for rendering
- [untitled-pixi-live2d-engine](https://github.com/Untitled-Story/untitled-pixi-live2d-engine): Live2D (Cubism 2–5) on PixiJS v8
- [Natsume](https://github.com/Untitled-Story/Natsume): Unity particle effects, animation and Timeline on PixiJS v8

## Development

Requirements: Node.js 22.15+, pnpm 10, Rust, and the [Tauri v2 system dependencies](https://v2.tauri.app/start/prerequisites/) for your platform.

```bash
pnpm install
pnpm tauri dev
```

Common checks:

```bash
pnpm test
pnpm typecheck
pnpm lint
pnpm build
cd src-tauri && cargo check
```

Build native installers:

```bash
pnpm tauri build
```

### Android

Requires Android SDK/NDK, JDK, and the Rust Android targets.

```bash
# First-time setup (skip if gen/android already exists)
pnpm android:init

# Run on a device or emulator
pnpm android:dev

# Production APK/AAB
pnpm tauri android build --apk --target aarch64
```

Notes:

- The first build downloads Gradle and Android dependencies from the official Google Maven and Maven Central repositories. On restricted networks, set `MSS_USE_ALIYUN_MAVEN=true` to opt into the Aliyun Maven mirrors.
- Navigation is handled in-app via `#/editor/:project` and `#/player/:project` — no multi-window.
- The player uses automatic timeline playback, no tap-to-advance.
- To preview the mobile shell in a desktop browser: `localStorage.setItem('mss.mobileShell','1')` or append `?mobileShell=1`.

## Acknowledgements

- [Sekai-World/sekai-viewer](https://github.com/Sekai-World/sekai-viewer)
- [sekai.best](https://sekai.best): the built-in model downloads use its Live2D model assets
- [lezzthanthree/SEKAI-Stories](https://github.com/lezzthanthree/SEKAI-Stories)
- Built with [Tauri](https://tauri.app), [React](https://react.dev), [PixiJS](https://pixijs.com), [untitled-pixi-live2d-engine](https://github.com/Untitled-Story/untitled-pixi-live2d-engine), and the [Live2D Cubism SDK](https://www.live2d.com/en/sdk/)
- Everyone who tests, contributes, and creates stories with MySekaiStoryteller

## Licenses

- Source code: [GNU GPL v3.0](LICENSE)
- Project-owned materials and project outputs: [POMOLA](POMOLA.md)
- Third-party software: the licenses of the bundled open-source packages are listed under About → Open-source licenses in the app. Regenerate the list with `pnpm licenses:generate` after changing dependencies.
