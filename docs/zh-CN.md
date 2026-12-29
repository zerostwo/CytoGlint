# CytoGlint 流式细胞分析

CytoGlint 支持导入 FCS、交互圈门、补偿、群体统计、批量复核和报告导出。可以只运行浏览器版，也可以部署服务端，使用个人空间、云盘导入、项目版本和受支持的 NCF 工作流。

## 选择运行方式

- [桌面预览版](../desktop/README.md)可在本机处理 FCS 和保存项目。通过“文件 → 连接服务器”可另外打开自建服务，使用账户、项目库及支持的 NCF 工作流。
- [Docker Compose](docker.md#简体中文) 可从源码启动完整服务，默认监听本机 9118 端口。只在全新卷上初始化一次管理员。更换版本前请备份数据卷。
- 仅试用浏览器工作台可按下方步骤启动开发服务。

## 在本地试用

建议使用 Linux、Node.js 24、npm、Python 3.11 或更新版本、Rust stable 和 C 编译器。在项目根目录执行以下命令。

```sh
rustup target add wasm32-unknown-unknown
cargo install wasm-bindgen-cli --version 0.2.129 --locked
npm ci
npm run build:engines
python3 scripts/prepare-fixtures.py
npm run dev
```

打开 [127.0.0.1:5173](http://127.0.0.1:5173)，选择生成的 `fixtures/mock-paired.fcs` 试用。构建正式网页用 `npm run build`。需要上传、账户或服务器保存时，请看[服务端设置](hosting.md)。

## 使用范围

- 真实样本、账户、项目库和授权信息请放在仓库之外。请勿将其提交至公开的 Issue、PR 或测试目录。
- 群体候选需要人工复核。NCF 读取有格式边界，请保留原件并核对门、事件数和变换。
- 老版本的文件扩展名、项目标记、历史签名和浏览器存储键保留。请阅读[兼容性说明](compatibility.md)，避免旧版本重新保存新项目。

本项目采用 [GPL-3.0-only](../LICENSE)。
