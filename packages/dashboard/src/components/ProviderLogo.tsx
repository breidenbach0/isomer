import { useState } from 'react';
import claudeColorUrl from '@lobehub/icons-static-svg/icons/claude-color.svg';
import openaiUrl from '@lobehub/icons-static-svg/icons/openai.svg';
import geminiColorUrl from '@lobehub/icons-static-svg/icons/gemini-color.svg';
import googleColorUrl from '@lobehub/icons-static-svg/icons/google-color.svg';
import deepseekColorUrl from '@lobehub/icons-static-svg/icons/deepseek-color.svg';
import githubCopilotUrl from '@lobehub/icons-static-svg/icons/githubcopilot.svg';
import cursorUrl from '@lobehub/icons-static-svg/icons/cursor.svg';
import windsurfUrl from '@lobehub/icons-static-svg/icons/windsurf.svg';
import clineUrl from '@lobehub/icons-static-svg/icons/cline.svg';
import openrouterUrl from '@lobehub/icons-static-svg/icons/openrouter.svg';
import mistralColorUrl from '@lobehub/icons-static-svg/icons/mistral-color.svg';
import groqUrl from '@lobehub/icons-static-svg/icons/groq.svg';
import ollamaUrl from '@lobehub/icons-static-svg/icons/ollama.svg';
import perplexityColorUrl from '@lobehub/icons-static-svg/icons/perplexity-color.svg';
import xaiUrl from '@lobehub/icons-static-svg/icons/xai.svg';
import cohereColorUrl from '@lobehub/icons-static-svg/icons/cohere-color.svg';
import bedrockColorUrl from '@lobehub/icons-static-svg/icons/bedrock-color.svg';
import vertexaiColorUrl from '@lobehub/icons-static-svg/icons/vertexai-color.svg';
import azureColorUrl from '@lobehub/icons-static-svg/icons/azure-color.svg';
import togetherColorUrl from '@lobehub/icons-static-svg/icons/together-color.svg';
import fireworksColorUrl from '@lobehub/icons-static-svg/icons/fireworks-color.svg';
import huggingfaceColorUrl from '@lobehub/icons-static-svg/icons/huggingface-color.svg';
import qwenColorUrl from '@lobehub/icons-static-svg/icons/qwen-color.svg';
import kimiColorUrl from '@lobehub/icons-static-svg/icons/kimi-color.svg';
import moonshotUrl from '@lobehub/icons-static-svg/icons/moonshot.svg';
import zhipuColorUrl from '@lobehub/icons-static-svg/icons/zhipu-color.svg';
import minimaxColorUrl from '@lobehub/icons-static-svg/icons/minimax-color.svg';
import cloudflareColorUrl from '@lobehub/icons-static-svg/icons/cloudflare-color.svg';
import vercelUrl from '@lobehub/icons-static-svg/icons/vercel.svg';
import lmstudioUrl from '@lobehub/icons-static-svg/icons/lmstudio.svg';
import cerebrasColorUrl from '@lobehub/icons-static-svg/icons/cerebras-color.svg';
import deepinfraColorUrl from '@lobehub/icons-static-svg/icons/deepinfra-color.svg';
import nvidiaColorUrl from '@lobehub/icons-static-svg/icons/nvidia-color.svg';
import replicateUrl from '@lobehub/icons-static-svg/icons/replicate.svg';
import sambanovaColorUrl from '@lobehub/icons-static-svg/icons/sambanova-color.svg';

interface IconEntry {
  url: string;
  invertOnDark: boolean;
}

const LOCAL_ICONS: Record<string, IconEntry> = {
  antigravity: { url: `${import.meta.env.BASE_URL}logos/antigravity.svg`, invertOnDark: false },
  claude: { url: claudeColorUrl, invertOnDark: false },
  anthropic: { url: claudeColorUrl, invertOnDark: false },
  'claude-secondary': { url: claudeColorUrl, invertOnDark: false },
  chatgpt: { url: openaiUrl, invertOnDark: true },
  codex: { url: openaiUrl, invertOnDark: true },
  'codex-secondary': { url: openaiUrl, invertOnDark: true },
  openai: { url: openaiUrl, invertOnDark: true },
  gemini: { url: geminiColorUrl, invertOnDark: false },
  'gemini-cli': { url: geminiColorUrl, invertOnDark: false },
  google: { url: googleColorUrl, invertOnDark: false },
  'google-ai-studio': { url: geminiColorUrl, invertOnDark: false },
  deepseek: { url: deepseekColorUrl, invertOnDark: false },
  'github-copilot': { url: githubCopilotUrl, invertOnDark: true },
  githubcopilot: { url: githubCopilotUrl, invertOnDark: true },
  cursor: { url: cursorUrl, invertOnDark: true },
  windsurf: { url: windsurfUrl, invertOnDark: true },
  cline: { url: clineUrl, invertOnDark: true },
  openrouter: { url: openrouterUrl, invertOnDark: true },
  mistral: { url: mistralColorUrl, invertOnDark: false },
  groq: { url: groqUrl, invertOnDark: true },
  ollama: { url: ollamaUrl, invertOnDark: true },
  'ollama-cloud': { url: ollamaUrl, invertOnDark: true },
  perplexity: { url: perplexityColorUrl, invertOnDark: false },
  xai: { url: xaiUrl, invertOnDark: true },
  grok: { url: xaiUrl, invertOnDark: true },
  cohere: { url: cohereColorUrl, invertOnDark: false },
  'amazon-bedrock': { url: bedrockColorUrl, invertOnDark: false },
  bedrock: { url: bedrockColorUrl, invertOnDark: false },
  'google-vertex': { url: vertexaiColorUrl, invertOnDark: false },
  'google-vertex-anthropic': { url: vertexaiColorUrl, invertOnDark: false },
  azure: { url: azureColorUrl, invertOnDark: false },
  'azure-cognitive-services': { url: azureColorUrl, invertOnDark: false },
  togetherai: { url: togetherColorUrl, invertOnDark: false },
  together: { url: togetherColorUrl, invertOnDark: false },
  'fireworks-ai': { url: fireworksColorUrl, invertOnDark: false },
  fireworks: { url: fireworksColorUrl, invertOnDark: false },
  huggingface: { url: huggingfaceColorUrl, invertOnDark: false },
  qwen: { url: qwenColorUrl, invertOnDark: false },
  alibaba: { url: qwenColorUrl, invertOnDark: false },
  'alibaba-cn': { url: qwenColorUrl, invertOnDark: false },
  kimi: { url: kimiColorUrl, invertOnDark: false },
  'kimi-for-coding': { url: kimiColorUrl, invertOnDark: false },
  moonshotai: { url: moonshotUrl, invertOnDark: true },
  'moonshotai-cn': { url: moonshotUrl, invertOnDark: true },
  zhipuai: { url: zhipuColorUrl, invertOnDark: false },
  'zhipuai-coding-plan': { url: zhipuColorUrl, invertOnDark: false },
  minimax: { url: minimaxColorUrl, invertOnDark: false },
  'minimax-cn': { url: minimaxColorUrl, invertOnDark: false },
  'minimax-coding-plan': { url: minimaxColorUrl, invertOnDark: false },
  'cloudflare-workers-ai': { url: cloudflareColorUrl, invertOnDark: false },
  'cloudflare-ai-gateway': { url: cloudflareColorUrl, invertOnDark: false },
  vercel: { url: vercelUrl, invertOnDark: true },
  lmstudio: { url: lmstudioUrl, invertOnDark: true },
  cerebras: { url: cerebrasColorUrl, invertOnDark: false },
  deepinfra: { url: deepinfraColorUrl, invertOnDark: false },
  nvidia: { url: nvidiaColorUrl, invertOnDark: false },
  replicate: { url: replicateUrl, invertOnDark: true },
  sambanova: { url: sambanovaColorUrl, invertOnDark: false },
};

interface ProviderLogoProps {
  id: string;
  name: string;
  size?: number;
  className?: string;
}

export function ProviderLogo({ id, name, size = 24, className = '' }: ProviderLogoProps) {
  const [remoteFailed, setRemoteFailed] = useState(false);
  const key = id.toLowerCase();
  const local = LOCAL_ICONS[key];

  if (local) {
    return (
      <img
        src={local.url}
        alt={name}
        width={size}
        height={size}
        style={{ width: size, height: size }}
        className={`object-contain shrink-0 select-none ${
          local.invertOnDark ? 'brightness-0 invert' : ''
        } ${className}`}
      />
    );
  }

  if (!remoteFailed && !['vllm', 'llamacpp', 'custom-openai'].includes(key)) {
    return (
      <img
        src={`https://models.dev/logos/${encodeURIComponent(key)}.svg`}
        alt={name}
        width={size}
        height={size}
        style={{ width: size, height: size }}
        loading="lazy"
        onError={() => setRemoteFailed(true)}
        className={`object-contain shrink-0 select-none brightness-0 invert opacity-90 ${className}`}
      />
    );
  }

  const monogram =
    name
      .replace(/[^A-Za-z0-9]/g, '')
      .slice(0, 2)
      .toUpperCase() || 'AI';

  return (
    <span
      style={{ width: size, height: size, fontSize: Math.max(10, Math.round(size * 0.44)) }}
      className={`inline-flex items-center justify-center rounded-md bg-white/[0.06] border border-white/[0.08] font-semibold tracking-tight text-zinc-200 shrink-0 select-none ${className}`}
      aria-hidden="true"
    >
      {monogram}
    </span>
  );
}
