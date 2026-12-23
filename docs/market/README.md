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
