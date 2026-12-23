<div align="center">

# rea-video 视频工坊

**把一条视频拆明白，再把同款做出来。**

面向 DeepSeek Harness 的可视化视频插件：把 [rea-video](https://github.com/JuneYaooo/rea-video) 的逐镜头逆向拆解与 [Capsule Cinema](https://github.com/JuneYaooo/capsule-cinema) 的配方化短视频生产，连成一条完整工作流。

![DeepSeek Harness plugin](https://img.shields.io/badge/DeepSeek%20Harness-plugin-2563EB)
![License](https://img.shields.io/badge/license-Apache%202.0-111827)
[![npm version](https://img.shields.io/npm/v/dsh-rea-video.svg?label=npm)](https://www.npmjs.com/package/dsh-rea-video)

[快速开始](#快速开始) · [功能](#功能) · [网页面板](#网页面板) · [配置与数据](#配置与数据) · [English](#english)

</div>

`dsh-rea-video` 将两个上游项目以固定快照内置，再补上 DeepSeek Harness 需要的可视化工作台、会话 skill、任务队列、依赖安装、渠道配置和文件管理。**不需要另外克隆或手动配置上游仓库。**

![rea-video 视频工坊工作流：参考视频 → rea-video 拆解 → Capsule Cinema 复刻 → 成片与 QA](docs/assets/workflow.svg)

| 上游项目 | 它解决什么 | 在这个插件里 |
| --- | --- | --- |
| [rea-video](https://github.com/JuneYaooo/rea-video) | 看懂一条视频：逐镜头判断实拍 / AI / 3D / 代码渲染等制作方式，整理画面、声音、包装和真实素材，并给出复刻方案 | 左侧 **拆解** 面板、`rea-video` skill、内置 CLI 源码 |
| [Capsule Cinema](https://github.com/JuneYaooo/capsule-cinema) | 把制作方法变成可复用的「配方」：分镜、生成、返工、验收，以及按参考视频复刻 | 左侧 **复刻** 面板、`capsule-cinema` skill、托管运行时和 18 个内置配方 |

一条参考视频的完整链路：

```text
参考视频
  └─ rea-video：逐镜头拆解
       └─ VIDEO.md / report.html
            └─ Capsule Cinema：复刻简报 → 确认 → 生成 → 拼回 → 验收

一个选题
  └─ Capsule Cinema：配方 / 分镜 → 代表镜头 → 生成 → 局部返工 → QA → 保存为新配方
```

## 快速开始

| 需要准备 | 说明 |
| --- | --- |
| DeepSeek Harness | 当前按 DSH 0.3.0-rc.4 适配；需要支持插件（bundle）的版本 |
| FFmpeg / ffprobe | 视频拆解、音频分离、拼接和渲染都需要 |
| Python | rea-video CLI 使用 Python 3.10–3.14；Capsule Cinema 需要 Python 3.12+。两者可分别使用不同解释器 |
| 浏览器（可选） | 使用 `repo_signal_grid` 等网页截图类配方时需要 Chrome / Chromium 或 Playwright |
| 模型与渠道（可选） | VLM、图片 / 视频 / 配音渠道均按需配置，不配也能先做本地流程或只出分镜 |

需要更完整的步骤、首次运行和排错说明，请看 [安装与首次运行](docs/install.md)。

### 1. 安装并启用插件

从 npm 安装（把 `web` 换成实际使用的 profile 名，例如 `desktop`）：

```bash
dsh plugin --profile web add dsh-rea-video
```

也可以直接从 GitHub 安装：

```bash
dsh plugin --profile web add github:YunChord/dsh-rea-video
```

也可以由 agent 使用 `plugin_manager` 的 `install_bundle` 安装；在 DSH 的 **插件（Plugins）** 页面添加插件时，填入本项目目录的绝对路径。

启用后，左侧栏会出现唯一的 **rea-video** 图标，会话里会注册 `rea-video` 和 `capsule-cinema` 两个 skill。插件激活本身不会安装 Python 依赖，也不会调用付费接口。

如果已经启用实验性的「自定义插件索引」组合包，还可以在 **插件 → 发现（Discover）→ 添加索引源** 中填入本项目索引：

```text
https://raw.githubusercontent.com/YunChord/dsh-rea-video/main/docs/market/index.json
```

然后在插件卡片上点「安装」。索引说明见 [docs/market/README.md](docs/market/README.md)。

### 2. 安装 rea-video CLI

在 **拆解** 面板底部的环境区点 **安装 CLI**；需要本地语音识别时勾选「同时安装本地语音识别（ASR）」。也可以在终端运行：

```bash
bash "$DSH_REA_VIDEO_HOME/scripts/install_cli.sh"

# 需要本地语音识别 / 说话人分离时：
bash "$DSH_REA_VIDEO_HOME/scripts/install_cli.sh" --asr
```

脚本会在 `$DSH_HOME/rea-video/venv` 创建独立虚拟环境，不污染系统 Python。首次安装需要联网访问 PyPI，并已包含 OCR 依赖。

### 3. 安装 Capsule Cinema 依赖

打开 **复刻 → 渠道与环境**，在「运行时与环境」中点 **安装 / 修复依赖**。Capsule Cinema 使用独立的 Python 3.12+ 环境，依赖集比 rea-video CLI 大，首次安装可能需要几分钟。

如果 PyPI 下载慢，可以在同页的运行时选项里填写 `UV_INDEX_URL` 或 `PIP_INDEX_URL`；有 `uv` 时会优先使用它。这一步同样不会自动调用任何付费生成接口。

### 4. 开始第一轮

- **拆解一条视频**：打开左侧 **rea-video → 拆解**，拖入视频，保持默认选项，点 **开始分析**。
- **把拆解结果做成同款**：在已完成任务的 **复刻成片** 标签页操作；或切到 **复刻 → 参考复刻**，从已完成拆解任务里选择一个。
- **从一个选题做新视频**：打开 **复刻 → 项目 → 新建 AI 短视频**，填写主题、时长、画幅、平台和可选配方。可以只生成分镜，确认后再生成完整视频。
- **没有生成渠道密钥**：可以先只生成分镜（仍可能调用规划模型），或用 `repo_signal_grid` 这类本地渲染配方；后者需要浏览器，但不需要 AI 视频、图片或 TTS 密钥。

## 功能

| 模块 | 能做什么 |
| --- | --- |
| **视频拆解** | 上传一条参考视频，逐镜头判断实拍、影视片段、AI 视频、数字人、3D / 2D 动画、定格动画、代码渲染、录屏或静帧等制作方式；整理字幕和花字时间轴、贴纸、画中画、声音来源、真实素材和复刻方案；支持魔术揭秘、反转、高潮、穿帮等特殊时刻 |
| **参考复刻** | 承接 rea-video 的 `VIDEO.md` 拆解包，生成复刻简报；可按需换人 / 换物 / 换场景，预览任务后只生成需要替换的镜头，再拼回原时间线并验收 |
| **新视频项目** | 按主题和配方生成分镜与完整视频；在同一个 workspace 里重新拼接、重新跑技术 QA，或只重做一个镜头 |
| **配方库** | 浏览 18 个内置配方和用户配方，查看文档与生命周期状态；用配方新建视频、打包为 `.video-capsule.zip`、上传并安装分享包 |
| **渠道与环境** | 管理规划、图片、视频、参考上传、配音六类渠道及运行时；查看 Python 依赖、FFmpeg、CLI、浏览器和即梦画布 CLI 状态；安装 / 修复依赖、更新运行时 |
| **会话 skill** | 不打开面板也可以直接在对话里让 agent 拆解视频、制作新视频、参考复刻、局部返工或做发布前 QA |

### 拆解结果里有什么

任务完成后可以在网页里查看，并下载文件：

- **概览**：结论、制作方式占比、真实素材、叠加层、叙事线、节奏与转场、VLM 状态。
- **分镜**：时间线、每镜联系表、制作方式证据、台词、画面与打光、叠加层。
- **声音**：波形、分轨播放、台词、来源判断。
- **包装**：字幕时间轴、贴纸、音效卡点。
- **特殊时刻**：步骤、解说、关键帧和片段。
- **复刻方案**与**全部文件**：可导出 PDF，也可打开完整 `report.html`；同时提供 `report.md`、`VIDEO.md`、`breakdown.json`、`storyboard.jpg`、`audio.png` 等文件。

VLM（能看图的模型）是可选的。不配置时，工具仍可完成基础拆解；能看图的 agent 可以在会话里做复核。网页面板只运行 CLI 和可选 VLM，不会自动执行 agent 的看图复核；需要更高准确度时，请在面板配置并启用 VLM，或用 `rea-video` skill 在会话中复核并导入结果。

VLM 配置支持 OpenAI 兼容 Chat Completions、OpenAI Responses、Anthropic Messages、Google Gemini、Azure OpenAI 和本地 Ollama；内置 OpenAI、Anthropic、Gemini、Azure、DeepSeek、通义千问、豆包 Ark、智谱 GLM、Kimi、OpenRouter、SiliconFlow、xAI、Mistral 等预设，也支持自定义 Base URL / 模型。配置保存在 `$DSH_HOME/rea-video/vlm.env`（权限 600），页面不回显密钥，`REA_VLM_*` 环境变量优先于文件。

## 界面预览

![拆解面板：上传参考视频并查看任务与环境状态](docs/assets/screenshots/breakdown.png)

![复刻项目：按主题、时长、画幅和配方新建 AI 短视频](docs/assets/screenshots/projects.png)

![配方库：18 个内置 Capsule Cinema 配方](docs/assets/screenshots/recipes.png)

## 网页面板

启用插件后，左侧栏只有一个 **rea-video** 入口；顶部在 **拆解 / 复刻** 两种模式间切换。

### 拆解

1. **上传视频**：拖入或选择文件，支持 mp4 / mov / webm / mkv 等。
2. **选择选项**：报告语言、字幕 / 花字语言、是否启用 VLM、是否跳过人声分离 / 包装 / ASR / 特殊时刻 / 总览细看，以及复刻模型。默认选项即可开始。
3. **开始分析**：后台运行 `rea-video decompose`，实时显示进度和日志；支持取消、重新分析或删除任务。CLI / ffmpeg 不可用，或勾选了 VLM 但尚未配置时，按钮会禁用并提示原因。
4. **查看结果**：任务页包括概览、分镜、声音、包装、特殊时刻、复刻方案、复刻成片和文件标签页。长表格会显示截断数量并链接到完整数据文件。
5. **导出 / 复刻**：可导出 PDF、生成或更新复刻方案（不调用付费视频生成）；已完成任务可以直接进入 **复刻成片**。

任务和输出保存在 `$DSH_HOME/rea-video/jobs/<任务 id>/`，拆解结果位于其中的 `out/`。

### 复刻

**参考复刻**页面列出已完成的拆解任务，选中后按下面的顺序执行：

> 生成复刻简报（不计费）→ 选择视频引擎 →（可选）换人 / 换物 / 换场景 → 准备复刻任务 → 预览任务（dry-run）→ 确认并生成 → 拼回原时间线并验收

换主体时还可以填写「动作适配」，说明哪些秒数的动作需要为新主体改写。改过引擎或替换项后，需要先点「准备复刻任务」重新生成方案，预览和生成才会使用新版本。**只有确认生成才会调用付费视频渠道**；dry-run、简报和准备任务不调用付费生成。

**项目**页面用于从选题制作新视频：

- 输入主题 / 需求、时长、画幅、平台和可选配方。
- 选择只生成分镜或完整视频；完整视频开始前会要求网页确认，任务在后台运行。
- 任务项点击后可展开日志，再次点击收起；可复制全部日志、刷新、取消、删除记录，以及预览视频、图片和文件。
- 已完成的项目可重新拼接、重新跑技术 QA，或只重做一个镜头；单镜重做可能调用图片 / 视频渠道，会再次确认。

**配方**页面可浏览 18 个内置胶囊和用户胶囊的摘要、生命周期状态与文档，用配方新建视频，或打包 / 安装 `.video-capsule.zip` 分享包。配方包不包含密钥或运行产物。

**渠道与环境**页面分为「渠道与密钥」和「运行时与环境」：

- 渠道覆盖 **规划、图片、视频、参考上传、配音、运行时** 六类，每类支持多种协议。完整引擎 ID、环境变量和适配器说明见 [docs/channel-protocols.md](docs/channel-protocols.md)。
- 规划支持 OpenAI Chat Completions、OpenAI Responses、Anthropic Messages、Gemini、Azure OpenAI、Ollama；图片和视频支持 Seedream、Seedance、MiniMax、Bach、RunningHub、Kling、Runway、Luma、Vidu、即梦画布 CLI 等主流渠道；配音支持豆包、MiniMax、OpenAI 兼容、ElevenLabs、Azure、Google、Edge 和本机语音。
- 密钥保存在 `$DSH_HOME/rea-video/capsule-cinema/.env`（权限 600），页面不回显；环境变量优先于文件，已有 `.env` 中的注释和未知键会保留。
- 这里还可以查看运行时、缺失的 Python 包、FFmpeg、rea-video CLI、浏览器和即梦画布 CLI（安装、登录、空间、积分）状态，并执行「安装 / 修复依赖」或「更新运行时」。

> 当前网页暂未提供通用的用户自有镜头上传表单和完整时间线编辑；这些操作仍可在会话中用 `capsule-cinema` skill 或上游脚本完成。更换视频引擎后若未重新准备任务，页面会阻止继续使用旧任务。

## 在会话里使用

两个 skill 会随插件注册，不需要手动复制命令。可以直接这样说：

```text
用 rea-video 拆解 ./reference.mp4，告诉我每个镜头是怎么做的，哪些素材需要我自己拍。
```

```text
用 Capsule Cinema 做一条 25 秒竖屏视频：一只橘猫深夜经营路边摊。
先给我看分镜，确认后只试做一个代表镜头。
```

```text
用 rea-video 拆解 ./reference.mp4，再用 Capsule Cinema 复刻。
主角换成我的橘猫，镜头节奏和转场保持不变。
先给我看复刻简报：哪些镜头要提供素材、要生成多少秒，我确认后再生成。
```

skill 会复用网页面板的托管目录、Python 环境、`.env` 和 `output/`，因此会话与网页看到的是同一套运行时和产物。任何付费生成前，agent 都必须先展示计划并等待确认。

## 配置与数据

下表默认 `$DSH_HOME` 为 `~/.dsh`。

| 位置 | 内容 |
| --- | --- |
| `$DSH_REA_VIDEO_HOME` | 插件目录，包含 skill、CLI 源码和安装脚本 |
| `$DSH_HOME/rea-video/venv/` | rea-video CLI 托管虚拟环境 |
| `$DSH_HOME/rea-video/capsule-venv/` | Capsule Cinema 独立 Python 环境 |
| `$DSH_HOME/rea-video/capsule-cinema/` | Capsule Cinema 托管运行时：脚本、配方、`.env`、`output/`、`packages/`、`local-channels/` 等 |
| `$DSH_HOME/rea-video/jobs/` | rea-video 任务输入、日志、结果和输出文件 |
| `$DSH_HOME/rea-video/capsule-jobs/` | Capsule Cinema 任务记录、日志和状态 |
| `$DSH_HOME/rea-video/vlm.env` | 拆解用 VLM 配置（权限 600） |
| `$DSH_HOME/rea-video/capsule-cinema/.env` | Capsule Cinema 渠道与运行时配置（权限 600） |

插件为每次 bash 调用注入这些环境变量：

- `DSH_REA_VIDEO_HOME`：插件目录
- `DSH_REA_VIDEO_VENV`：rea-video 托管虚拟环境
- `DSH_REA_VIDEO_CLI`：解析到的 `rea-video` 可执行文件（存在时）
- `DSH_CAPSULE_CINEMA_ROOT`：Capsule Cinema 托管运行时目录
- `DSH_CAPSULE_CINEMA_PYTHON`：Capsule Cinema 托管 Python

默认不需要配置。要强制使用已有的 `rea-video` 可执行文件或指定 Python 3.12+ 解释器，可在 profile 的 `cordis.patch.yml` 中覆盖这一行：

```yaml
- id: rea-video
  name: 'dsh-rea-video'
  config:
    cliPath: /absolute/path/to/rea-video
    capsulePythonPath: /absolute/path/to/python3.12
```

`cliPath` 必须是可执行文件；找不到时依次回退到托管环境和 PATH。不配置 `capsulePythonPath` 时，会依次查找 `python3.12`、`python3.13`、`python3.14` 和 `python3`。

Capsule Cinema 的规划模型使用 `CREW_*`（`CREW_PROTOCOL` 选择协议），与 rea-video 拆解时使用的 VLM 配置相互独立。

## 费用、隐私与限制

- **激活不收费**：安装插件不会自动装 Python 依赖，也不会调用任何付费接口。
- **按渠道计费**：Capsule Cinema 的图片、视频、配音和规划渠道按各服务商计费。只生成分镜也可能调用规划模型；dry-run、简报和准备任务不调用付费生成。
- **素材会发往模型提供方**：启用 VLM 或使用付费渠道时，素材会发送到对应服务；agent 在会话中看图复核时，关键帧会发往会话使用的模型提供方。
- **密钥只留本机**：密钥保存在权限 600 的 `.env` / `vlm.env` 中，接口不会回显。不要把密钥写进对话、仓库、报告、配方或 prompt。
- **上游是固定快照**：当前内置 rea-video 0.1.0（提交 `f306951`）和 Capsule Cinema 2.0.0（提交 `a828355027c4`），不会自动跟随上游更新。
- **部分能力仍以会话为主**：网页暂不支持上传自有替换镜头和完整配方编辑；请使用 `capsule-cinema` skill 或上游脚本。
- **需要浏览器截图时**：`repo_signal_grid` 等网页截屏配方需要 Chrome / Chromium 或 Playwright 浏览器。
- **云托管接口**：AWS Bedrock、Google Vertex 等没有原生适配，请通过 OpenAI 兼容网关使用。

### 常见问题

- **面板提示 CLI 未安装**：点「安装 CLI」，或运行 `bash "$DSH_REA_VIDEO_HOME/scripts/install_cli.sh"`。
- **找不到 ffmpeg / ffprobe**：先安装 FFmpeg，再重新打开面板。
- **Capsule Cinema 提示缺少 Python 环境**：到 **复刻 → 渠道与环境** 点「安装 / 修复依赖」，确认有 Python 3.12+。
- **升级插件后新协议不生效**：在「渠道与环境」点「更新运行时」，并重新运行 CLI 安装脚本或点「安装 / 修复」；新的协议适配器需要更新托管环境后才会生效。
- **PyPI 下载慢**：在运行时选项里填写 `UV_INDEX_URL` 或 `PIP_INDEX_URL` 镜像。
- **安装被沙箱拦截**：允许写入 `$DSH_HOME` / `~/.local/bin`，或在终端运行安装命令。
- **禁用插件后**：skill、面板和环境变量会移除，但虚拟环境、任务输出、Capsule Cinema 运行时和用户数据会保留；不需要时可手动删除。

## 项目结构

```text
index.js                 Host 入口：注册 skill、shell 变量、任务服务和网页面板
client.js                浏览器面板：拆解与复刻工作区
host/
  jobs.js                rea-video 任务队列、日志、取消和结果
  web.js                 /api/rea-video 路由、上传和文件服务
  vlm-config.js          VLM 配置读写（不回显密钥）
  capsule.js             Capsule Cinema 运行时、环境、渠道、配方和任务
  capsule-web.js         /api/capsule-cinema 路由和文件服务
  channel-catalog.js     渠道与协议定义
  skill.js / env.js      skill 注册、路径解析和环境变量注入
skills/
  rea-video/             上游 skill 及 references
  capsule-cinema/        上游 skill 的 DSH 适配版及 references
python/                  内置的 rea-video Python CLI 源码
capsule-cinema/          内置的 Capsule Cinema 2.0.0 运行时快照
scripts/install_cli.sh   rea-video 托管安装脚本
docs/                    协议、VIDEO.md 和评测说明
locale/                  中英文插件元数据
cordis.patch.yml         插件行
icon.svg                 插件图标
```

实现上，`index.js` 在激活时注册两个 skill、注入 shell 变量，并启动 rea-video / Capsule Cinema 两套任务服务；`host/` 负责路径解析、任务队列、VLM 与渠道配置以及同源 Web API；`client.js` 是唯一面板，调用这些 API 并展示任务状态和产物。插件首次激活时会把 `capsule-cinema/` 运行时快照复制到 `$DSH_HOME/rea-video/capsule-cinema/`，之后用户数据只保存在托管目录中，升级时会保留。

### 当前快照

| 组件 | 版本 | 来源 |
| --- | --- | --- |
| dsh-rea-video | 0.3.0-rc.4 | 本仓库 |
| rea-video | 0.1.0 | [JuneYaooo/rea-video](https://github.com/JuneYaooo/rea-video)，提交 `f306951` |
| Capsule Cinema | 2.0.0 | [JuneYaooo/capsule-cinema](https://github.com/JuneYaooo/capsule-cinema)，提交 `a828355027c4`，含 18 个内置配方 |

升级快照时，需要用上游对应版本替换 `python/`、`skills/`、`capsule-cinema/` 等目录，再重新加载插件并更新运行时；不要直接覆盖托管目录中的用户数据。完整协议与适配器说明见 [docs/channel-protocols.md](docs/channel-protocols.md)，VIDEO.md 格式见 [docs/videomd.md](docs/videomd.md)。

## 许可与来源

本项目基于两个 Apache-2.0 上游项目：

- [JuneYaooo/rea-video](https://github.com/JuneYaooo/rea-video)：`python/`、`skills/rea-video/`、`docs/videomd.md`、`docs/dev/evaluation.md` 及原许可 / NOTICE。内置副本中的 `vlm.py`、`gemini.py`、`cli.py` 增加了多协议 VLM 适配。
- [JuneYaooo/capsule-cinema](https://github.com/JuneYaooo/capsule-cinema)：`capsule-cinema/` 运行时快照及 `skills/capsule-cinema/`（含 DSH 运行环境适配）。

新增的 DSH 集成代码包括 `index.js`、`client.js`、`host/`、`scripts/install_cli.sh`、`locale/`、`icon.svg`、`cordis.patch.yml` 和本 README。原许可与 NOTICE 保留在 [LICENSE](LICENSE) 和 [NOTICE](NOTICE)。

---

## English

`dsh-rea-video` is a visual DeepSeek Harness plugin that connects two upstream projects: **[rea-video](https://github.com/JuneYaooo/rea-video)** for shot-by-shot video reverse engineering, and **[Capsule Cinema](https://github.com/JuneYaooo/capsule-cinema)** for recipe-driven AI short-video production.

It adds one **rea-video** sidebar workspace with two modes:

- **Breakdown** — upload a reference video, run the bundled `rea-video` CLI, inspect the verdict, shots, sound, packaging, special moments and remake plan, and download the report and `VIDEO.md`.
- **Remake** — turn a breakdown into a remake brief, optionally swap people / objects / scenes, dry-run and confirm generation, then assemble and QA. It also includes new-video projects, the capsule library, and channel / runtime settings.

Both `rea-video` and `capsule-cinema` skills are registered for sessions, so the same workflows are available through natural-language requests. The plugin bundles the CLI source, the Capsule Cinema runtime snapshot and 18 built-in capsules, and manages separate Python environments, job history, logs, outputs, and secret configuration. No paid API is called at activation.

**Quick start**

Install from npm (use the profile you actually run, e.g. `desktop`):

```sh
dsh plugin --profile web add dsh-rea-video
```

Or install directly from GitHub:

```sh
dsh plugin --profile web add github:YunChord/dsh-rea-video
```

You can also add this index in **Plugins → Discover → Add index source**:
`https://raw.githubusercontent.com/YunChord/dsh-rea-video/main/docs/market/index.json`

Then:

1. Click **Install CLI** in the Breakdown panel, or run `bash "$DSH_REA_VIDEO_HOME/scripts/install_cli.sh"` (add `--asr` for local speech recognition).
2. Switch to **Remake → Channels & runtime** and click **Install / repair dependencies** for Capsule Cinema (Python 3.12+, FFmpeg).
3. Upload a video under **Breakdown**, or choose a finished breakdown under **Remake → Remake reference**.

**Key facts**

- Plugin version 0.3.0-rc.4; upstream snapshots: rea-video 0.1.0 (`f306951`) and Capsule Cinema 2.0.0 (`a828355027c4`).
- Managed data lives under `$DSH_HOME/rea-video/`; the default `$DSH_HOME` is `~/.dsh`.
- Channel keys are stored with mode 600 and are never echoed. Environment variables take precedence over saved files.
- Briefs, prepare steps and dry-runs do not call paid video generation; paid generation asks for confirmation first.
- The web panel does not yet offer custom replacement-clip uploads or full timeline editing; use the `capsule-cinema` skill or upstream scripts for those.
- License: Apache-2.0. See [LICENSE](LICENSE) and [NOTICE](NOTICE). Full details, configuration, troubleshooting and attribution are in the Chinese sections above.

[Back to top](#rea-video-视频工坊)
