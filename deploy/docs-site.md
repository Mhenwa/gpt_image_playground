# docs.mhenwa.cc 更新方式

2026-10-03 已核验并修复自动构建。文档站与 draw.mhenwa.cc 分别部署在不同服务器上。

| 项目 | 位置 |
|------|------|
| 源站服务器 | `47.253.162.152` |
| 本机 SSH 别名 | `srv-sub2api-152` |
| Nginx 配置 | `/etc/nginx/conf.d/docs.mhenwa.cc.conf` |
| 文档源码 | `/opt/mkdocs-docs` |
| Markdown 页面 | `/opt/mkdocs-docs/docs` |
| 标题、主题与导航 | `/opt/mkdocs-docs/mkdocs.yml` |
| 构建与发布脚本 | `/opt/mkdocs-docs/build.sh` |
| 自动构建入口 | `/usr/local/sbin/mkdocs-build-on-change` |
| 文件变化监听 | `mkdocs-build.path` |
| 递归变化检查 | `mkdocs-build.timer`，每 60 秒检查一次 |
| 线上静态文件 | `/opt/web/docs` |
| 上一次发布备份 | `/opt/web/docs.previous` |

站点使用 Material for MkDocs，构建镜像为 `squidfunk/mkdocs-material:9.7.7`。公网 DNS 返回 Cloudflare 边缘地址，不能将其当作源站 IP。该源码目录目前没有 Git 仓库或 remote，内容通过 SSH 编辑，或从本机使用 SFTP/SCP 上传。

## 当前页面

- `index.md`：首页，目前包含站点初始骨架与编辑方式说明。
- `getting-started-with-codex.md`：在 Codex 中使用中转站对话。
- `getting-started-with-imagegen.md`：在 Codex 中使用中转站生图。
- `image-playground-intro.md`：GPT Image Playground 简介。
- `image-playground-new-api.md`：使用中转站配置 GPT Image Playground。
- `image-playgroud-chatgpt2api.md`：使用原生图站配置 GPT Image Playground。
- `getting-started.md`：存在但未加入当前导航。

## 自动构建与故障检查

保存 `mkdocs.yml` 或 `docs` 目录直接子文件后，`mkdocs-build.path` 会触发构建，入口脚本等待 3 秒合并连续保存。原 `.path` 不递归监听子目录，因此另有 `mkdocs-build.timer` 每 60 秒检查全部文档与资源的内容指纹，覆盖深层图片、文档的新增、修改和删除。

只有源码指纹变化才执行 Docker 构建；成功发布后才更新 `/var/lib/mkdocs-build/published.sha256`。构建失败时保留旧网站与旧指纹，后续检查会重试。首页必须保存在 `/opt/mkdocs-docs/docs/index.md`，不能放入 `docs/assets/images`；缺少或为空时，构建脚本会明确报错并保留旧站点。

2026-10-03 排查发现，首页源码出现在 `docs/assets/images/index.md`，导航仍引用根目录的 `index.md`。10 月 2 日 19:56 后的自动构建有触发，但生成目录没有根 `index.html`，被发布校验拒绝。已备份并恢复首页位置，补充递归内容检查，验证了自动发布和深层资源新增、删除。修复备份位于 `/opt/mkdocs-backups/repair-20261003-140617`，包含修复前的源码、静态网站和构建配置。

检查服务与日志：

```sh
systemctl status mkdocs-build.path mkdocs-build.timer mkdocs-build.service --no-pager
journalctl -u mkdocs-build.service -n 40 --no-pager
systemctl list-timers mkdocs-build.timer --no-pager
```

`mkdocs-build.service` 是一次性服务，成功后显示 `inactive (dead)` 是正常现象，应同时确认 `status=0/SUCCESS`；`.path` 应为 `active (waiting)`，`.timer` 应为 `active (waiting)`。

## 发布操作手册

登录源站：

```sh
ssh srv-sub2api-152
```

以下命令在服务器上运行。先备份源码：

```sh
cp -a /opt/mkdocs-docs "/opt/mkdocs-docs.backup-$(date +%Y%m%d-%H%M%S)"
```

在 `/opt/mkdocs-docs/docs/` 新建 `draw-guide.md` 并用 Markdown 编写内容。图片可以放入 `docs/assets/`，在 Markdown 中使用相对路径引用。若在本机编写，可上传文件：

```sh
scp draw-guide.md srv-sub2api-152:/opt/mkdocs-docs/docs/draw-guide.md
```

在 `/opt/mkdocs-docs/mkdocs.yml` 的现有 `nav` 中增加一项：

```yaml
  - 生图平台操作手册: draw-guide.md
```

执行已有构建发布脚本：

```sh
bash /opt/mkdocs-docs/build.sh
```

脚本使用 Docker 构建到临时目录，确认生成的 `index.html` 非空后，将旧线上目录保留为 `/opt/web/docs.previous`，再将新内容移入 `/opt/web/docs`。页面内容更新不需要重启 Nginx，也不需要启动长期运行的 MkDocs 容器。上述页面发布后的地址为 `https://docs.mhenwa.cc/draw-guide/`。

`/opt/web/docs.previous` 只保留上一次发布，下一次发布会替换它；源码备份应另行保留。检查页面时如看到旧内容，可强制刷新，必要时再核查 Cloudflare 缓存。

## 恢复上一版静态页面

先确认 `/opt/web/docs.previous/index.html` 存在且非空，再执行：

```sh
test -s /opt/web/docs.previous/index.html && \
mv /opt/web/docs "/opt/web/docs.failed-$(date +%Y%m%d-%H%M%S)" && \
mv /opt/web/docs.previous /opt/web/docs
```

恢复静态页面不会恢复 Markdown 源码；如需恢复源码，从单独的源码备份中取回对应文件。
