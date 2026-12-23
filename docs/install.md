# 安装与首次运行

本文说明如何安装 `dsh-rea-video`、准备运行时，并完成第一次视频拆解或复刻。

适用版本：

- DSH：`0.3.0-rc.4`
- 插件：`dsh-rea-video@0.3.0-rc.4`
- DSH 兼容范围：`^0.3.0-rc.4`

## 1. 准备环境

| 项目 | 是否必需 | 要求 |
| --- | --- | --- |
| DeepSeek Harness | 必需 | 当前按 DSH `0.3.0-rc.4` 适配，支持 bundle 插件 |
| FFmpeg / ffprobe | 必需 | 视频拆解、音频分离、拼接和渲染都需要 |
| Python | 必需 | 建议 Python 3.12；rea-video CLI 支持 3.10–3.14，Capsule Cinema 需要 3.12+ |
| 网络 | 首次安装需要 | 从 npm、PyPI 下载插件和 Python 依赖 |
| 浏览器 | 可选 | 使用 `repo_signal_grid` 等网页截图类配方时需要 Chrome / Chromium 或 Playwright |
| VLM / 生成渠道密钥 | 可选 | 不配置也能先做本地拆解、只出分镜，或使用不需要生成密钥的本地配方 |

检查 FFmpeg：

```bash
ffmpeg -version
ffprobe -version
```

macOS 可以用 `brew install ffmpeg`，Debian / Ubuntu 可以用 `sudo apt install ffmpeg`。

## 2. 安装插件

### 方式 A：DSH 发现页（推荐）

1. 打开 **插件（Plugins）**。
2. 如果看不到 **发现（Discover）**，先在 **实验性插件** 中启用 **自定义插件索引**。
3. 进入 **发现 → 添加索引源**，填入：

   ```text
   https://raw.githubusercontent.com/YunChord/dsh-rea-video/main/docs/market/index.json
   ```

4. 在列表中找到 **rea-video 视频工坊**，点击 **安装**。

该索引指向 npm 上的 `dsh-rea-video@0.3.0-rc.4`。

### 方式 B：命令行

先确认 CLI 版本：

```bash
dsh --version
```

需要显示 `0.3.0-rc.4`。然后安装到正在使用的 profile：

```bash
# DSH Desktop
dsh plugin --profile desktop add dsh-rea-video

# DSH Web（如果使用 web profile）
dsh plugin --profile web add dsh-rea-video
```

需要锁定版本时：

```bash
dsh plugin --profile desktop add dsh-rea-video@0.3.0-rc.4
```

macOS Desktop 自带的 CLI 位于：

```text
/Applications/DeepSeek Harness.app/Contents/Resources/runtime/cli/bin/dsh
```

如果 PATH 中的 `dsh` 版本不是 `0.3.0-rc.4`，可以先更新：

```bash
npm install -g @deepseek-ai/dsh@0.3.0-rc.4
```

### 方式 C：从 GitHub 安装

如果 npm 暂时不可用，可以直接从 GitHub 安装：

```bash
dsh plugin --profile desktop add github:YunChord/dsh-rea-video
```

### 启用插件

安装后，如果 `rea-video` 这一行没有自动启用，在 **插件** 页面手动打开开关。启用后：

- 左侧栏出现唯一的 **rea-video** 图标；
- 会话中注册 `rea-video` 和 `capsule-cinema` 两个 skill；
- 插件本身不会自动安装 Python 依赖，也不会调用付费接口。

确认安装：

```bash
dsh plugin --profile desktop list --depth 0
```

输出中应包含 `dsh-rea-video@0.3.0-rc.4`。如果页面没有立即更新，刷新 Web 页面或重新打开 DSH。

## 3. 首次安装运行时依赖

这一步只需要做一次；升级插件后，如果新增了依赖或适配器，可能需要重新执行。

### 3.1 安装 rea-video CLI

在 **拆解** 面板底部的环境区点击 **安装 CLI**。需要本地语音识别时，勾选 **同时安装本地语音识别（ASR）**。

也可以在终端运行：

```bash
bash "$DSH_REA_VIDEO_HOME/scripts/install_cli.sh"

# 需要本地语音识别 / 说话人分离时
bash "$DSH_REA_VIDEO_HOME/scripts/install_cli.sh" --asr
```

脚本会在 `$DSH_HOME/rea-video/venv` 创建独立虚拟环境，不污染系统 Python；首次安装需要联网访问 PyPI，并默认包含 OCR 依赖。

### 3.2 安装 Capsule Cinema 依赖

打开 **复刻 → 渠道与环境**，在 **运行时与环境** 中点击 **安装 / 修复依赖**。

Capsule Cinema 使用独立的 Python 3.12+ 环境，依赖集较大，首次安装可能需要几分钟。它会使用插件内置的 Capsule Cinema 运行时快照，并在托管目录创建：

```text
$DSH_HOME/rea-video/capsule-cinema/
$DSH_HOME/rea-video/capsule-venv/
```

如果 PyPI 下载慢，可以在同一页的运行时选项里填写 `UV_INDEX_URL` 或 `PIP_INDEX_URL`。

### 3.3 配置 VLM（可选）

在 **拆解** 面板中打开 **VLM 配置**。支持：

- OpenAI 兼容 Chat Completions
- OpenAI Responses
- Anthropic Messages
- Google Gemini
- Azure OpenAI
- Ollama

配置保存在 `$DSH_HOME/rea-video/vlm.env`（权限 600），页面不回显密钥。

VLM 不配置也可以运行；此时主要依赖工具信号和能看图 agent 的会话复核。想要更准确的实拍 / AI 判断，建议配置 VLM。

### 3.4 配置生成渠道（可选）

打开 **复刻 → 渠道与环境 → 渠道与密钥**，按需配置规划、图片、视频、参考上传和配音渠道。完整协议、引擎 ID 和环境变量见 [channel-protocols.md](channel-protocols.md)。

配置渠道和查看状态不会调用付费 API。只有点击确认生成、重做一个镜头等操作时才会调用付费生成渠道；这些操作会先要求确认。

没有生成渠道密钥时，可以：

- 只生成分镜（仍可能调用规划模型）；
- 使用 `repo_signal_grid` 这类本地渲染配方（需要浏览器）；
- 先在会话中让 agent 使用 `rea-video` skill 做拆解和看图复核。

## 4. 第一次拆解

1. 打开左侧 **rea-video** 图标。
2. 进入 **拆解**，上传一条视频（支持 mp4 / mov / webm / mkv 等）。
3. 保持默认选项，点击 **开始分析**。
4. 等待后台任务完成，在结果页查看：
   - 概览、制作方式占比、VLM 状态
   - 分镜、证据、台词、画面与打光
   - 声音、包装、特殊时刻
   - 复刻方案与全部文件
5. 可以打开完整 `report.html`，或下载 `report.md`、`VIDEO.md`、`breakdown.json` 等文件。

如果 CLI / ffmpeg 不可用，或勾选了 VLM 但没有配置，**开始分析** 按钮会禁用并显示原因。

## 5. 第一次复刻或生成

### 复刻已有拆解

在已完成的拆解任务里打开 **复刻成片**，或进入 **复刻 → 参考复刻** 并选择一个已完成任务，然后按顺序执行：

```text
生成复刻简报（不计费）
→ 选择视频引擎
→ 可选：换人 / 换物 / 换场景
→ 准备复刻任务
→ 预览任务（dry-run）
→ 确认并生成
→ 拼回原时间线并验收
```

修改视频引擎或替换项后，需要重新点击 **准备复刻任务**，再预览或生成。`dry-run`、简报和准备任务不调用付费视频生成。

### 从选题生成新视频

打开 **复刻 → 项目 → 新建 AI 短视频**：

1. 填写主题、时长、画幅、平台和可选配方。
2. 选择 **只生成分镜** 或 **完整视频**。
3. 完整视频开始前会要求确认，任务在后台运行。
4. 完成后可以在同一个 workspace 中重新拼接、重跑技术 QA，或只重做一个镜头。

## 6. 验证安装

检查 npm 版本：

```bash
npm view dsh-rea-video version
```

应返回 `0.3.0-rc.4`。再检查 DSH 中的插件：

```bash
dsh plugin --profile desktop list --depth 0
```

确认 DSH 版本：

```bash
dsh --version
```

应返回 `0.3.0-rc.4`。最后在会话里试一句：

```text
用 rea-video 拆解 ./reference.mp4，先告诉我每个镜头是怎么做的。
```

如果左侧栏没有出现图标，确认 `rea-video` 行已经启用，并刷新页面或重新打开 DSH。

## 7. 数据目录

默认 `$DSH_HOME` 是 `~/.dsh`：

| 路径 | 内容 |
| --- | --- |
| `$DSH_HOME/rea-video/venv/` | rea-video CLI 托管虚拟环境 |
| `$DSH_HOME/rea-video/capsule-venv/` | Capsule Cinema 独立 Python 环境 |
| `$DSH_HOME/rea-video/capsule-cinema/` | Capsule Cinema 运行时、`.env`、`output/`、配方包等 |
| `$DSH_HOME/rea-video/jobs/` | rea-video 任务输入、日志和结果 |
| `$DSH_HOME/rea-video/vlm.env` | 拆解用 VLM 配置 |
| `$DSH_HOME/rea-video/capsule-jobs/` | Capsule Cinema 任务记录和状态 |

禁用插件会移除图标、skill 和环境变量，但不会删除上述虚拟环境、任务输出、密钥和用户数据。

## 8. 常见问题

### `dsh --version` 不是 0.3.0-rc.4

使用与 DSH Desktop 匹配的 CLI，或运行：

```bash
npm install -g @deepseek-ai/dsh@0.3.0-rc.4
```

### 发现页没有索引或索引加载失败

确认已启用 **自定义插件索引** 实验性组合包，然后重新添加索引地址。也可以直接使用命令行安装：

```bash
dsh plugin --profile desktop add dsh-rea-video
```

### 安装时找不到 `dsh-rea-video`

确认 npm registry 可访问，并检查版本：

```bash
npm view dsh-rea-video version
```

也可以显式指定版本：

```bash
dsh plugin --profile desktop add dsh-rea-video@0.3.0-rc.4
```

npm 上可能仍能看到首次发布生成的 `0.0.0-stage` 占位版本，它不是 `latest`，不要用它安装。

### 面板提示 CLI 未安装

在 **拆解** 面板的环境区点击 **安装 CLI**，或运行：

```bash
bash "$DSH_REA_VIDEO_HOME/scripts/install_cli.sh"
```

### 找不到 ffmpeg / ffprobe

先安装 FFmpeg，然后重新打开面板。

### Capsule Cinema 提示缺少 Python 环境

到 **复刻 → 渠道与环境** 点击 **安装 / 修复依赖**，并确认 Python 3.12+ 可用。

### 没有 API Key 能用吗

可以先用 `rea-video` 的本地拆解流程、只生成分镜，或使用本地渲染配方；部分步骤可能仍会调用规划模型。所有付费生成都会先确认。

### 升级后新渠道不生效

在 **渠道与环境** 中点击 **更新运行时**，然后重新安装或更新 rea-video CLI，让新的协议适配器进入托管环境。

## 9. 延伸阅读

- [README](../README.md)：完整功能、面板说明、配置与数据、隐私和限制
- [DSH 插件索引](market/README.md)：索引地址与社区收录说明
- [Capsule Cinema 渠道协议](channel-protocols.md)：引擎 ID、环境变量和适配器
- [VIDEO.md 格式](videomd.md)：拆解包结构
