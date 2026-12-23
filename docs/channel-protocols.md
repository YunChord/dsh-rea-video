# Capsule Cinema channel protocols

The web panel's **渠道与环境** page uses human-friendly input labels (for example
「API Key」「接口地址（Base URL）」「图片模型」) and shows the matching environment
variable underneath each input. It keeps its six categories
(`planning`, `image`, `video`, `upload`, `voice`, `runtime`) but each category is
now protocol-driven. Selecting a protocol only changes which fields are shown;
every configured value stays in `$DSH_HOME/rea-video/capsule-cinema/.env`.

Selector variables:

| Category | Selector | Values |
| --- | --- | --- |
| planning | `CREW_PROTOCOL` | `openai`, `openai-responses`, `anthropic`, `gemini`, `azure`, `ollama` |
| image | `CAPSULE_CINEMA_DEFAULT_IMAGE_ENGINE` | engine ids below |
| video | `CAPSULE_CINEMA_DEFAULT_VIDEO_ENGINE` | engine ids below |
| upload | `CAPSULE_MEDIA_UPLOADER` | `tos`, `s3`, `oss`, `gcs` |
| voice | `TTS_PROVIDER` | `doubao`, `minimax`, `openai`, `elevenlabs`, `azure`, `google`, `edge`, `local_system` |

## Engine ids and environment variables

### Image

| Engine | Tool class | Env |
| --- | --- | --- |
| `volcengine-seedream` | `VolcengineImageGeneratorTool` | `ARK_API_KEY`, `ARK_BASE_URL`, `ARK_SEEDREAM_MODEL` |
| `openai-images` | `OpenAIImageGeneratorTool` | `OPENAI_IMAGE_API_KEY`, `OPENAI_IMAGE_BASE_URL`, `OPENAI_IMAGE_MODEL` |
| `gemini-image` | `GeminiImageGeneratorTool` | `GEMINI_IMAGE_API_KEY`, `GEMINI_IMAGE_BASE_URL`, `GEMINI_IMAGE_MODEL` |
| `dashscope-image` | `DashScopeImageGeneratorTool` | `DASHSCOPE_API_KEY`, `DASHSCOPE_IMAGE_BASE_URL`, `DASHSCOPE_IMAGE_MODEL` |
| `stability-image` | `StabilityImageGeneratorTool` | `STABILITY_API_KEY`, `STABILITY_BASE_URL`, `STABILITY_IMAGE_MODEL` |
| `fal-image` | `FalImageGeneratorTool` | `FAL_API_KEY`, `FAL_IMAGE_MODEL` |
| `replicate-image` | `ReplicateImageGeneratorTool` | `REPLICATE_API_TOKEN`, `REPLICATE_IMAGE_MODEL`, `REPLICATE_IMAGE_VERSION` |
| `jimeng-seedream` | `JimengCanvasImageGeneratorTool` | `JIMENG_CANVAS_BIN`, `JIMENG_CANVAS_PROJECT_ID`, `JIMENG_CANVAS_IMAGE_MODEL`, `JIMENG_CANVAS_IMAGE_RESOLUTION`, `JIMENG_CANVAS_CREDIT_CEILING`, `JIMENG_CANVAS_TIMEOUT_SECONDS`, `JIMENG_CANVAS_POLL_INTERVAL_SECONDS` |

### Video

| Engine | Tool class | Env |
| --- | --- | --- |
| `seedance2.0`, `seedance2.5` | existing Seedance tool | `ARK_*` |
| `minimax-h3` | existing MiniMax tool | `MINIMAX_API_KEY`, `MINIMAX_GROUP_ID`, `MINIMAX_VIDEO_*` |
| `bach-1.0-pro` | existing Bach tool | `BACH_*` |
| `runninghub-*` | existing RunningHub tools | `RUNNINGHUB_*`, `WAN*` |
| `openai-video` | `OpenAIVideoGeneratorTool` | `OPENAI_VIDEO_API_KEY`, `OPENAI_VIDEO_BASE_URL`, `OPENAI_VIDEO_MODEL` (OpenAI Videos 官方 API 已于 2026-09-24 停服；用于兼容网关/中转) |
| `gemini-veo` | `GeminiVeoVideoGeneratorTool` | `GEMINI_VIDEO_API_KEY`, `GEMINI_VIDEO_BASE_URL`, `GEMINI_VIDEO_MODEL` (Gemini API 的 Veo 3.1 preview 已于 2026-10-22 停服；GA 模型需兼容网关或 Vertex 代理) |
| `kling` | `KlingVideoGeneratorTool` | `KLING_API_KEY` (current protocol) or legacy `KLING_ACCESS_KEY` + `KLING_SECRET_KEY`, `KLING_BASE_URL`, `KLING_VIDEO_MODEL` |
| `runway` | `RunwayVideoGeneratorTool` | `RUNWAY_API_KEY`, `RUNWAY_BASE_URL`, `RUNWAY_VIDEO_MODEL`, `RUNWAY_API_VERSION` |
| `luma` | `LumaVideoGeneratorTool` | `LUMA_API_KEY`, `LUMA_BASE_URL`, `LUMA_VIDEO_MODEL` |
| `vidu` | `ViduVideoGeneratorTool` | `VIDU_API_KEY`, `VIDU_BASE_URL`, `VIDU_VIDEO_MODEL` |
| `dashscope-video` | `DashScopeVideoGeneratorTool` | `DASHSCOPE_API_KEY`, `DASHSCOPE_VIDEO_BASE_URL`, `DASHSCOPE_VIDEO_MODEL` |
| `fal-video` | `FalVideoGeneratorTool` | `FAL_API_KEY`, `FAL_VIDEO_MODEL` |
| `replicate-video` | `ReplicateVideoGeneratorTool` | `REPLICATE_API_TOKEN`, `REPLICATE_VIDEO_MODEL`, `REPLICATE_VIDEO_VERSION` |
| `jimeng-seedance2.5` | `JimengSeedance25VideoGeneratorTool` | `JIMENG_CANVAS_BIN`, `JIMENG_CANVAS_PROJECT_ID`, `JIMENG_CANVAS_VIDEO_RESOLUTION`, `JIMENG_CANVAS_CREDIT_CEILING`, `JIMENG_CANVAS_TIMEOUT_SECONDS`, `JIMENG_CANVAS_POLL_INTERVAL_SECONDS` |
| `jimeng-seedance2.0` | `JimengSeedance20VideoGeneratorTool` | same as `jimeng-seedance2.5` |

### 即梦画布 CLI

The `jimengCanvas` protocol in the image and video categories wraps the local
`dreamina-canvas` CLI (the official 即梦画布 CLI). It has no API key or Base URL:
authentication is a browser login owned by the CLI (`dreamina-canvas auth
login`), and generation spends the CLI account's credits. The plugin only
probes status (`version`, `auth account`, `space current`) and never switches
space or the CLI's current canvas.

* `JIMENG_CANVAS_BIN` — optional absolute CLI path. Empty searches `PATH`,
  `~/.local/bin` and `~/bin`.
* `JIMENG_CANVAS_PROJECT_ID` — optional existing canvas. Empty creates and
  reuses one plugin-dedicated canvas (`state/jimeng-canvas/canvas.json`).
  Every command passes `--project-id` explicitly.
* `JIMENG_CANVAS_IMAGE_MODEL` — image model, default `seedream_5.5`.
* `JIMENG_CANVAS_IMAGE_RESOLUTION` — default `2K`.
* `JIMENG_CANVAS_VIDEO_RESOLUTION` — default `720p`.
* `JIMENG_CANVAS_CREDIT_CEILING` — required before a paid submission. The web
  UI asks for it in the confirmation step (prefilled from this value); a
  background/agent run must set it explicitly.
* `JIMENG_CANVAS_TIMEOUT_SECONDS` / `JIMENG_CANVAS_POLL_INTERVAL_SECONDS` —
  wait and poll defaults (1800 / 5).

Generation follows the CLI's quote → confirm → run chain: save a node, quote
it, confirm the credit ceiling, run with a persisted `submitId`, wait, then
download by `resourceId`. Local reference images/videos/audios are uploaded to
the canvas first. A task file next to the output (`<output>.task.json`) keeps
`projectId` / `nodeId` / `submitId` so a timeout or retry resumes the same
submission instead of paying again; the short-lived credit token is never
written to disk. `jimeng-seedance2.5` and `jimeng-seedance2.0` are explicit-only
engines (not offered to automatic engine selection) and use `m2v` for single
image or multimodal references and `first_last_frame` for two ordered frames.

### Voice

| Provider | Env |
| --- | --- |
| `doubao` | existing `DOUBAO_TTS_*` |
| `minimax` | `MINIMAX_API_KEY`, `MINIMAX_GROUP_ID` |
| `openai` | `OPENAI_TTS_API_KEY`, `OPENAI_TTS_BASE_URL`, `OPENAI_TTS_MODEL`, `OPENAI_TTS_VOICE` |
| `elevenlabs` | `ELEVENLABS_API_KEY`, `ELEVENLABS_BASE_URL`, `ELEVENLABS_MODEL`, `ELEVENLABS_VOICE_ID` |
| `azure` | `AZURE_TTS_API_KEY`, `AZURE_TTS_REGION`, `AZURE_TTS_VOICE`, `AZURE_TTS_BASE_URL` |
| `google` | `GOOGLE_TTS_API_KEY`, `GOOGLE_TTS_BASE_URL`, `GOOGLE_TTS_VOICE`, `GOOGLE_TTS_LANGUAGE_CODE` |
| `edge` | `EDGE_TTS_VOICE` |
| `local_system` | none |

### Upload

| Uploader | Env |
| --- | --- |
| `tos` | existing `TOS_*` |
| `s3` | `S3_ACCESS_KEY_ID`, `S3_SECRET_ACCESS_KEY`, `S3_BUCKET`, `S3_REGION`, `S3_ENDPOINT`, `S3_KEY_PREFIX`, `S3_URL_EXPIRES` |
| `oss` | `OSS_ACCESS_KEY_ID`, `OSS_ACCESS_KEY_SECRET`, `OSS_BUCKET`, `OSS_ENDPOINT`, `OSS_KEY_PREFIX`, `OSS_URL_EXPIRES` |
| `gcs` | `GCS_CREDENTIALS_PATH`, `GCS_BUCKET`, `GCS_PROJECT_ID`, `GCS_KEY_PREFIX`, `GCS_URL_EXPIRES` |

### Planning

| Protocol | Env |
| --- | --- |
| `openai`, `ollama` | `CREW_API_KEY`, `CREW_BASE_URL`, `CREW_MODEL_NAME` |
| `openai-responses`, `anthropic`, `gemini` | same |
| `azure` | same + `CREW_API_VERSION` |

## Adapter contract

Image tools expose `_run(prompt, output_path, aspect_ratio='9:16', quality='high',
reference_image_path=None, reference_image_paths=None, **kwargs)` and return
`{"success": bool, "output_path": str, ...}`.

Video tools expose `_run(prompt, output_dir, generation_type, image_path,
start_image_path, end_image_path, images, image_paths, video_paths, audio_paths,
aspect_ratio, duration=None, **kwargs)` and return
`{"success": bool, "output_path": str, ...}`. They must honour `output_dir` and
use `output_dir_utils.resolve_video_output_dir` for the destination.

All adapters read configuration from the environment variables above, must not
raise for provider errors (return `{"success": False, "error": "..."}`), and
must download the finished asset to a local path.

When a selector has never been saved, the panel infers a default from the
newly configured provider credentials (for example an OpenAI image key selects
`openai-images`) and writes non-default inferences to `.env` on save, so the
runtime and the panel agree. Selectors that would only repeat the built-in
default (such as `openai` planning, `volcengine-seedream` image or `seedance2.0`
video) are left unset. Explicit selector values already in `.env` or the system
environment always win.


Semantics: `CREW_PROTOCOL` selects the planning protocol. `CAPSULE_CINEMA_DEFAULT_IMAGE_ENGINE`
is the default image engine (a recipe or project can override it). The general video flow
uses `CAPSULE_CINEMA_DEFAULT_VIDEO_ENGINE` before automatic model selection unless the user
or recipe explicitly names an engine or asks for a high-resolution route. `TTS_PROVIDER`,
when set, overrides the planner-selected voice provider. `CAPSULE_MEDIA_UPLOADER` chooses
the reference-video uploader.
