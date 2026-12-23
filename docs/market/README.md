# DSH plugin index

This directory contains a format-1 DSH plugin index for `dsh-rea-video`.

Add this URL in **Plugins → Discover → Add index source**:

```text
https://raw.githubusercontent.com/YunChord/dsh-rea-video/main/docs/market/index.json
```

The index currently points to a pinned Git commit so it can be installed before the npm release. After the npm package is published, update the version's `source` in `index.json` to:

```json
{ "type": "npm" }
```

The plugin index is a third-party listing; it is not an official DeepSeek Harness store.

`icon-180.png` is a raster icon for community directories that require a PNG tile (for example awesome-dsh-plugin); the DSH index itself uses `icon.svg`.

The repository-level `screenshots.json` points at `docs/assets/workflow.png`, a workflow overview image. Real interface screenshots can be added to the same list later.

For an awesome-dsh-plugin submission, add a file named
`data/plugins/YunChord__dsh-rea-video.yml` to that repository:

```yaml
url: https://github.com/YunChord/dsh-rea-video
name: YunChord/dsh-rea-video
category: tools
description:
  en: A visual DeepSeek Harness studio for shot-by-shot video breakdowns and recipe-driven AI video remakes.
  zh: DeepSeek Harness 可视化视频插件：逐镜头拆解参考视频，并用 Capsule Cinema 配方完成 AI 短视频复刻、生成、返工与验收。
icon: https://raw.githubusercontent.com/YunChord/dsh-rea-video/main/docs/market/icon-180.png
```
