# MySekaiStoryteller 扩展开发指南（API v2）

MySekaiStoryteller 的扩展以原生 ES Module 形式运行在宿主 WebView 中，打包格式为 `.mssx`（ZIP 压缩包）。宿主负责提供小而稳定的 API、错误隔离与停用时的自动清理；扩展以完全信任方式运行，首次安装时会向用户弹出完全访问权限确认。

---

## 1. 快速开始

### 1.1 最小目录结构

```text
my-ext/
├── manifest.json
└── main.js
```

`manifest.json`：

```json
{
  "id": "acme.hello-ext",
  "version": "1.0.0",
  "apiVersion": 2,
  "name": "Hello Extension",
  "description": "最小示例扩展",
  "author": "Acme",
  "match": ["main", "editor", "player"],
  "runAt": "ready",
  "entry": "main.js"
}
```

`main.js`：

```js
export default function activate(api) {
  api.register.command('hello', {
    title: '打个招呼',
    description: '弹出一条通知',
    run: () => {
      api.ui.notify(`Hello from ${api.meta.id}!`, { variant: 'success' })
    }
  })

  if (api.meta.window === 'editor') {
    api.register.slot('toolbar-btn', {
      slot: 'editor.toolbar.actions',
      mount(container) {
        const btn = document.createElement('button')
        btn.type = 'button'
        btn.textContent = '插入开场'
        btn.onclick = () => {
          api.editor.batch((draft) => {
            draft.append({ type: 'Telop', delay: 0, data: { content: 'Chapter 1' } })
            draft.append({ type: 'Talk', delay: 0, data: { speaker: 'Miku', content: '你好！' } })
          })
        }
        container.appendChild(btn)
      }
    })
  }
}
```

### 1.2 本地开发调试

1. 打开 **设置 → 开发者 → 开启「开发者模式」**。
2. 进入左侧 **扩展** 页面，点击 **加载开发目录** 并选择你的扩展文件夹。
3. 修改 `main.js` 后，点击 **重载** 按钮即可在所有已打开窗口（`main` / `editor` / `player`）热重载。
4. 卸载开发目录扩展时，宿主仅解除登记，**不会**删除你的源码目录。

### 1.3 打包为 `.mssx`

`.mssx` 是一个标准 ZIP 文件，根目录包含 `manifest.json`、入口 JS 及所需静态资源。建议在 `manifest.json` 的 `files` 字段中记录关键文件的 SHA-256，安装时 Rust 后端会强制校验：

```json
{
  "files": {
    "main.js": "<64-char lowercase hex sha256>"
  }
}
```

---

## 2. `manifest.json` 字段说明

| 字段          | 必填 | 类型                                 | 说明                                                                                |
| :------------ | :--: | :----------------------------------- | :---------------------------------------------------------------------------------- |
| `id`          |  是  | `string`                             | 带命名空间的唯一 ID（至少两段，仅小写字母、数字、连字符与点，例如 `acme.cool-ext`） |
| `version`     |  是  | `string`                             | 标准 SemVer（`MAJOR.MINOR.PATCH`，支持 prerelease）                                 |
| `apiVersion`  |  是  | `number`                             | 目标宿主 API 版本：当前为 `2`，仍兼容 `1`；v1 扩展继续按 v1 API 契约运行            |
| `name`        |  否  | `string`                             | 展示名称（缺省回退为 `id`）                                                         |
| `description` |  否  | `string`                             | 简w短描述                                                                           |
| `author`      |  否  | `string`                             | 作者信息（安装信任弹窗中展示）                                                      |
| `homepage`    |  否  | `string`                             | 主页 URL                                                                            |
| `match`       |  否  | `("main" \| "editor" \| "player")[]` | 注入到哪些窗口，默认全部三端                                                        |
| `runAt`       |  否  | `"boot" \| "ready" \| "idle"`        | 激活时机，默认 `"ready"`                                                            |
| `require`     |  否  | `string[]`                           | 依赖的其他扩展，格式为 `"<id>@<semver-range>"`（如 `"acme.lib@^1.0.0"`）            |
| `entry`       |  否  | `string`                             | 入口 ESM 相对路径，默认 `"main.js"`                                                 |
| `files`       |  否  | `Record<string, string>`             | 相对路径到 SHA-256 的校验映射                                                       |
| `contributes` |  否  | `object`                             | 声明式元信息（可选）                                                                |

---

## 3. 入口与生命周期

入口模块导出 `default` 函数或具名 `activate(api)` 函数（支持同步或 `async`）：

```js
export default async function activate(api) {
  // 初始化与注册...

  // 可选：返回清理函数，或返回 { exports, dispose }
  return {
    exports: {
      helperFn: () => 'shared value'
    },
    dispose: () => {
      // 仅需清理自定义外部资源（如定时器）；所有 api.register.* 与 api.events.on 由宿主自动回收
    }
  }
}
```

- **自动清理**：所有 `api.register.*(...)`、`api.events.on(...)` 与 `api.ui.openDialog(...)` 均由宿主记账，扩展被停用或卸载时自动撤销，也支持手动调用返回的 `dispose()` 提前注销。
- **错误隔离**：激活、命令执行、事件回调、Slot/Page 挂载与清理均包在错误边界内，单个扩展异常不会拖垮宿主或其他扩展。

---

## 4. 宿主 API 参考

### 4.1 `api.meta`

- `id`、`version`、`apiVersion`、`window`（`'main' | 'editor' | 'player'`）
- `namespace(localName)`：返回带命名空间的全名 `ext.<id>/<localName>`
- `assetUrl(relativePath)`：将扩展包内相对路径转为可在 WebView 中加载的 `mss://` URL
- `getExports(extensionId)`：获取上游依赖扩展在 `activate` 中导出的 `exports` 对象
- `listExtensions()`、`listCommands()`、`listSnippetTemplates()`

### 4.2 `api.register`

所有注册接口只需传短名称，宿主会自动加上 `ext.<id>/` 命名空间：

- **`api.register.vfx(name, { targets, description?, schema?, factory })`**
  - 注册自定义视觉特效工厂（`targets` 取值 `'Model' | 'Stage' | 'Screen'`）。
  - 自动出现在编辑器 `ApplyEffect` 下拉菜单的「扩展特效」分组中，运行时数据形态为 `{ type: 'Ext', name: 'ext.<id>/<name>', config }`。
  - 可结合 `api.pixi` 直接创建 Pixi `Container` / `Graphics` / `Sprite` / `Filter`。
- **`api.register.snippet(name, { label?, description?, schema?, defaultData?, run, reduce?, summary?, mountInspector? })`**
  - 注册自定义剧情片段，自动出现在编辑器「添加片段」弹窗的「扩展片段」分类中。
  - 持久化数据形态为 `{ type: 'ext', extension, name, data }`。
  - 提供 `mountInspector(container, { snippet, updateData })` 可在编辑器属性检查器中渲染自定义编辑表单。
- **`api.register.command(name, { title, description?, schema?, shortcut?, run })`**
  - 注册快捷命令，用户在任意窗口按 `Cmd/Ctrl + K` 即可在命令面板中搜索执行；可选 `shortcut` 使用如 `Mod+Shift+P` 的组合键，快捷键必须带修饰键且在当前扩展命令中唯一。
- **`api.register.page(name, { title, description?, order?, mount })`**
  - 在主窗口侧栏挂载独立页面（路由 `/ext/<extensionId>/<name>`）。
  - `mount(container, context)` 接收原生 DOM 容器，可选返回清理函数。
- **`api.register.slot(name, { slot, description?, order?, mount, update? })`**
  - 将 DOM 挂载到宿主公开的具名 Slot（见第 5 节）。
  - `mount(container, initialCtx)` **只执行一次**；选中片段等上下文变化时通过可选的 `update(container, nextCtx)` 通知，不会重建 DOM。
- **`api.register.css(cssText)`**
  - 注入 `<style>` 标签，停用时自动移除。
- **`api.register.theme(name, { label?, description?, tokens, darkTokens? })`**
  - 覆盖宿主公开的 CSS Design Token（仅允许 `--*` 变量）。
- **`api.register.locale(language, resources)` + `api.t(key, options?)`**
  - 向扩展专属 i18n 命名空间 `ext.<id>` 注册多语言词典，通过 `api.t(key)` 读取。
- **`api.register.settings({ description?, fields })`**
  - 声明扩展配置项（`type` 支持 `'string' | 'password' | 'number' | 'boolean' | 'select'`）。
  - 宿主会在「扩展」管理页自动为该扩展生成设置入口与原生表单弹窗，读写与 `api.settings` 保持一致。

### 4.3 `api.read` 与 `api.editor`

- `api.read.getProject()`：获取当前项目快照（`name`、`path`、`metadata`、`assets`、`modelRegistry`，含每个模型的 `motions` 与 `facials` 列表）。
- `api.read.getStory()`、`api.read.getSelection()`、`api.read.getPlaybackState()`。选择结果包含兼容保留的 `snippetId` / `snippet`，以及新增的 `snippetIds` 多选列表。
- **`api.editor.batch((draft) => { ... })`**：原子批量修改剧情并合并为**单步撤销**（`Cmd/Ctrl + Z` 一次撤销整批修改；回调抛错时自动放弃，不污染文档）。
  - `draft` 提供：`story`、`append(snippet)`、`insertAt(index, snippet)`、`update(id, fn)`、`remove(id)`、`replaceStory(nextStory)`。
  - 对 `Parallel` 的直接子节点可用 `appendToParallel(parallelId, snippet)`、`insertIntoParallelAt(parallelId, index, snippet)`、`updateInParallel(parallelId, snippetId, fn)`、`removeFromParallel(parallelId, snippetId)`。目标不存在或不是 `Parallel` 时新增方法返回 `null` / `false`，不会提交该操作。
- 便捷方法：`api.editor.appendSnippet(snippet)`、`api.editor.removeSnippet(id)`、`api.editor.selectSnippet(id)`、`api.editor.selectSnippets(ids)`、`api.editor.getSelectedSnippetIds()`。
- 当批量修改或追加内容包含该扩展的 `ext` 片段或 `Ext` VFX 时，宿主会自动将该扩展记入项目的 `metadata.requires`。

### 4.4 `api.project`

- `addRequirement(range?)` / `removeRequirement()`：显式向当前项目 `metadata.json` 增删扩展依赖。
- `importAsset(kind, sourcePath)`：导入本地文件到当前项目（`kind`: `'backgrounds' | 'voices' | 'effects'`）。
- `importAssetBytes(kind, fileName, bytes)`：直接导入内存文件。
- `renameAsset(kind, oldKey, newKey)` / `deleteAsset(kind, key)` / `getAssetReferences(kind, key)`：管理项目素材并查看剧情引用。
- `registerModel(modelId, key?, name?)`、`getAssets()`、`setAssets(assets)`、`getStory()`、`setStory(story)`：管理项目模型、素材和剧情。素材变更会刷新当前编辑器并触发 `assets:change`。

### 4.5 项目、模型与归档

- `api.projects.list/create/rename/delete(...)`：查询与管理项目；变更触发 `projects:change`。
- `api.projects.getMetadata(name)`、`updateMetadata(name, patch)`、`setPinned(name, pinned)`：读取项目元数据，局部更新标题、置顶状态或扩展依赖。patch 只接受 `title`、`pinned`、`requires`；`requires: null` 清除依赖，应用生成的字段和未来版本未知字段不会被扩展覆盖。
- `api.models.list/import/rename/delete/getReferences(...)`：管理全局模型库。
- `api.onlineModels.list(refresh?)` / `preparePreview(model)` / `download(model)`：查询、准备预览资源并下载 Sekai.best 在线模型；`onProgress(handler)` 订阅下载进度并返回可调用的 disposer，扩展停用时也会自动解绑。
- `api.archives.inspect(path)` / `import(path, 'rename' | 'replace')` / `export(projectName, destinationPath)`：检查、导入和导出 `.sest` 项目归档。
- `api.app.getVersion()`、`getLanguage()`、`getPlatform()`：读取应用版本、当前语言和运行平台（`desktop` / `android` / `ios` / `web`）。

### 4.6 `api.events`

- `api.events.on(event, listener)` 支持订阅：
  - `'project:open'`、`project:close`、`project:metadata:change`
  - `'story:change'`、`'selection:change'`
  - `'playback:state'`
  - `'extensions:change'`
  - `'storage:change'`（跨窗口广播：在主窗口保存设置/存储后，已打开的编辑器与播放器窗口会立即收到通知）

### 4.7 `api.storage` 与 `api.settings`

- `api.storage.extension`：按扩展全局持久化的异步 KV 存储（`get` / `set` / `delete` / `keys` / `getAll`）。
- `api.storage.project(projectName?)`：按扩展 + 项目隔离的异步 KV 存储（默认指向当前项目）。
- `api.settings`：读写由 `api.register.settings` 声明的配置项（带默认值回退）。

### 4.8 `api.ui`

- `api.ui.notify(message, { variant?: 'info' | 'success' | 'error' })`：弹出宿主 Toast 通知。
- `api.ui.confirm({ title, description?, confirmLabel?, cancelLabel? })`：确认对话。
- `api.ui.openDialog({ title, description?, size?: 'sm' | 'md' | 'lg', mount })`：打开宿主风格的扩展弹窗。通知与确认在 main/editor/player 三种窗口均由宿主 UI 承载，确认会显示说明与自定义按钮文字。
- `api.ui.pickFile({ accept? })` / `pickFiles({ accept? })`：通过系统 WebView 文件选择器读取文件字节；返回 `{ name, type, size, bytes }`，不暴露路径。
- `api.ui.saveFile(fileName, bytes, mimeType?)`：通过浏览器下载机制保存字节内容。

### 4.9 `api.net`（无 CORS 限制）

- `api.net.fetch(url, { method?, headers?, body?, responseType?: 'text' | 'bytes', timeoutMs?, signal? })`：经由 Rust 后端 `reqwest` 发起 HTTP/HTTPS 请求，不受 WebView CORS 限制（默认超时 120s，最高 300s）。`body` 支持字符串、`Uint8Array` 和 `ArrayBuffer`；二进制响应使用 `responseType: 'bytes'`，响应提供 `bytes()` / `arrayBuffer()`，原有 `text()` / `json()` 保持兼容。
- `api.net.fetchStream(url, init, { onHeaders?, onChunk })`：流式 HTTP 请求（适用于 LLM SSE 流式输出）。`responseType: 'bytes'` 时使用 `onBytes(Uint8Array)` 接收二进制分块（单次流累计最多 64MB）；文本模式使用 `onChunk(string)`。两种模式都支持 `AbortSignal`，二进制模式必须提供 `onBytes`。

### 4.10 `api.pixi`

- 直接暴露宿主使用的 `pixi.js` 命名空间，编写自定义 VFX 或舞台渲染扩展时请直接使用 `api.pixi`，**不要**自行打包一份 `pixi.js`。

---

## 5. UI 契约：Design Token 与具名 Slot

宿主的内部 Tailwind 类名、React 组件树与 store 结构**不是公开契约**，未来版本可能随时调整。扩展 UI 请依赖以下稳定契约：

### 5.1 具名 Slot（`data-ext-slot`）

- `main.sidebar.footer`：主窗口侧栏底部
- `editor.toolbar.actions`：编辑器顶部工具栏右侧
- `editor.sidebar.footer`：编辑器左侧大纲/素材栏底部
- `editor.inspector.footer`：编辑器右侧属性检查器底部
- `editor.preview.overlay`：编辑器预览舞台叠层（`pointer-events-none` 容器，交互元素可自行开启 `pointer-events: auto`）
- `player.overlay`：播放器舞台叠层

### 5.2 稳定 CSS 变量（Design Tokens）

可安全在自定义 CSS 中使用：
`--background`、`--foreground`、`--card`、`--card-foreground`、`--popover`、`--popover-foreground`、`--primary`、`--primary-foreground`、`--secondary`、`--secondary-foreground`、`--muted`、`--muted-foreground`、`--accent`、`--accent-foreground`、`--destructive`、`--destructive-foreground`、`--border`、`--input`、`--ring`、`--radius`、`--sidebar`、`--sidebar-foreground`、`--sidebar-primary`、`--sidebar-primary-foreground`、`--sidebar-accent`、`--sidebar-accent-foreground`、`--sidebar-border`、`--sidebar-ring`。

---

## 6. 依赖管理建议

1. **第三方 npm 包**：在构建扩展时用 `esbuild` / `tsup` / `vite` 将源码和第三方依赖打包（bundle）成单文件 ESM（或相对路径分包 `./chunk.js`）再打入 `.mssx`。
2. **扩展间共享代码**：通过 `manifest.require` + `activate` 返回 `{ exports }` + `api.meta.getExports(id)` 共享。
3. **Pixi.js**：直接使用 `api.pixi`（打包工具中将 `pixi.js` 排除或直接使用 `api.pixi`），避免多实例冲突和包体膨胀。

---

## 7. 项目兼容性与无损降级

- 当项目使用了某扩展提供的 `ext` 片段或 `Ext` VFX，且其他用户打开项目时未安装/未启用该扩展或版本不兼容：
  - 编辑器会提示缺失的扩展清单（来自 `metadata.requires`）；
  - 剧情照常可打开与保存，扩展片段在属性面板中以占位形态展示并**原样保留原始 `data`**；
  - 播放器遇到缺失的扩展片段或扩展 VFX 时安全跳过，不中断播放。

---

## 8. 许可证与行为准则

- **许可证由你决定**：扩展的代码可以闭源，可以使用任何许可证，也可以不附许可证。[POMOLA 协议](../POMOLA-CN.md)不对扩展代码设置许可要求（这不涉及 GPL v3 本身的义务）。
- **你保留扩展的全部权利**：发布扩展不会使你成为维护团队成员、权利人或 [POMOLA 协议](../POMOLA-CN.md)的当事人。扩展及其提供的内容（特效、片段、界面、素材等）属于第三方内容，不在 POMOLA 的授权范围内。
- **禁止损害用户**：扩展以完全信任方式运行，拥有与软件相同的访问权限。扩展不得破坏用户的计算机系统或其中的数据，不得入侵或未经授权访问系统、账号或数据，也不得有其他恶意行为，例如植入恶意软件，或者秘密收集、外传用户数据。
- 维护团队可以在其所管理的仓库、社区和服务中移除或拒绝收录违反上述规则的扩展。

完整条款见 [POMOLA 协议](../POMOLA-CN.md)（英文版 [POMOLA.md](../POMOLA.md)）第二部分第 4 节。
