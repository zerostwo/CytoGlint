"use strict";
const { app, BrowserWindow, Menu, dialog, protocol, session } = require("electron");
const { readFile } = require("node:fs/promises");
const path = require("node:path");
const { local, serverOrigin, allowed, resource } = require("./policy.cjs");

protocol.registerSchemesAsPrivileged([{
  scheme: "cytoglint",
  privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true },
}]);

const csp = "default-src 'none'; script-src 'self' 'wasm-unsafe-eval'; style-src 'self' 'unsafe-inline'; " +
  "img-src 'self' data: blob:; worker-src 'self' blob:; connect-src 'self' blob:; " +
  "font-src 'self' data:; frame-ancestors 'none'; base-uri 'none'; form-action 'self'";
const mime = {
  ".html": "text/html; charset=utf-8", ".js": "text/javascript", ".css": "text/css",
  ".wasm": "application/wasm", ".svg": "image/svg+xml",
};
async function serve({ url, method }) {
  const file = resource(url);
  if (!file || method !== "GET") return new Response(null, { status: 404 });
  try {
    const body = await readFile(path.join(__dirname, "web", file));
    return new Response(body, { headers: {
      "Content-Type": mime[path.extname(file)], "Content-Security-Policy": csp,
      "X-Content-Type-Options": "nosniff",
    } });
  } catch {
    return new Response(null, { status: 404 });
  }
}

const i18n = (en, zh) => app.getLocale().startsWith("zh") ? zh : en;
const sessions = new Map();
function partition(origin) {
  if (sessions.has(origin)) return sessions.get(origin);
  // Hosted credentials never enter the local workspace. A server session
  // is shared across its own windows only and expires when the app exits.
  const isolated = session.fromPartition(origin === local ? "persist:workbench" : "server-" + sessions.size);
  if (origin === local) isolated.protocol.handle("cytoglint", serve);
  isolated.webRequest.onBeforeRequest(({ url }, done) => {
    const inner = url.startsWith("blob:") ? url.slice(5) : url;
    done({ cancel: !allowed(inner, origin) && !url.startsWith("data:") && url !== "about:blank" });
  });
  const can = (wc, permission) => !!wc && allowed(wc.getURL(), origin) && permission === "clipboard-sanitized-write";
  isolated.setPermissionCheckHandler((wc, permission) => can(wc, permission));
  isolated.setPermissionRequestHandler((wc, permission, respond) => respond(can(wc, permission)));
  sessions.set(origin, isolated);
  return isolated;
}

function preferences(origin) {
  return { session: partition(origin), nodeIntegration: false, contextIsolation: true,
    sandbox: true, webSecurity: true, webviewTag: false, navigateOnDragDrop: false };
}

function protect(win, origin) {
  const wc = win.webContents;
  const caption = origin === local ? i18n("Local", "本地") : origin;
  win.setTitle("CytoGlint  ·  " + caption);
  win.on("page-title-updated", event => event.preventDefault());
  for (const event of ["will-navigate", "will-redirect"]) {
    wc.on(event, (e, url) => { if (!allowed(url, origin)) e.preventDefault(); });
  }
  wc.setWindowOpenHandler(({ url }) => allowed(url, origin)
    ? { action: "allow", overrideBrowserWindowOptions: { webPreferences: preferences(origin) } }
    : { action: "deny" });
  wc.on("did-create-window", child => protect(child, origin));
  const confirm = () => dialog.showMessageBoxSync(win, {
    type: "question", defaultId: 0, cancelId: 0,
    buttons: [i18n("Keep working", "继续工作"), i18n("Close window", "关闭窗口")],
    message: i18n("Close this analysis?", "关闭当前分析？"),
    detail: i18n("Changes you have not saved or exported will be lost.", "未保存或导出的改动将丢失。"),
  }) === 1;
  if (origin === local) {
    // Standalone files have no server autosave.
    win.on("close", event => { if (!confirm()) event.preventDefault(); });
  }
  wc.on("will-prevent-unload", event => {
    if (origin === local || confirm()) event.preventDefault();
  });
}

function workspace(origin = local) {
  const win = new BrowserWindow({ width: 1440, height: 900, minWidth: 840, minHeight: 520,
    backgroundColor: "#edf2f7", webPreferences: preferences(origin) });
  protect(win, origin);
  win.loadURL(origin + "/").catch(() => {
    if (!win.isDestroyed()) dialog.showErrorBox("CytoGlint", i18n(
      "Cannot open " + origin + ". Check the address and server availability.",
      "无法打开 " + origin + "。请检查地址和服务状态。"));
  });
}

function connect() {
  const parent = BrowserWindow.getFocusedWindow();
  const win = new BrowserWindow({ parent: parent || undefined, modal: !!parent,
    width: 535, height: 300, resizable: false, title: "CytoGlint", webPreferences: preferences(local) });
  if (process.platform !== "darwin") win.setMenuBarVisibility(false);
  const wc = win.webContents;
  wc.setWindowOpenHandler(() => ({ action: "deny" }));
  wc.on("will-navigate", (event, url) => {
    event.preventDefault();
    if (resource(url) !== "connect.html") return;
    let origin;
    try {
      origin = serverOrigin(new URL(url).searchParams.get("server"));
    } catch {
      dialog.showMessageBoxSync(win, { type: "warning", message: i18n(
        "Enter an HTTPS origin or a local address, without path or credentials.",
        "请输入 HTTPS 站点或本机地址，请勿添加路径或账户信息。") });
      return;
    }
    win.close();
    workspace(origin);
  });
  win.loadURL(local + "/connect.html");
}

app.whenReady().then(() => {
  const mac = process.platform === "darwin";
  Menu.setApplicationMenu(Menu.buildFromTemplate([
    ...(mac ? [{ role: "appMenu" }] : []),
    { label: i18n("File", "文件"), submenu: [
      { label: i18n("New local window", "新建本地窗口"), accelerator: "CmdOrCtrl+Shift+N", click: () => workspace() },
      { label: i18n("Connect to server…", "连接服务器…"), accelerator: "CmdOrCtrl+Shift+O", click: connect },
      { type: "separator" }, { role: "close" }, ...(!mac ? [{ role: "quit" }] : []),
    ] },
    { label: i18n("Edit", "编辑"), submenu: ["cut", "copy", "paste", "selectAll"].map(role => ({ role })) },
    { label: i18n("View", "视图"), submenu: ["resetZoom", "zoomIn", "zoomOut", "togglefullscreen"].map(role => ({ role })) },
    { role: "windowMenu" },
  ]));
  workspace();
  app.on("activate", () => { if (BrowserWindow.getAllWindows().length === 0) workspace(); });
});
app.on("window-all-closed", () => { if (process.platform !== "darwin") app.quit(); });
