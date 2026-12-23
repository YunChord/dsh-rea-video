// ---------------------------------------------------------------------------
// Capsule Cinema channel catalog.
//
// The settings page keeps its six categories but each category offers several
// protocol families. A protocol lists the environment variables its runtime
// adapter reads; selectors pick the default protocol/engine. Values are still
// stored in the runtime's .env, so every protocol can be configured at once.
// ---------------------------------------------------------------------------

export const SECRET_KEYS = new Set([
  'CREW_API_KEY',
  'ARK_API_KEY',
  'OPENAI_IMAGE_API_KEY', 'GEMINI_IMAGE_API_KEY', 'DASHSCOPE_API_KEY', 'STABILITY_API_KEY',
  'FAL_API_KEY', 'REPLICATE_API_TOKEN',
  'MINIMAX_API_KEY', 'BACH_API_KEY', 'RUNNINGHUB_API_KEY', 'WANANIMATE2_API_KEY', 'WAN22_API_KEY',
  'OPENAI_VIDEO_API_KEY', 'GEMINI_VIDEO_API_KEY', 'KLING_API_KEY', 'KLING_ACCESS_KEY', 'KLING_SECRET_KEY',
  'RUNWAY_API_KEY', 'LUMA_API_KEY', 'VIDU_API_KEY',
  'TOS_ACCESS_KEY', 'TOS_SECRET_KEY',
  'S3_ACCESS_KEY_ID', 'S3_SECRET_ACCESS_KEY', 'OSS_ACCESS_KEY_ID', 'OSS_ACCESS_KEY_SECRET',
  'DOUBAO_TTS_API_KEY', 'OPENAI_TTS_API_KEY', 'ELEVENLABS_API_KEY', 'AZURE_TTS_API_KEY',
  'GOOGLE_TTS_API_KEY',
])

const field = (key) => ({ key, secret: SECRET_KEYS.has(key) })

/**
 * Provider presets fill Base URL / model fields in the panel. Labels are proper
 * names and therefore not localized.
 */
const preset = (id, label, values) => ({ id, label, values })

export const CHANNEL_CATEGORIES = [
  {
    id: 'planning',
    selector: {
      key: 'CREW_PROTOCOL',
      default: 'openai',
      options: [
        { value: 'openai', protocol: 'openai', labelKey: 'rc.proto.planning.openai' },
        { value: 'openai-responses', protocol: 'openaiResponses', labelKey: 'rc.proto.planning.openaiResponses' },
        { value: 'anthropic', protocol: 'anthropic', labelKey: 'rc.proto.planning.anthropic' },
        { value: 'gemini', protocol: 'gemini', labelKey: 'rc.proto.planning.gemini' },
        { value: 'azure', protocol: 'azure', labelKey: 'rc.proto.planning.azure' },
        { value: 'ollama', protocol: 'ollama', labelKey: 'rc.proto.planning.ollama' },
      ],
    },
    protocols: [
      {
        id: 'openai',
        labelKey: 'rc.proto.planning.openai',
        fields: ['CREW_API_KEY', 'CREW_BASE_URL', 'CREW_MODEL_NAME'],
        presets: [
          preset('openai', 'OpenAI', { CREW_BASE_URL: 'https://api.openai.com/v1', CREW_MODEL_NAME: 'gpt-4.1' }),
          preset('deepseek', 'DeepSeek', { CREW_BASE_URL: 'https://api.deepseek.com/v1', CREW_MODEL_NAME: 'deepseek-chat' }),
          preset('dashscope', '通义千问 DashScope', { CREW_BASE_URL: 'https://dashscope.aliyuncs.com/compatible-mode/v1', CREW_MODEL_NAME: 'qwen-plus' }),
          preset('doubao', '豆包 火山方舟', { CREW_BASE_URL: 'https://ark.cn-beijing.volces.com/api/v3', CREW_MODEL_NAME: '' }),
          preset('zhipu', '智谱 GLM', { CREW_BASE_URL: 'https://open.bigmodel.cn/api/paas/v4', CREW_MODEL_NAME: 'glm-4.5' }),
          preset('moonshot', 'Kimi Moonshot', { CREW_BASE_URL: 'https://api.moonshot.cn/v1', CREW_MODEL_NAME: 'moonshot-v1-32k' }),
          preset('openrouter', 'OpenRouter', { CREW_BASE_URL: 'https://openrouter.ai/api/v1', CREW_MODEL_NAME: 'openai/gpt-4o' }),
          preset('siliconflow', 'SiliconFlow', { CREW_BASE_URL: 'https://api.siliconflow.cn/v1', CREW_MODEL_NAME: 'Qwen/Qwen2.5-72B-Instruct' }),
          preset('xai', 'xAI', { CREW_BASE_URL: 'https://api.x.ai/v1', CREW_MODEL_NAME: 'grok-3' }),
          preset('groq', 'Groq', { CREW_BASE_URL: 'https://api.groq.com/openai/v1', CREW_MODEL_NAME: 'llama-3.3-70b-versatile' }),
          preset('mistral', 'Mistral', { CREW_BASE_URL: 'https://api.mistral.ai/v1', CREW_MODEL_NAME: 'mistral-large-latest' }),
          preset('custom', '自定义 / Custom', {}),
        ],
      },
      {
        id: 'openaiResponses',
        labelKey: 'rc.proto.planning.openaiResponses',
        fields: ['CREW_API_KEY', 'CREW_BASE_URL', 'CREW_MODEL_NAME'],
        presets: [
          preset('openai', 'OpenAI', { CREW_BASE_URL: 'https://api.openai.com/v1', CREW_MODEL_NAME: 'gpt-4.1' }),
          preset('custom', '自定义 / Custom', {}),
        ],
      },
      {
        id: 'anthropic',
        labelKey: 'rc.proto.planning.anthropic',
        fields: ['CREW_API_KEY', 'CREW_BASE_URL', 'CREW_MODEL_NAME'],
        presets: [
          preset('anthropic', 'Anthropic Claude', { CREW_BASE_URL: 'https://api.anthropic.com/v1', CREW_MODEL_NAME: 'claude-sonnet-4-5' }),
          preset('custom', '自定义 / Custom', {}),
        ],
      },
      {
        id: 'gemini',
        labelKey: 'rc.proto.planning.gemini',
        fields: ['CREW_API_KEY', 'CREW_BASE_URL', 'CREW_MODEL_NAME'],
        presets: [
          preset('gemini', 'Google Gemini', { CREW_BASE_URL: 'https://generativelanguage.googleapis.com', CREW_MODEL_NAME: 'gemini-3.7-flash' }),
          preset('custom', '自定义 / Custom', {}),
        ],
      },
      {
        id: 'azure',
        labelKey: 'rc.proto.planning.azure',
        fields: ['CREW_API_KEY', 'CREW_BASE_URL', 'CREW_MODEL_NAME', 'CREW_API_VERSION'],
        presets: [
          preset('azure', 'Azure OpenAI', { CREW_BASE_URL: '', CREW_MODEL_NAME: '', CREW_API_VERSION: '2024-10-21' }),
          preset('custom', '自定义 / Custom', { CREW_API_VERSION: '2024-10-21' }),
        ],
      },
      {
        id: 'ollama',
        labelKey: 'rc.proto.planning.ollama',
        fields: ['CREW_API_KEY', 'CREW_BASE_URL', 'CREW_MODEL_NAME'],
        presets: [
          preset('ollama', 'Ollama (local)', { CREW_BASE_URL: 'http://localhost:11434/v1', CREW_MODEL_NAME: 'llama3.2' }),
          preset('custom', 'Local / Custom', {}),
        ],
      },
    ],
  },
  {
    id: 'image',
    selector: {
      key: 'CAPSULE_CINEMA_DEFAULT_IMAGE_ENGINE',
      default: 'volcengine-seedream',
      options: [
        { value: 'volcengine-seedream', protocol: 'ark', labelKey: 'rc.proto.image.ark', engine: 'volcengine-seedream' },
        { value: 'openai-images', protocol: 'openaiImages', labelKey: 'rc.proto.image.openaiImages', engine: 'openai-images' },
        { value: 'gemini-image', protocol: 'geminiImage', labelKey: 'rc.proto.image.geminiImage', engine: 'gemini-image' },
        { value: 'dashscope-image', protocol: 'dashscopeImage', labelKey: 'rc.proto.image.dashscopeImage', engine: 'dashscope-image' },
        { value: 'stability-image', protocol: 'stabilityImage', labelKey: 'rc.proto.image.stabilityImage', engine: 'stability-image' },
        { value: 'fal-image', protocol: 'falImage', labelKey: 'rc.proto.image.falImage', engine: 'fal-image' },
        { value: 'replicate-image', protocol: 'replicateImage', labelKey: 'rc.proto.image.replicateImage', engine: 'replicate-image' },
        { value: 'jimeng-seedream', protocol: 'jimengCanvas', labelKey: 'rc.engine.jimengSeedream', engine: 'jimeng-seedream' },
      ],
    },
    protocols: [
      {
        id: 'ark',
        labelKey: 'rc.proto.image.ark',
        fields: ['ARK_API_KEY', 'ARK_BASE_URL', 'ARK_SEEDREAM_MODEL'],
        presets: [
          preset('ark', '火山方舟 Seedream', { ARK_BASE_URL: 'https://ark.cn-beijing.volces.com/api/v3', ARK_SEEDREAM_MODEL: 'doubao-seedream-5-0-pro-260628' }),
          preset('custom', '自定义 / Custom', {}),
        ],
      },
      {
        id: 'openaiImages',
        labelKey: 'rc.proto.image.openaiImages',
        fields: ['OPENAI_IMAGE_API_KEY', 'OPENAI_IMAGE_BASE_URL', 'OPENAI_IMAGE_MODEL'],
        presets: [
          preset('openai', 'OpenAI', { OPENAI_IMAGE_BASE_URL: 'https://api.openai.com/v1', OPENAI_IMAGE_MODEL: 'gpt-image-1' }),
          preset('xai', 'xAI', { OPENAI_IMAGE_BASE_URL: 'https://api.x.ai/v1', OPENAI_IMAGE_MODEL: 'grok-2-image' }),
          preset('gemini', 'Gemini (OpenAI compat)', { OPENAI_IMAGE_BASE_URL: 'https://generativelanguage.googleapis.com/v1beta/openai', OPENAI_IMAGE_MODEL: 'gemini-2.5-flash-image' }),
          preset('dashscope', '通义千问 (OpenAI compat)', { OPENAI_IMAGE_BASE_URL: 'https://dashscope.aliyuncs.com/compatible-mode/v1', OPENAI_IMAGE_MODEL: 'qwen-image' }),
          preset('siliconflow', 'SiliconFlow', { OPENAI_IMAGE_BASE_URL: 'https://api.siliconflow.cn/v1', OPENAI_IMAGE_MODEL: 'Qwen/Qwen-Image' }),
          preset('openrouter', 'OpenRouter', { OPENAI_IMAGE_BASE_URL: 'https://openrouter.ai/api/v1', OPENAI_IMAGE_MODEL: 'google/gemini-2.5-flash-image' }),
          preset('custom', '自定义 / Custom', {}),
        ],
      },
      {
        id: 'geminiImage',
        labelKey: 'rc.proto.image.geminiImage',
        fields: ['GEMINI_IMAGE_API_KEY', 'GEMINI_IMAGE_BASE_URL', 'GEMINI_IMAGE_MODEL'],
        presets: [
          preset('gemini', 'Google Gemini', { GEMINI_IMAGE_BASE_URL: 'https://generativelanguage.googleapis.com', GEMINI_IMAGE_MODEL: 'gemini-2.5-flash-image' }),
          preset('gemini-pro', 'Gemini Pro Image', { GEMINI_IMAGE_BASE_URL: 'https://generativelanguage.googleapis.com', GEMINI_IMAGE_MODEL: 'gemini-3-pro-image-preview' }),
          preset('custom', '自定义 / Custom', {}),
        ],
      },
      {
        id: 'dashscopeImage',
        labelKey: 'rc.proto.image.dashscopeImage',
        fields: ['DASHSCOPE_API_KEY', 'DASHSCOPE_IMAGE_BASE_URL', 'DASHSCOPE_IMAGE_MODEL'],
        presets: [
          preset('qwen-image', '阿里云百炼 Qwen-Image', { DASHSCOPE_IMAGE_BASE_URL: 'https://dashscope.aliyuncs.com', DASHSCOPE_IMAGE_MODEL: 'qwen-image' }),
          preset('wan', '阿里云百炼 万相', { DASHSCOPE_IMAGE_BASE_URL: 'https://dashscope.aliyuncs.com', DASHSCOPE_IMAGE_MODEL: 'wan2.6-t2i' }),
          preset('custom', '自定义 / Custom', {}),
        ],
      },
      {
        id: 'stabilityImage',
        labelKey: 'rc.proto.image.stabilityImage',
        fields: ['STABILITY_API_KEY', 'STABILITY_BASE_URL', 'STABILITY_IMAGE_MODEL'],
        presets: [
          preset('stability', 'Stability AI', { STABILITY_BASE_URL: 'https://api.stability.ai', STABILITY_IMAGE_MODEL: 'stable-image-ultra' }),
          preset('custom', '自定义 / Custom', {}),
        ],
      },
      {
        id: 'falImage',
        labelKey: 'rc.proto.image.falImage',
        fields: ['FAL_API_KEY', 'FAL_IMAGE_MODEL'],
        presets: [
          preset('flux-dev', 'fal.ai FLUX dev', { FAL_IMAGE_MODEL: 'fal-ai/flux/dev' }),
          preset('flux-schnell', 'fal.ai FLUX schnell', { FAL_IMAGE_MODEL: 'fal-ai/flux/schnell' }),
          preset('nano-banana', 'fal.ai Nano Banana', { FAL_IMAGE_MODEL: 'fal-ai/nano-banana' }),
          preset('custom', '自定义 / Custom', {}),
        ],
      },
      {
        id: 'replicateImage',
        labelKey: 'rc.proto.image.replicateImage',
        fields: ['REPLICATE_API_TOKEN', 'REPLICATE_IMAGE_MODEL', 'REPLICATE_IMAGE_VERSION'],
        presets: [
          preset('flux-schnell', 'Replicate FLUX schnell', { REPLICATE_IMAGE_MODEL: 'black-forest-labs/flux-schnell' }),
          preset('flux-dev', 'Replicate FLUX dev', { REPLICATE_IMAGE_MODEL: 'black-forest-labs/flux-dev' }),
          preset('nano-banana', 'Replicate Nano Banana', { REPLICATE_IMAGE_MODEL: 'google/nano-banana' }),
          preset('custom', '自定义 / Custom', {}),
        ],
      },
      {
        id: 'jimengCanvas',
        labelKey: 'rc.proto.image.jimengCanvas',
        fields: [
          'JIMENG_CANVAS_BIN', 'JIMENG_CANVAS_PROJECT_ID', 'JIMENG_CANVAS_IMAGE_MODEL',
          'JIMENG_CANVAS_IMAGE_RESOLUTION', 'JIMENG_CANVAS_CREDIT_CEILING',
          'JIMENG_CANVAS_TIMEOUT_SECONDS', 'JIMENG_CANVAS_POLL_INTERVAL_SECONDS',
        ],
        presets: [
          preset('jimeng', '即梦画布 CLI', {
            JIMENG_CANVAS_IMAGE_MODEL: 'seedream_5.5',
            JIMENG_CANVAS_IMAGE_RESOLUTION: '2K',
            JIMENG_CANVAS_TIMEOUT_SECONDS: '1800',
            JIMENG_CANVAS_POLL_INTERVAL_SECONDS: '5',
          }),
        ],
      },
    ],
  },
  {
    id: 'video',
    selector: {
      key: 'CAPSULE_CINEMA_DEFAULT_VIDEO_ENGINE',
      default: 'seedance2.0',
      options: [
        { value: 'seedance2.0', protocol: 'ark', labelKey: 'rc.engine.seedance20', engine: 'seedance2.0' },
        { value: 'seedance2.5', protocol: 'ark', labelKey: 'rc.engine.seedance25', engine: 'seedance2.5' },
        { value: 'minimax-h3', protocol: 'minimax', labelKey: 'rc.engine.minimaxH3', engine: 'minimax-h3' },
        { value: 'bach-1.0-pro', protocol: 'bach', labelKey: 'rc.engine.bach', engine: 'bach-1.0-pro' },
        { value: 'runninghub-minimax-h3-fl2va', protocol: 'runninghub', labelKey: 'rc.engine.runninghubFl2va', engine: 'runninghub-minimax-h3-fl2va' },
        { value: 'runninghub-minimax-h3-multi-reference', protocol: 'runninghub', labelKey: 'rc.engine.runninghubMulti', engine: 'runninghub-minimax-h3-multi-reference' },
        { value: 'runninghub-minimax-h3-text-to-video', protocol: 'runninghub', labelKey: 'rc.engine.runninghubText', engine: 'runninghub-minimax-h3-text-to-video' },
        { value: 'openai-video', protocol: 'openaiVideo', labelKey: 'rc.proto.video.openaiVideo', engine: 'openai-video' },
        { value: 'gemini-veo', protocol: 'geminiVeo', labelKey: 'rc.proto.video.geminiVeo', engine: 'gemini-veo' },
        { value: 'kling', protocol: 'kling', labelKey: 'rc.proto.video.kling', engine: 'kling' },
        { value: 'runway', protocol: 'runway', labelKey: 'rc.proto.video.runway', engine: 'runway' },
        { value: 'luma', protocol: 'luma', labelKey: 'rc.proto.video.luma', engine: 'luma' },
        { value: 'vidu', protocol: 'vidu', labelKey: 'rc.proto.video.vidu', engine: 'vidu' },
        { value: 'dashscope-video', protocol: 'dashscopeVideo', labelKey: 'rc.proto.video.dashscopeVideo', engine: 'dashscope-video' },
        { value: 'fal-video', protocol: 'falVideo', labelKey: 'rc.proto.video.falVideo', engine: 'fal-video' },
        { value: 'replicate-video', protocol: 'replicateVideo', labelKey: 'rc.proto.video.replicateVideo', engine: 'replicate-video' },
        { value: 'jimeng-seedance2.5', protocol: 'jimengCanvas', labelKey: 'rc.engine.jimengSeedance25', engine: 'jimeng-seedance2.5' },
        { value: 'jimeng-seedance2.0', protocol: 'jimengCanvas', labelKey: 'rc.engine.jimengSeedance20', engine: 'jimeng-seedance2.0' },
      ],
    },
    protocols: [
      {
        id: 'ark',
        labelKey: 'rc.proto.video.ark',
        fields: ['ARK_API_KEY', 'ARK_BASE_URL', 'ARK_SEEDANCE_MODEL', 'ARK_SEEDANCE20_MODEL', 'ARK_SEEDANCE25_MODEL'],
        presets: [
          preset('ark', '火山方舟 Seedance', {
            ARK_BASE_URL: 'https://ark.cn-beijing.volces.com/api/v3',
            ARK_SEEDANCE_MODEL: 'doubao-seedance-2-0-260128',
            ARK_SEEDANCE25_MODEL: 'doubao-seedance-2-5-260628',
          }),
          preset('custom', '自定义 / Custom', {}),
        ],
      },
      {
        id: 'minimax',
        labelKey: 'rc.proto.video.minimax',
        fields: ['MINIMAX_API_KEY', 'MINIMAX_GROUP_ID', 'MINIMAX_VIDEO_BASE_URL', 'MINIMAX_VIDEO_MODEL', 'MINIMAX_VIDEO_TIMEOUT_SECONDS'],
        presets: [
          preset('minimax', 'MiniMax H3 / Hailuo', { MINIMAX_VIDEO_BASE_URL: 'https://api.minimaxi.com', MINIMAX_VIDEO_MODEL: 'MiniMax-H3' }),
          preset('custom', '自定义 / Custom', {}),
        ],
      },
      {
        id: 'bach',
        labelKey: 'rc.proto.video.bach',
        fields: ['BACH_API_KEY', 'BACH_BASE_URL', 'BACH_VIDEO_MODEL', 'BACH_TIMEOUT_SECONDS'],
        presets: [
          preset('bach', 'Bach', { BACH_BASE_URL: 'https://api-gen-na.bach.art/api/vdr', BACH_VIDEO_MODEL: 'Bach-1.0-Pro' }),
          preset('custom', '自定义 / Custom', {}),
        ],
      },
      {
        id: 'runninghub',
        labelKey: 'rc.proto.video.runninghub',
        fields: ['RUNNINGHUB_API_KEY', 'RUNNINGHUB_BASE_URL', 'RUNNINGHUB_TIMEOUT_SECONDS', 'WANANIMATE2_API_KEY', 'WANANIMATE2_WEBAPP_ID', 'WAN22_API_KEY', 'WAN22_WEBAPP_ID'],
        presets: [
          preset('runninghub', 'RunningHub', { RUNNINGHUB_BASE_URL: 'https://www.runninghub.cn' }),
          preset('custom', '自定义 / Custom', {}),
        ],
      },
      {
        id: 'openaiVideo',
        labelKey: 'rc.proto.video.openaiVideo',
        fields: ['OPENAI_VIDEO_API_KEY', 'OPENAI_VIDEO_BASE_URL', 'OPENAI_VIDEO_MODEL'],
        presets: [
          preset('sora-2', 'OpenAI Sora 2', { OPENAI_VIDEO_BASE_URL: 'https://api.openai.com/v1', OPENAI_VIDEO_MODEL: 'sora-2' }),
          preset('sora-2-pro', 'OpenAI Sora 2 Pro', { OPENAI_VIDEO_BASE_URL: 'https://api.openai.com/v1', OPENAI_VIDEO_MODEL: 'sora-2-pro' }),
          preset('custom', '自定义 / Custom', {}),
        ],
      },
      {
        id: 'geminiVeo',
        labelKey: 'rc.proto.video.geminiVeo',
        fields: ['GEMINI_VIDEO_API_KEY', 'GEMINI_VIDEO_BASE_URL', 'GEMINI_VIDEO_MODEL'],
        presets: [
          preset('veo-3.1', 'Google Veo 3.1 GA（兼容网关）', { GEMINI_VIDEO_MODEL: 'veo-3.1-generate-001' }),
          preset('veo-3.1-fast', 'Google Veo 3.1 Fast GA（兼容网关）', { GEMINI_VIDEO_MODEL: 'veo-3.1-fast-generate-001' }),
          preset('custom', '自定义 / Custom', {}),
        ],
      },
      {
        id: 'kling',
        labelKey: 'rc.proto.video.kling',
        fields: ['KLING_API_KEY', 'KLING_ACCESS_KEY', 'KLING_SECRET_KEY', 'KLING_BASE_URL', 'KLING_VIDEO_MODEL'],
        presets: [
          preset('kling-cn', '可灵 Kling 3.0（国内）', { KLING_BASE_URL: 'https://api-beijing.klingai.com', KLING_VIDEO_MODEL: 'kling-3.0' }),
          preset('kling-sg', 'Kling 3.0 (Singapore)', { KLING_BASE_URL: 'https://api-singapore.klingai.com', KLING_VIDEO_MODEL: 'kling-3.0' }),
          preset('kling-turbo', '可灵 Kling 3.0 Turbo', { KLING_BASE_URL: 'https://api-beijing.klingai.com', KLING_VIDEO_MODEL: 'kling-3.0-turbo' }),
          preset('kling-4', '可灵 Kling 4.0', { KLING_BASE_URL: 'https://api-beijing.klingai.com', KLING_VIDEO_MODEL: 'kling-4.0' }),
          preset('custom', '自定义 / Custom', {}),
        ],
      },
      {
        id: 'runway',
        labelKey: 'rc.proto.video.runway',
        fields: ['RUNWAY_API_KEY', 'RUNWAY_BASE_URL', 'RUNWAY_VIDEO_MODEL', 'RUNWAY_API_VERSION'],
        presets: [
          preset('gen4-turbo', 'Runway Gen-4 Turbo', { RUNWAY_BASE_URL: 'https://api.dev.runwayml.com', RUNWAY_VIDEO_MODEL: 'gen4_turbo', RUNWAY_API_VERSION: '2024-11-06' }),
          preset('gen4', 'Runway Gen-4', { RUNWAY_BASE_URL: 'https://api.dev.runwayml.com', RUNWAY_VIDEO_MODEL: 'gen4', RUNWAY_API_VERSION: '2024-11-06' }),
          preset('custom', '自定义 / Custom', {}),
        ],
      },
      {
        id: 'luma',
        labelKey: 'rc.proto.video.luma',
        fields: ['LUMA_API_KEY', 'LUMA_BASE_URL', 'LUMA_VIDEO_MODEL'],
        presets: [
          preset('luma', 'Luma Dream Machine', { LUMA_BASE_URL: 'https://api.lumalabs.ai', LUMA_VIDEO_MODEL: 'ray-2' }),
          preset('custom', '自定义 / Custom', {}),
        ],
      },
      {
        id: 'vidu',
        labelKey: 'rc.proto.video.vidu',
        fields: ['VIDU_API_KEY', 'VIDU_BASE_URL', 'VIDU_VIDEO_MODEL'],
        presets: [
          preset('vidu', 'Vidu', { VIDU_BASE_URL: 'https://api.vidu.com', VIDU_VIDEO_MODEL: 'viduq2' }),
          preset('custom', '自定义 / Custom', {}),
        ],
      },
      {
        id: 'dashscopeVideo',
        labelKey: 'rc.proto.video.dashscopeVideo',
        fields: ['DASHSCOPE_API_KEY', 'DASHSCOPE_VIDEO_BASE_URL', 'DASHSCOPE_VIDEO_MODEL'],
        presets: [
          preset('wan-i2v', '阿里云百炼 万相 i2v', { DASHSCOPE_VIDEO_BASE_URL: 'https://dashscope.aliyuncs.com', DASHSCOPE_VIDEO_MODEL: 'wan2.6-i2v' }),
          preset('wan-t2v', '阿里云百炼 万相 t2v', { DASHSCOPE_VIDEO_BASE_URL: 'https://dashscope.aliyuncs.com', DASHSCOPE_VIDEO_MODEL: 'wan2.6-t2v' }),
          preset('custom', '自定义 / Custom', {}),
        ],
      },
      {
        id: 'falVideo',
        labelKey: 'rc.proto.video.falVideo',
        fields: ['FAL_API_KEY', 'FAL_VIDEO_MODEL'],
        presets: [
          preset('veo3', 'fal.ai Veo 3', { FAL_VIDEO_MODEL: 'fal-ai/veo3' }),
          preset('kling', 'fal.ai Kling', { FAL_VIDEO_MODEL: 'fal-ai/kling-video/v2.1/standard/image-to-video' }),
          preset('custom', '自定义 / Custom', {}),
        ],
      },
      {
        id: 'replicateVideo',
        labelKey: 'rc.proto.video.replicateVideo',
        fields: ['REPLICATE_API_TOKEN', 'REPLICATE_VIDEO_MODEL', 'REPLICATE_VIDEO_VERSION'],
        presets: [
          preset('wan', 'Replicate Wan', { REPLICATE_VIDEO_MODEL: 'wan-video/wan-2.5-i2v-fast' }),
          preset('custom', '自定义 / Custom', {}),
        ],
      },
      {
        id: 'jimengCanvas',
        labelKey: 'rc.proto.video.jimengCanvas',
        fields: [
          'JIMENG_CANVAS_BIN', 'JIMENG_CANVAS_PROJECT_ID', 'JIMENG_CANVAS_VIDEO_RESOLUTION',
          'JIMENG_CANVAS_CREDIT_CEILING', 'JIMENG_CANVAS_TIMEOUT_SECONDS',
          'JIMENG_CANVAS_POLL_INTERVAL_SECONDS',
        ],
        presets: [
          preset('jimeng', '即梦画布 CLI', {
            JIMENG_CANVAS_VIDEO_RESOLUTION: '720p',
            JIMENG_CANVAS_TIMEOUT_SECONDS: '1800',
            JIMENG_CANVAS_POLL_INTERVAL_SECONDS: '5',
          }),
        ],
      },
    ],
  },
  {
    id: 'upload',
    selector: {
      key: 'CAPSULE_MEDIA_UPLOADER',
      default: 'tos',
      options: [
        { value: 'tos', protocol: 'tos', labelKey: 'rc.proto.upload.tos' },
        { value: 's3', protocol: 's3', labelKey: 'rc.proto.upload.s3' },
        { value: 'oss', protocol: 'oss', labelKey: 'rc.proto.upload.oss' },
        { value: 'gcs', protocol: 'gcs', labelKey: 'rc.proto.upload.gcs' },
      ],
    },
    protocols: [
      {
        id: 'tos',
        labelKey: 'rc.proto.upload.tos',
        fields: ['TOS_ACCESS_KEY', 'TOS_SECRET_KEY', 'TOS_BUCKET', 'TOS_REGION', 'TOS_ENDPOINT', 'TOS_KEY_PREFIX', 'TOS_URL_EXPIRES'],
        presets: [preset('tos', '火山引擎 TOS', { TOS_REGION: 'cn-beijing', TOS_ENDPOINT: 'tos-cn-beijing.volces.com', TOS_KEY_PREFIX: 'capsule-cinema/refs/', TOS_URL_EXPIRES: '86400' })],
      },
      {
        id: 's3',
        labelKey: 'rc.proto.upload.s3',
        fields: ['S3_ACCESS_KEY_ID', 'S3_SECRET_ACCESS_KEY', 'S3_BUCKET', 'S3_REGION', 'S3_ENDPOINT', 'S3_KEY_PREFIX', 'S3_URL_EXPIRES'],
        presets: [
          preset('aws', 'AWS S3', { S3_ENDPOINT: '', S3_REGION: 'us-east-1', S3_KEY_PREFIX: 'capsule-cinema/refs/', S3_URL_EXPIRES: '86400' }),
          preset('r2', 'Cloudflare R2', { S3_ENDPOINT: 'https://<account-id>.r2.cloudflarestorage.com', S3_REGION: 'auto', S3_KEY_PREFIX: 'capsule-cinema/refs/', S3_URL_EXPIRES: '86400' }),
          preset('minio', 'MinIO', { S3_ENDPOINT: 'http://localhost:9000', S3_REGION: 'us-east-1', S3_KEY_PREFIX: 'capsule-cinema/refs/', S3_URL_EXPIRES: '86400' }),
        ],
      },
      {
        id: 'oss',
        labelKey: 'rc.proto.upload.oss',
        fields: ['OSS_ACCESS_KEY_ID', 'OSS_ACCESS_KEY_SECRET', 'OSS_BUCKET', 'OSS_ENDPOINT', 'OSS_KEY_PREFIX', 'OSS_URL_EXPIRES'],
        presets: [preset('aliyun', '阿里云 OSS', { OSS_ENDPOINT: 'https://oss-cn-hangzhou.aliyuncs.com', OSS_KEY_PREFIX: 'capsule-cinema/refs/', OSS_URL_EXPIRES: '86400' })],
      },
      {
        id: 'gcs',
        labelKey: 'rc.proto.upload.gcs',
        fields: ['GCS_CREDENTIALS_PATH', 'GCS_BUCKET', 'GCS_PROJECT_ID', 'GCS_KEY_PREFIX', 'GCS_URL_EXPIRES'],
        presets: [preset('google', 'Google Cloud Storage', { GCS_KEY_PREFIX: 'capsule-cinema/refs/', GCS_URL_EXPIRES: '86400' })],
      },
    ],
  },
  {
    id: 'voice',
    selector: {
      key: 'TTS_PROVIDER',
      default: 'local_system',
      options: [
        { value: 'doubao', protocol: 'doubao', labelKey: 'rc.proto.voice.doubao' },
        { value: 'minimax', protocol: 'minimax', labelKey: 'rc.proto.voice.minimax' },
        { value: 'openai', protocol: 'openai', labelKey: 'rc.proto.voice.openai' },
        { value: 'elevenlabs', protocol: 'elevenlabs', labelKey: 'rc.proto.voice.elevenlabs' },
        { value: 'azure', protocol: 'azure', labelKey: 'rc.proto.voice.azure' },
        { value: 'google', protocol: 'google', labelKey: 'rc.proto.voice.google' },
        { value: 'edge', protocol: 'edge', labelKey: 'rc.proto.voice.edge' },
        { value: 'local_system', protocol: 'localSystem', labelKey: 'rc.proto.voice.local' },
      ],
    },
    protocols: [
      {
        id: 'doubao',
        labelKey: 'rc.proto.voice.doubao',
        fields: ['DOUBAO_TTS_API_KEY', 'DOUBAO_TTS_RESOURCE_ID', 'DOUBAO_TTS_MODEL', 'DOUBAO_TTS_SPEAKER', 'DOUBAO_TTS_WS_URL'],
        presets: [preset('doubao', '豆包语音', {
          DOUBAO_TTS_RESOURCE_ID: 'seed-tts-2.0',
          DOUBAO_TTS_MODEL: 'seed-tts-2.0-standard',
          DOUBAO_TTS_SPEAKER: 'zh_female_gaolengyujie_uranus_bigtts',
          DOUBAO_TTS_WS_URL: 'wss://openspeech.bytedance.com/api/v3/tts/bidirection',
        })],
      },
      {
        id: 'minimax',
        labelKey: 'rc.proto.voice.minimax',
        fields: ['MINIMAX_API_KEY', 'MINIMAX_GROUP_ID', 'MINIMAX_BASE_URL'],
        presets: [preset('minimax', 'MiniMax Speech', { MINIMAX_BASE_URL: 'https://api.minimaxi.com' })],
      },
      {
        id: 'openai',
        labelKey: 'rc.proto.voice.openai',
        fields: ['OPENAI_TTS_API_KEY', 'OPENAI_TTS_BASE_URL', 'OPENAI_TTS_MODEL', 'OPENAI_TTS_VOICE'],
        presets: [
          preset('openai', 'OpenAI', { OPENAI_TTS_BASE_URL: 'https://api.openai.com/v1', OPENAI_TTS_MODEL: 'gpt-4o-mini-tts', OPENAI_TTS_VOICE: 'alloy' }),
          preset('custom', '自定义 / Custom', {}),
        ],
      },
      {
        id: 'elevenlabs',
        labelKey: 'rc.proto.voice.elevenlabs',
        fields: ['ELEVENLABS_API_KEY', 'ELEVENLABS_BASE_URL', 'ELEVENLABS_MODEL', 'ELEVENLABS_VOICE_ID'],
        presets: [preset('elevenlabs', 'ElevenLabs', {
          ELEVENLABS_BASE_URL: 'https://api.elevenlabs.io',
          ELEVENLABS_MODEL: 'eleven_multilingual_v2',
          ELEVENLABS_VOICE_ID: 'JBFqnCBsd6RMkjVDRZzb',
        })],
      },
      {
        id: 'azure',
        labelKey: 'rc.proto.voice.azure',
        fields: ['AZURE_TTS_API_KEY', 'AZURE_TTS_REGION', 'AZURE_TTS_VOICE', 'AZURE_TTS_BASE_URL'],
        presets: [preset('azure', 'Azure Speech', { AZURE_TTS_VOICE: 'zh-CN-XiaoxiaoNeural' })],
      },
      {
        id: 'google',
        labelKey: 'rc.proto.voice.google',
        fields: ['GOOGLE_TTS_API_KEY', 'GOOGLE_TTS_BASE_URL', 'GOOGLE_TTS_VOICE', 'GOOGLE_TTS_LANGUAGE_CODE'],
        presets: [preset('google', 'Google Cloud TTS', {
          GOOGLE_TTS_BASE_URL: 'https://texttospeech.googleapis.com',
          GOOGLE_TTS_VOICE: 'cmn-CN-Standard-A',
          GOOGLE_TTS_LANGUAGE_CODE: 'cmn-CN',
        })],
      },
      {
        id: 'edge',
        labelKey: 'rc.proto.voice.edge',
        fields: ['EDGE_TTS_VOICE'],
        presets: [
          preset('xiaoxiao', 'Edge 晓晓', { EDGE_TTS_VOICE: 'zh-CN-XiaoxiaoNeural' }),
          preset('yunxi', 'Edge 云希', { EDGE_TTS_VOICE: 'zh-CN-YunxiNeural' }),
        ],
      },
      {
        id: 'localSystem',
        labelKey: 'rc.proto.voice.local',
        fields: [],
        presets: [],
      },
    ],
  },
  {
    id: 'runtime',
    selector: null,
    protocols: [
      {
        id: 'local',
        labelKey: 'rc.proto.runtime.local',
        fields: [
          'VIDEO_RESOURCES_PATH', 'VIDEO_DEFAULT_FONT_PATH', 'VIDEO_FONT_REGULAR_PATH', 'VIDEO_FONT_BOLD_PATH',
          'CAPSULE_CINEMA_LOCAL_CHANNELS_DIR', 'UV_INDEX_URL', 'PIP_INDEX_URL',
        ],
        presets: [],
      },
    ],
  },
]

const seenKeys = new Set()
export const CONFIG_FIELDS = []
for (const category of CHANNEL_CATEGORIES) {
  if (category.selector) {
    const key = category.selector.key
    if (!seenKeys.has(key)) {
      seenKeys.add(key)
      CONFIG_FIELDS.push({ key, group: category.id, secret: false, selector: true })
    }
  }
  for (const protocol of category.protocols) {
    for (const key of protocol.fields) {
      if (seenKeys.has(key)) continue
      seenKeys.add(key)
      CONFIG_FIELDS.push({ key, group: category.id, secret: SECRET_KEYS.has(key), protocol: protocol.id })
    }
  }
}
export const CONFIG_KEY_MAP = new Map(CONFIG_FIELDS.map((item) => [item.key, item]))
export const CONFIG_KEYS = new Set(CONFIG_FIELDS.map((item) => item.key))

/** Selector default when neither the file nor the environment has a value. */
export function defaultSelectorValue(category, env) {
  if (!category.selector) return ''
  if (category.id === 'image') {
    const chains = [
      ['ARK_API_KEY', 'volcengine-seedream'],
      ['OPENAI_IMAGE_API_KEY', 'openai-images'],
      ['GEMINI_IMAGE_API_KEY', 'gemini-image'],
      ['DASHSCOPE_API_KEY', 'dashscope-image'],
      ['STABILITY_API_KEY', 'stability-image'],
      ['FAL_API_KEY', 'fal-image'],
      ['REPLICATE_API_TOKEN', 'replicate-image'],
    ]
    for (const [key, engine] of chains) if (env(key)) return engine
  }
  if (category.id === 'video') {
    const chains = [
      ['ARK_API_KEY', 'seedance2.0'],
      ['MINIMAX_API_KEY', 'minimax-h3'],
      ['BACH_API_KEY', 'bach-1.0-pro'],
      ['RUNNINGHUB_API_KEY', 'runninghub-minimax-h3-fl2va'],
      ['OPENAI_VIDEO_API_KEY', 'openai-video'],
      ['GEMINI_VIDEO_API_KEY', 'gemini-veo'],
      ['KLING_API_KEY', 'kling'],
      ['KLING_ACCESS_KEY', 'kling'],
      ['KLING_SECRET_KEY', 'kling'],
      ['RUNWAY_API_KEY', 'runway'],
      ['LUMA_API_KEY', 'luma'],
      ['VIDU_API_KEY', 'vidu'],
      ['DASHSCOPE_API_KEY', 'dashscope-video'],
      ['FAL_API_KEY', 'fal-video'],
      ['REPLICATE_API_TOKEN', 'replicate-video'],
    ]
    for (const [key, engine] of chains) if (env(key)) return engine
  }
  if (category.id === 'upload') {
    if (env('TOS_BUCKET')) return 'tos'
    if (env('S3_BUCKET')) return 's3'
    if (env('OSS_BUCKET')) return 'oss'
    if (env('GCS_BUCKET')) return 'gcs'
    return 'tos'
  }
  if (category.id === 'voice') {
    if (env('DOUBAO_TTS_API_KEY')) return 'doubao'
    if (env('MINIMAX_API_KEY')) return 'minimax'
    if (env('OPENAI_TTS_API_KEY')) return 'openai'
    if (env('ELEVENLABS_API_KEY')) return 'elevenlabs'
    if (env('AZURE_TTS_API_KEY')) return 'azure'
    if (env('GOOGLE_TTS_API_KEY')) return 'google'
    return 'local_system'
  }
  return category.selector.default
}
