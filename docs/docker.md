# Run CytoGlint with Docker Compose

[简体中文](#简体中文) · [Service configuration](hosting.md) · [Project compatibility](compatibility.md)

Use Docker with Linux containers, BuildKit and a recent Docker Compose plugin. Run the commands from the repository root. The first build needs network access for images and dependencies. It compiles both WebAssembly engines, the web app, the native CLI and the NCF readers. The runtime includes Node.js 24, a Python virtual environment and a separate system Python with NumPy for the isolated NCF worker.

## Docker Hub deployment

On pushes to main, [GitHub Actions](../.github/workflows/docker.yml) builds one Linux/amd64 image and tests it against disposable storage before publishing `duansq/cytoglint:sha-<12 commit characters>` and `latest`. The Docker Hub credential is a GitHub environment secret named `DOCKERHUB_TOKEN` in the main-only `dockerhub` environment. Publishing does not restart servers. Check the successful run for the desired commit and compare its digest against Docker Hub.

For a fresh instance, use a private directory owned by the deployment user. Copy [compose.production.yml](../docker/compose.production.yml) there as `docker-compose.yml`. Use a recent Compose plugin with raw env-file support. Set `tag` to the tested commit tag. Run as a non-root user with Docker access.

```sh
umask 077
mkdir -m 700 data previous
touch service.env
digest=$(docker buildx imagetools inspect "duansq/cytoglint:$tag" --format '{{.Manifest.Digest}}')
printf '%s\n' "$digest"
```

After verifying the digest, create the configuration once, in an empty deployment directory with no existing `.env` or account.

```sh
printf 'CYTOGLINT_DIGEST=%s\nCYTOGLINT_UID=%s\nCYTOGLINT_GID=%s\n' "$digest" "$(id -u)" "$(id -g)" > .env
docker compose config --quiet
docker compose pull web
docker compose run --rm web init admin
docker compose up -d --no-build --wait
```

The service listens on loopback port 9118 by default. Put private connector variables and `FLOW_PUBLIC_HOST` in `service.env`, one unquoted assignment per line. For the DAV source, explicitly set `FLOW_ROOT=` and preserve the original DAV identity and cloud key. For an existing installation, stop writes, back up the entire state and configuration, copy the state into `data/` with modes and owner intact, verify databases and referenced files, and skip `init`. The read-only `previous/` directory can retain old `assets/` and `wasm/` subdirectories for already open tabs. Keep all application data and secrets out of this static directory.

For upgrades, save all sessions and finish transfers first. Record the running digest and keep an independent backup. Change only `CYTOGLINT_DIGEST` in `.env`, run `docker compose config --quiet`, `docker compose pull web`, then `docker compose up -d --no-build --wait`. Verify login and data after the switch. Restore an earlier digest only with compatible state. Preserve any writes made after the switch before attempting recovery.

## First start

If port 9118 is in use, put `CYTOGLINT_PORT=9120` in a local `.env` file first. Use that port in your browser. Compose sets both the published port and the application's expected local origin.

```sh
docker compose build web
docker compose run --rm web init admin
docker compose up -d --wait
docker compose ps
```

Enter the new owner's password twice when prompted (12–512 characters). Initialization requires an empty volume. Sign in at [127.0.0.1:9118](http://127.0.0.1:9118) and upload files through the library. The default configuration publishes only on IPv4 loopback, mounts no host input folder and disables automatic scanning.

To add a member or change that member's password, use the interactive commands below. The `passwd` action is for members only.

```sh
docker compose run --rm web add researcher
docker compose run --rm web passwd researcher
```

## Offline installation

For another machine with the same CPU architecture, you can transfer an image and the matching `compose.yaml`. On the build machine, choose an unused image name. This example uses Compose project `cytoglint`, which names the image `cytoglint-web:latest`.

```sh
docker compose -p cytoglint build web
docker image save -o "$HOME/cytoglint-web.tar" cytoglint-web:latest
```

Copy the archive and `compose.yaml` into a new directory on the destination. Verify the archive against the sender's checksum, then run the following there. The archive carries only the application. It contains no account or volume data.

```sh
docker image load -i cytoglint-web.tar
export COMPOSE_PROJECT_NAME=cytoglint
docker compose run --rm --pull never web init admin
docker compose up -d --no-build --pull never --wait
```

Keep `COMPOSE_PROJECT_NAME=cytoglint` in that directory's `.env` for subsequent commands. For an offline upgrade, back up first, load the matching new image and repeat the last command. Skip account initialization on existing volumes.

## Operations

- The project-scoped `state` volume at `/var/lib/cytoglint` stores accounts, uploads, databases and saved projects. Keep the same Compose project name across upgrades. Changing the directory name can select a different volume. `docker compose down` keeps the volume. **Adding `-v` deletes the volume.**
- Save work and finish transfers before a restart or upgrade. Some sessions live in memory. Run a single replica with one threaded Gunicorn worker. The container runs as UID/GID 10001 with a read-only root filesystem.
- For a backup, stop the app and copy the complete volume. Keep the archive private and outside the checkout. Test recovery in a separate empty volume with the same image. Keep any external connector keys separately.

```sh
backup=$(mktemp "$HOME/cytoglint-state.XXXXXX") &&
  docker compose stop web &&
  docker compose run --rm --no-deps -T web tar -C /var/lib/cytoglint -czf - . > "$backup" &&
  tar -tzf "$backup" > /dev/null &&
  echo "Checked archive $backup"
docker compose up -d --wait
```

To restore, use a **new empty volume** and a trusted backup. For a recovery test, choose an unused project name and loopback port. Run the commands with the same source version as the backup. Verify login, the library and saved projects in the recovery instance before switching anything over.

```sh
(
  set -e
  export COMPOSE_PROJECT_NAME=cytoglint-recovery CYTOGLINT_PORT=9121
  docker compose build web
  docker compose run --rm --no-deps -T web sh -c \
    'cd "$FLOW_STATE" && test -z "$(ls -A)" && tar -xzf -' < "$backup"
  docker compose up -d --wait
)
```

Visit [127.0.0.1:9121](http://127.0.0.1:9121). Stop the test with `docker compose -p cytoglint-recovery down`. Its volume remains available.

After a verified backup, update the source and run `docker compose up -d --build --wait`. Do not rerun `init`. Avoid opening newer projects with older software.

For a trusted HTTPS reverse proxy on this host, set `FLOW_PUBLIC_HOST` in `.env` to the exact external hostname, preserve its Host header and have the proxy set `X-Forwarded-Proto: https`. Recreate the service after changes. Keep the published port on loopback. Configure optional cloud integrations through a private Compose override following [hosting.md](hosting.md).

If startup fails, run `docker compose logs --tail 80 web`. A missing owner usually means the wrong volume or a skipped initialization step. Check the project name and volume before creating any account. For a standalone check, run `python3 docker/smoke.py` on a machine with Python 3.11+. It builds a uniquely named Compose project, verifies login, account isolation, synthetic FCS and NCF imports, server computation and persistence, then removes its test resources.

## 简体中文

使用支持 Linux 容器、BuildKit 和新版 Docker Compose 插件的 Docker，在仓库根目录执行命令。首次构建需要联网拉取镜像和依赖。构建会编译浏览器与服务端两套 WASM 引擎、网页、原生 CLI 和 NCF 读取工具。镜像内提供 Node.js 24、Python 虚拟环境和供隔离 NCF 进程使用的系统 Python 与 NumPy。

### 从 Docker Hub 部署

参照上方 [Docker Hub 部署步骤](#docker-hub-deployment)。主分支更新后，GitHub Actions 会构建并测试 Linux/amd64 镜像，通过后推送提交标签和 latest。服务器使用已核对的镜像摘要，更新镜像不会自动重启分析服务。

在独立部署目录内使用 [生产配置](../docker/compose.production.yml)，将其命名为 `docker-compose.yml`。同目录下的 `data/` 持久保存完整状态，`previous/` 仅放旧网页的 assets 和 wasm。将 UID、GID、镜像摘要写入 `.env`，域名和私密连接参数单独放在 `service.env`，不加引号。DAV 来源要保留原来的用户、目录和云密钥，并设置 `FLOW_ROOT=`。迁移已有数据时不要再次初始化。

升级前保存工作、结束传输并备份。核对指定提交的镜像摘要，更新 `.env` 中的 `CYTOGLINT_DIGEST`，再执行 `docker compose pull web` 和 `docker compose up -d --no-build --wait`。核对登录、项目和样本后再使用。回退前保护新写入的数据，并确认数据格式兼容。

### 首次启动

若 9118 端口已占用，先在本地 `.env` 文件中设置 `CYTOGLINT_PORT=9120`，访问时也使用这个端口。Compose 会同时调整端口映射和应用对本机来源的校验。

```sh
docker compose build web
docker compose run --rm web init admin
docker compose up -d --wait
docker compose ps
```

按提示输入两次所有者密码，长度为 12 至 512 个字符。初始化只能在空数据卷中执行一次。登录 [127.0.0.1:9118](http://127.0.0.1:9118) 后从文件库上传文件。默认只开放本机 IPv4 回环端口，不挂载主机输入目录，自动扫描关闭。

添加成员用 `docker compose run --rm web add researcher`，修改该成员密码用 `docker compose run --rm web passwd researcher`。两者都交互输入密码。`passwd` 仅适用于成员。

### 离线安装

在相同 CPU 架构的机器间，可按上方 [Offline installation](#offline-installation) 的命令将应用镜像和对应的 `compose.yaml` 一起转移。示例通过项目名 `cytoglint` 生成镜像 `cytoglint-web:latest`。确认名称未占用，在目标机新目录内核对归档校验值后加载。镜像不包含账户或数据卷。

```sh
docker image load -i cytoglint-web.tar
export COMPOSE_PROJECT_NAME=cytoglint
docker compose run --rm --pull never web init admin
docker compose up -d --no-build --pull never --wait
```

请在此目录的 `.env` 保留 `COMPOSE_PROJECT_NAME=cytoglint`，确保后续使用同一项目。离线升级时先备份，再加载新镜像并重复最后一条命令。已有卷跳过初始化。

### 维护

- 项目专属的 `state` 卷挂载到 `/var/lib/cytoglint`，保存账户、上传文件、数据库和已保存项目。升级时保持 Compose 项目名一致，修改目录名可能选中另一个卷。`docker compose down` 会保留卷，**加上 `-v` 会删除卷**。
- 部分会话保存在内存，重启或升级前请先保存工作并完成传输。保持单个容器、一个多线程 Gunicorn 工作进程。容器以 UID/GID 10001 运行，根文件系统只读。
- 使用上方 [Operations](#operations) 的备份命令停服、打包整个数据卷并检查归档。将归档保存在仓库外的私有位置，用相同镜像和另一个空卷试恢复。外部连接密钥另行保管。
- 上方恢复示例在独立项目 `cytoglint-recovery` 的空卷中解包可信备份。先确认项目名和端口未占用，使用备份时的源码版本。访问 [127.0.0.1:9121](http://127.0.0.1:9121) 验证登录、文件库和项目，再决定是否切换。执行 `docker compose -p cytoglint-recovery down` 可停止测试并保留恢复卷。
- 确认备份后更新源码，执行 `docker compose up -d --build --wait`。无须再次初始化，避免使用旧软件写入新版项目。
- 若使用同机可信 HTTPS 反向代理，在 `.env` 中将 `FLOW_PUBLIC_HOST` 设为准确的外部主机名。代理需保留 Host 并设置 `X-Forwarded-Proto: https`，宿主机端口仍限本机。修改后重新创建服务。可选云连接通过私有 Compose 覆盖文件配置，参见[托管说明](hosting.md)。

启动失败时查看 `docker compose logs --tail 80 web`。若提示缺少所有者，请先核对项目名、数据卷及初始化步骤。需要单独验收时，在装有 Python 3.11 及以上版本的机器执行 `python3 docker/smoke.py`。脚本创建随机命名的独立项目，验证登录、账户隔离、合成 FCS 与 NCF 导入、服务端计算和数据持久化，结束后清理测试资源。
