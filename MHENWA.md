# Mhenwa 定制版

本 fork 基于 [CookSleep/gpt_image_playground](https://github.com/CookSleep/gpt_image_playground) 的 v0.7.14，保留原项目与 MIT 许可。本次定制版本为 `0.7.14-mhenwa.20261201.1`，对应部署补丁 `20261201-01`；保留 `20261003-05` 的 API 设置、Agent 和渐进预览定制。

## 当前定制功能

- 从 `api.mhenwa.cc` 或 `apihk.mhenwa.cc` 的 New API 内嵌入口打开时，通过校验来源、父窗口及随机会话标识的握手自动配置专用生图服务，默认使用非流式传输并请求 Base64（`b64_json`）图片，仍可在设置中手动切换。Key 不进入链接和浏览器持久化设置；每个中转站账户的内嵌图片与历史使用独立数据库，不修改独立站原有 Key、配置或记录。额外可信 HTTPS 父源可通过构建时 `VITE_NEWAPI_PARENT_ORIGINS`（逗号分隔）显式指定。
- 每次打开页面，当前服务的 API Key 为空或只有空格时，自动弹出简洁的配置引导，默认只显示 API Key；生图与对话独立 Key、地址、服务商、代理和其他选项统一通过一个无边框的「高级选项」文字入口展开，文字颜色和字重与字段标签一致，左侧箭头随展开状态转动。已保存 API 地址也会提示；稍后设置后再次打开或刷新会继续提示，保存或导入 Key 后不再弹出。
- 配置引导的欢迎文案提供「详细配置查看手册」链接，在新标签页打开 `https://docs.mhenwa.cc/image-playground-intro/`。
- 提供两个 API 服务预设：默认的 Mhenwa 图片服务，以及 ChatGPT2API 图片服务。在设置的当前配置中切换，也可以从引导的高级选项中选择服务；各自保存自己的 Key。两者默认生图模型均为 `gpt-image-2`，Agent 对话模型分别为 `gpt-6-sol` 和 `gpt-5.6`；ChatGPT2API 的代理请求通过独立路径转发到 `image2.mhenwa.cc`。
- OpenAI 兼容服务默认开启流式传输，画廊和 Agent 共用此开关。两个预设升级时更新流式默认值与旧默认对话模型，保留 Key 和自定义模型；升级后手动关闭流式传输，刷新仍会保留。
- ChatGPT2API 不支持标准函数工具；对话请求采用受校验的 JSON 工具计划，转换后由应用执行单张、批量生图或续轮，工具结果作为普通消息回传。普通问候不提交生图工具，流式响应中的计划 JSON 不会显示给用户。旧预设自动升级为混合模式，保留用户 Key 和自定义模型。
- API 总配置分为「全局配置 / 画廊配置 / Agent 配置」。服务地址、代理和超时只配置一次，各用途的模型与调用方式独立。
- 共用 API Key 下方提供无边框的「高级选项」，可分别保存生图 API Key 和对话 API Key。引导弹窗将独立 Key 合并到连接设置的同一个高级选项中。两个独立 Key 都已填写时，共用 Key 输入框禁用并显示「已在高级选项中单独设置生图与对话API」；清空任一独立 Key 后恢复共用 Key 输入及原有值。未单独填写的用途回退到共用 Key；共用 Key 也可以留空。画廊和混合 Agent 生图使用生图 Key，Agent 对话及标题使用对话 Key。原生 Responses Agent 整个请求使用对话 Key；两种 Key 分开时选择混合模式。密钥按服务分别保存，默认分享链接不包含任何密钥。
- 保存 API Key 后，主输入栏的模型选择器自动使用当前服务的 `/models` 获取模型；打开画廊配置或 Agent 配置时也会自动拉取。支持搜索、刷新与手动填写未列出的模型 ID，开启同源代理时也可获取模型列表，拉取列表不会自动替换已选模型。
- 画廊默认使用 Images API，生成和编辑分别请求 `/images/generations`、`/images/edits`。实际请求与任务记录使用输入栏所选图片模型，不被另一用途的模型覆盖。
- Agent 使用独立的对话模型和生图模型。默认混合模式：对话通过 `/responses`，由模型自动选择是否调用生图函数；执行生图函数时使用 Images API。普通聊天不强制生成图片。
- ChatGPT2API 的 Agent 在任务完成后结束当前轮，单独的续轮指令不会重复触发回复；模型反复请求工具时也有轮数限制。多步骤生图可继续执行，停止操作保留已完成的图片。
- Agent 也可选择原生 Responses 模式，通过 `image_generation` 工具生图，或者关闭 Agent。是否计入工具调用费用由 API 服务的计费规则决定。
- Agent 使用 ChatGPT 风格左侧栏，支持新对话、搜索标题及消息、时间分组、重命名和确认删除；桌面可折叠，手机使用抽屉。
- Enter 发送、Shift+Enter 换行，兼容 Ctrl / ⌘ + Enter；输入法候选确认、`@` 图片选择和长按 Enter 不会误发送。
- 画廊和 Agent 不显示审核选项，后续请求使用 `auto`。Agent 不显示或显式指定输出压缩率，使用接口默认值；画廊原有 JPEG 压缩设置保留。
- 修复旧配置迁移、预置更新合并、任务快照和历史恢复的模型隔离。保留已有 Key、会话、草稿与图片，旧任务参数记录不重写。

- 图片响应支持边接收边显示已解码部分，覆盖 SSE 大图片事件、普通 Base64 JSON 和图片链接下载，画廊与 Agent 共用。尚未收到的区域保持空白，后续内容补齐；缩略图预览从顶部显示，避免居中裁剪遮住已收到的部分；中途无法解码的新片段保留上一张可显示的预览，只有完整成图进入最终历史记录。每个 Agent 生图任务只显示一个持续更新的预览，图片链接通过单次请求同时预览和保存。

## 配置方式

设置 → API 配置中选择一个 OpenAI 兼容服务，在全局配置中填写地址与 Key，然后分别配置画廊、Agent 用途即可。Agent 对话模型需要支持 Responses API；混合模式需要支持函数调用，原生模式需要支持 `image_generation` 工具。不能使用 GPT Image 模型充当对话模型。

线上两个服务的预置配置保存在 `deploy/gpt-image-config.mhenwa.json`，发布时挂载到容器的 `/config/gpt-image-config.json`。两个服务的用户 Key 由浏览器分别保存，预置文件不包含密钥。

预置也可以使用一个服务 profile 的 `usage` 字段，例如：

```json
{
  "profiles": [
    {
      "id": "my-service",
      "name": "我的 API 服务",
      "provider": "openai",
      "baseUrl": "https://api.example.com/v1",
      "model": "gpt-image-2",
      "apiMode": "images",
      "isDefault": true,
      "usage": {
        "gallery": {
          "apiMode": "images",
          "model": "gpt-image-2"
        },
        "agent": {
          "mode": "hybrid",
          "textModel": "your-responses-model",
          "imageModel": "gpt-image-2"
        }
      }
    }
  ]
}
```

替换示例地址及模型为实际服务提供的值。预置中的这些值只是默认值；是否锁定仍由部署环境变量决定。不要把真实 API Key 写入公开预置、仓库或分享 URL，让使用者在浏览器中自行填写。

旧版独立 Agent profile 保留兼容；如果它使用不同地址或 Key，不会静默合并到当前服务。界面会说明如何切换为共用服务。

## 开发、验证与部署

```sh
npm ci
npm run build
npm test
npm run dev
```

完整 Docker 部署使用原项目的多阶段构建文件：

```sh
docker build -f deploy/Dockerfile -t gpt-image-playground:mhenwa .
docker run -d --name gpt-image-playground -p 8080:80 gpt-image-playground:mhenwa
```

需要同源 API 代理时，按 README 中的 Docker 环境变量配置 `ENABLE_API_PROXY` 和 `API_PROXY_URL`。代理地址只配置服务基址，认证使用用户填写的 Key；不应把服务器上的生产凭证写入镜像。

`deploy/Dockerfile` 会设置运行时 Vite 占位符，容器启动时再注入代理与预置配置。不要用缺少占位符的普通静态构建直接替换现有 Docker 部署的资源。

`deploy/Dockerfile.mhenwa` 保留了实际部署的静态补丁配方，依赖已核验的基础镜像、预构建的 `dist` 和只包含 `dist` / `deploy` 的专用构建上下文；它不是完整构建入口。自行部署优先使用上述 `deploy/Dockerfile`。

本项目修改完成并通过构建与测试后，默认同步发布到 `https://draw.mhenwa.cc`。部署前核验线上配置并保留可回滚备份，部署后验证网站和本次功能。

当前网站部署在 `43.108.38.169` 的 `/opt/gpt-image-playground`，由 `docker-compose.yml` 中的 `playground` 服务运行。宿主 Nginx 将网站转发到容器的 `127.0.0.1:8788`；本次上线镜像为 `mhenwa/gpt-image-playground:20261003-05`，保留现有环境变量、两个 API 代理和预置配置。Service Worker 缓存标识同步为 `gpt-image-playground-v0.7.14-mhenwa-20261003-05`。回滚资料位于服务器 `/opt/gpt-image-playground/releases/20261003-05`，上一版镜像 `mhenwa/gpt-image-playground:20261003-04` 已保留。

操作手册站 `docs.mhenwa.cc` 部署在 `47.253.162.152`，使用 Material for MkDocs；Markdown 源码位于 `/opt/mkdocs-docs`。具体更新和发布方式见 [文档站更新说明](deploy/docs-site.md)。

运行时仍是静态前端和 Nginx，不新增 Node 或数据库服务。每个浏览器保存自己的设置、图片和历史，不提供共享账号、团队共享画廊或计费后台。

本次源码通过 TypeScript / Vite 生产构建及 50 个测试文件、811 项测试。自动测试覆盖大图片事件未闭合时的增量预览、非流式 JSON、单次 URL 下载、异步回调顺序、慢 SSE 超时、取消与截断图片不落库；真实 Chromium 使用慢速模拟上游验证传输结束前已显示部分图片、传输完成后显示完整成图。PNG 和 JPEG 已实测；其他格式是否能提前解码取决于浏览器及格式本身。
