## v0.10.9-mhenwa.20261229.1（2026-12-29）

### 新增

- 合并上游 v0.10.9，引入多服务商、多模型选择、批量提示词、SVG 输出和中英文界面。
- 独立站支持在设置中选择云同步内容和目标，内嵌账户继续使用各自的本地历史。

### 变更

- 保留 Mhenwa 和 ChatGPT2API 两个服务预置，以及画廊、Agent 对话和 Agent 生图各自的模型选择。
- 保留 New API 自动配置、简洁的首次设置、分用途密钥、侧栏与流式及非流式图片预览。
- 旧版图片在浏览器中逐条迁移，转换后经读回校验，无法无损转换时保留原格式。

### 修复

- 导入配置时若实际请求目标改变，会清除未明确提供的旧密钥，避免将其他服务的凭据发给新地址。
- 重试历史任务时按用途选取密钥，新建对话时保留尚未发送的草稿。

---

## v0.10.9-mhenwa.20261229.1 (2026-12-29)

### Added

- Integrated upstream v0.10.9 with multiple providers and models, batch prompts, SVG output, and a bilingual interface.
- Standalone users can choose what to sync and where. Embedded accounts keep separate local histories.

### Changed

- Retained the Mhenwa and ChatGPT2API presets and separate model choices for the gallery, Agent chat and Agent images.
- Retained New API sign-in, quick setup, separate credentials, the conversation sidebar and progressive previews for streamed and buffered responses.
- The browser migrates existing images individually, verifies each conversion and keeps the original format when lossless conversion is unavailable.

### Fixed

- Configuration imports clear existing credentials when the request destination changes unless the import supplies new keys.
- Retrying an older task uses the key for its original purpose. Starting a new chat preserves unsent drafts.
