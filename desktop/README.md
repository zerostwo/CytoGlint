# CytoGlint desktop preview

[简体中文](#简体中文) · [Docker Compose](../docs/docker.md)

Unpack the whole folder and keep the supporting files together. Open `CytoGlint.app` on macOS or `CytoGlint.exe` on Windows x64. These development builds have no installer or automatic updater. macOS bundles use ad hoc signing only. They have no Developer ID signature or Apple notarization. Windows builds are unsigned. An operating system may block a preview. For public distribution, follow the [Electron signing guide](https://www.electronjs.org/docs/latest/tutorial/code-signing) and verify the release on the target OS.

- The local window loads its own browser workbench and WASM engine. Import FCS files, draw gates and save or open supported project files without a server. Save before closing. Files are exported to disk. There is no local service or automatic upload.
- **File → Connect to server…** (Ctrl/Cmd+Shift+O) opens a separate window for the hosted library, accounts, saved revisions and supported NCF workflows. Enter the root address of a trusted CytoGlint server. Use HTTPS or HTTP on loopback, e.g. `http://127.0.0.1:9118`. For other ports use the actual published port. Uploading files in a server window sends those files to that server.
- Each server origin has an in-memory session shared by its windows until the app quits. Local preferences are stored separately. Cross-origin navigation, requests and popups are blocked. Use a regular browser for third-party sign-in or external links.

## Build from source

Use Node.js 24 and the Rust/WASM prerequisites in the [root README](../README.md). Run these commands in the repository root. On Linux, put the Apple codesign CLI `rcodesign` on PATH or set `RCODESIGN` to its executable path for macOS cross-builds. Native macOS builds use `codesign`. Use a host that preserves symlinks for macOS bundles.

```sh
npm ci
npm run build:engines
npm --prefix desktop ci
npm --prefix desktop test
npm --prefix desktop run package -- darwin-arm64 darwin-x64 win32-x64
```

The default target is the host platform and architecture. Linux x64 is also supported for integration testing. The build stages only the app shell, license, generated assets, favicon and pinned browser engine. It writes unpacked applications to `output/desktop`. Set `CYTOGLINT_OUTPUT` to a fresh directory to retain older builds. For offline Electron runtimes, set `ELECTRON_ZIP_DIR` to a directory containing the official `electron-v45.8.2-<platform>-<arch>.zip` files. The script checks their SHA-256 values. Archive the full application directory with file modes and symbolic links intact.

For the Linux smoke check, prepare synthetic fixtures with `python3 scripts/prepare-fixtures.py` in a clean checkout. Make Playwright available to Node, then run on a display or under Xvfb.

```sh
npm --prefix desktop run package -- linux-x64
xvfb-run -a node desktop/smoke.cjs output/desktop/CytoGlint-linux-x64/CytoGlint
```

The check creates a temporary profile, imports the synthetic FCS, draws a gate, saves, undoes and reopens the project. It also tests the connection window against a disposable loopback endpoint. Before distributing, repeat the workflow on the actual macOS and Windows targets, including signing checks, close confirmation, file dialogs and a real hosted login.

## 简体中文

完整解压后，macOS 打开 `CytoGlint.app`，Windows x64 打开 `CytoGlint.exe`。请保留同目录的依赖文件。预览版没有自动更新。macOS 仅有临时签名，尚未使用开发者证书签名或公证。Windows 版本未签名，系统可能拦截。

本地窗口可离线导入 FCS、圈门、保存或重新打开项目。关闭前请保存。使用“文件 → 连接服务器…”（Ctrl/Cmd+Shift+O）输入可信站点的 HTTPS 根地址，或本机 Docker 的 HTTP 地址，例如 `http://127.0.0.1:9118`。服务窗口另行登录，支持账户、项目库和受支持的 NCF 工作流。本地文件不会自动上传。在服务窗口上传的文件会交给该服务器处理。

每个服务器的登录会话独立，退出应用后清除。第三方登录和外部链接请用普通浏览器处理。上方构建命令在项目根目录执行，输出为可解压运行的应用目录。分发前需在目标系统验证签名与交互。
