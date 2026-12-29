# CytoGlint 流式细胞分析

[English](../README.md) · [Docker 部署](docker.md#简体中文) · [桌面预览版](../desktop/README.md#简体中文) · [文件兼容性](compatibility.md) · [参与贡献](../CONTRIBUTING.md)

CytoGlint 支持导入 FCS、交互圈门、补偿、群体统计、批量复核和报告导出。可以只运行浏览器版，也可以部署服务端，使用个人空间、云盘导入、项目版本和受支持的 NCF 工作流。

![使用合成数据展示 CytoGlint 圈门与群体统计](images/workbench.png)

*图中展示的是含 35,720 个事件的合成样本。*

## 分析与比较

- 在散点图、密度图和直方图中查看事件，调整坐标变换并预览补偿结果。绘图可以抽样，门计数使用完整分析群体。
- 嵌套门或组合逻辑门，分别查看事件数、占父群比例和占全部事件比例。
- 将样本拖到另一样本或 specimen 行的中央，会立即替换目标的图、门和补偿。门色和标签位置随来源一起应用，目标保留原始事件和补偿后增益，统计值按各目标重新计算。可在当前工作区撤销整次拖放。
- 导出图、群体统计表、事件子集或报告。保存项目可保留后续编辑所需的信息。

## 选择运行方式

- [桌面预览版](../desktop/README.md)可在本机处理 FCS 和保存项目。通过“文件 → 连接服务器”可另外打开自建服务，使用账户、项目库及支持的 NCF 工作流。
- 服务端可使用 [Docker Hub 的 Linux/amd64 镜像](https://hub.docker.com/r/duansq/cytoglint/tags)。生产部署请按[镜像部署指南](docker.md#从-docker-hub-部署)核对并固定镜像摘要。也可按下方步骤从源码构建。
- 仅试用浏览器工作台可按下方步骤启动开发服务。

## 从源码启动服务

新安装需准备 Git、Docker 和 Docker Compose 插件。在空数据卷上只初始化一次管理员。已有实例请先[备份数据并按升级步骤操作](docker.md#维护)。

```sh
git clone https://github.com/zerostwo/CytoGlint.git
cd CytoGlint
docker compose build web
docker compose run --rm web init admin
docker compose up -d --wait
```

按提示设置密码，随后访问 [127.0.0.1:9118](http://127.0.0.1:9118) 登录。默认仅监听本机回环地址。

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
