# DSH plugin index

This directory contains a format-1 DSH plugin index for `dsh-rea-video`.

Add this URL in **Plugins → Discover → Add index source**:

```text
https://raw.githubusercontent.com/YunChord/dsh-rea-video/main/docs/market/index.json
```

The index points to the published npm package `dsh-rea-video@0.3.0-rc.4`.

The plugin index is a third-party listing; it is not an official DeepSeek Harness store.

`icon-180.png` is a raster icon for community directories that require a PNG tile (for example awesome-dsh-plugin); the DSH index itself uses `icon.svg`.

The repository-level `screenshots.json` lists three real interface screenshots under `docs/assets/screenshots/` plus the workflow overview image at `docs/assets/workflow.png`.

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
