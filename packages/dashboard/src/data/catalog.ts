import type { ProviderId } from '@vm-swarm/shared';

export type CatalogCategory = 'Subscriptions' | 'API Keys' | 'Cloud & Routers' | 'Local';
export type CatalogAuth = 'OAuth' | 'CLI' | 'API Key' | 'Cloud' | 'Local';

export interface CatalogProvider {
  id: string;
  name: string;
  category: CatalogCategory;
  auth: CatalogAuth;
  backendProvider: ProviderId;
  logoId: string;
  envVar?: string;
  apiUrl?: string;
  models: string[];
  popular?: boolean;
}

export const PRIMARY_PROVIDERS: CatalogProvider[] = [
  {
    id: 'antigravity',
    name: 'Antigravity',
    category: 'Subscriptions',
    auth: 'OAuth',
    backendProvider: 'gemini',
    logoId: 'antigravity',
    models: ['gemini-2.5-pro', 'gemini-2.5-flash'],
    popular: true,
  },
  {
    id: 'claude',
    name: 'Claude',
    category: 'Subscriptions',
    auth: 'OAuth',
    backendProvider: 'claude',
    logoId: 'claude',
    models: ['sonnet', 'opus', 'haiku'],
    popular: true,
  },
  {
    id: 'chatgpt',
    name: 'ChatGPT',
    category: 'Subscriptions',
    auth: 'OAuth',
    backendProvider: 'codex',
    logoId: 'chatgpt',
    models: ['gpt-5', 'o3', 'gpt-4.1'],
    popular: true,
  },
];

export const CURATED_EXTRA_PROVIDERS: CatalogProvider[] = [
  {
    id: 'gemini-cli',
    name: 'Gemini CLI',
    category: 'Subscriptions',
    auth: 'OAuth',
    backendProvider: 'gemini',
    logoId: 'gemini-cli',
    models: ['gemini-2.5-pro', 'gemini-2.5-flash'],
    popular: true,
  },
  {
    id: 'claude-secondary',
    name: 'Claude (Isolated OAuth)',
    category: 'Subscriptions',
    auth: 'OAuth',
    backendProvider: 'claude',
    logoId: 'claude',
    models: ['sonnet', 'opus'],
    popular: true,
  },
  {
    id: 'codex-secondary',
    name: 'ChatGPT / Codex (Isolated OAuth)',
    category: 'Subscriptions',
    auth: 'OAuth',
    backendProvider: 'codex',
    logoId: 'chatgpt',
    models: ['gpt-5', 'o3'],
    popular: true,
  },
  {
    id: 'github-copilot',
    name: 'GitHub Copilot',
    category: 'Subscriptions',
    auth: 'OAuth',
    backendProvider: 'codex',
    logoId: 'github-copilot',
    models: ['gpt-4.1', 'claude-sonnet-4'],
    popular: true,
  },
  {
    id: 'cursor',
    name: 'Cursor',
    category: 'Subscriptions',
    auth: 'CLI',
    backendProvider: 'codex',
    logoId: 'cursor',
    models: [],
    popular: true,
  },
  {
    id: 'windsurf',
    name: 'Windsurf',
    category: 'Subscriptions',
    auth: 'CLI',
    backendProvider: 'codex',
    logoId: 'windsurf',
    models: [],
    popular: true,
  },
  {
    id: 'cline',
    name: 'Cline',
    category: 'Subscriptions',
    auth: 'CLI',
    backendProvider: 'codex',
    logoId: 'cline',
    models: [],
  },
  {
    id: 'ollama',
    name: 'Ollama',
    category: 'Local',
    auth: 'Local',
    backendProvider: 'codex',
    logoId: 'ollama',
    apiUrl: 'http://localhost:11434/v1',
    models: ['qwen3-coder', 'deepseek-r1', 'llama3.3'],
    popular: true,
  },
  {
    id: 'lmstudio',
    name: 'LM Studio',
    category: 'Local',
    auth: 'Local',
    backendProvider: 'codex',
    logoId: 'lmstudio',
    apiUrl: 'http://localhost:1234/v1',
    models: [],
    popular: true,
  },
  {
    id: 'vllm',
    name: 'vLLM',
    category: 'Local',
    auth: 'Local',
    backendProvider: 'codex',
    logoId: 'vllm',
    apiUrl: 'http://localhost:8000/v1',
    models: [],
  },
  {
    id: 'llamacpp',
    name: 'llama.cpp',
    category: 'Local',
    auth: 'Local',
    backendProvider: 'codex',
    logoId: 'llamacpp',
    apiUrl: 'http://localhost:8080/v1',
    models: [],
  },
  {
    id: 'custom-openai',
    name: 'Custom OpenAI-Compatible',
    category: 'Local',
    auth: 'Local',
    backendProvider: 'codex',
    logoId: 'custom-openai',
    apiUrl: 'https://api.example.com/v1',
    models: [],
  },
];

const FALLBACK_API_PROVIDERS: CatalogProvider[] = [
  { id: 'anthropic', name: 'Anthropic', category: 'API Keys', auth: 'API Key', backendProvider: 'claude', logoId: 'anthropic', envVar: 'ANTHROPIC_API_KEY', models: ['claude-sonnet-4-5', 'claude-opus-4-1'], popular: true },
  { id: 'openai', name: 'OpenAI', category: 'API Keys', auth: 'API Key', backendProvider: 'codex', logoId: 'openai', envVar: 'OPENAI_API_KEY', models: ['gpt-5', 'o3'], popular: true },
  { id: 'google', name: 'Google AI Studio', category: 'API Keys', auth: 'API Key', backendProvider: 'gemini', logoId: 'google', envVar: 'GEMINI_API_KEY', models: ['gemini-2.5-pro', 'gemini-2.5-flash'], popular: true },
  { id: 'openrouter', name: 'OpenRouter', category: 'Cloud & Routers', auth: 'API Key', backendProvider: 'codex', logoId: 'openrouter', envVar: 'OPENROUTER_API_KEY', models: [], popular: true },
  { id: 'deepseek', name: 'DeepSeek', category: 'API Keys', auth: 'API Key', backendProvider: 'codex', logoId: 'deepseek', envVar: 'DEEPSEEK_API_KEY', models: ['deepseek-chat', 'deepseek-reasoner'], popular: true },
  { id: 'xai', name: 'xAI', category: 'API Keys', auth: 'API Key', backendProvider: 'codex', logoId: 'xai', envVar: 'XAI_API_KEY', models: ['grok-3'], popular: true },
  { id: 'mistral', name: 'Mistral', category: 'API Keys', auth: 'API Key', backendProvider: 'codex', logoId: 'mistral', envVar: 'MISTRAL_API_KEY', models: ['codestral-latest'], popular: true },
  { id: 'groq', name: 'Groq', category: 'Cloud & Routers', auth: 'API Key', backendProvider: 'codex', logoId: 'groq', envVar: 'GROQ_API_KEY', models: [], popular: true },
  { id: 'amazon-bedrock', name: 'Amazon Bedrock', category: 'Cloud & Routers', auth: 'Cloud', backendProvider: 'claude', logoId: 'amazon-bedrock', models: [], popular: true },
  { id: 'google-vertex', name: 'Google Vertex AI', category: 'Cloud & Routers', auth: 'Cloud', backendProvider: 'gemini', logoId: 'google-vertex', models: [], popular: true },
  { id: 'azure', name: 'Azure OpenAI', category: 'Cloud & Routers', auth: 'Cloud', backendProvider: 'codex', logoId: 'azure', models: [], popular: true },
  { id: 'togetherai', name: 'Together AI', category: 'Cloud & Routers', auth: 'API Key', backendProvider: 'codex', logoId: 'togetherai', envVar: 'TOGETHER_API_KEY', models: [], popular: true },
  { id: 'fireworks-ai', name: 'Fireworks AI', category: 'Cloud & Routers', auth: 'API Key', backendProvider: 'codex', logoId: 'fireworks-ai', envVar: 'FIREWORKS_API_KEY', models: [], popular: true },
  { id: 'cerebras', name: 'Cerebras', category: 'Cloud & Routers', auth: 'API Key', backendProvider: 'codex', logoId: 'cerebras', envVar: 'CEREBRAS_API_KEY', models: [], popular: true },
  { id: 'deepinfra', name: 'DeepInfra', category: 'Cloud & Routers', auth: 'API Key', backendProvider: 'codex', logoId: 'deepinfra', envVar: 'DEEPINFRA_API_KEY', models: [], popular: true },
  { id: 'perplexity', name: 'Perplexity', category: 'API Keys', auth: 'API Key', backendProvider: 'codex', logoId: 'perplexity', envVar: 'PERPLEXITY_API_KEY', models: [], popular: true },
];

const POPULAR_IDS = new Set([
  'openrouter',
  'anthropic',
  'openai',
  'google',
  'deepseek',
  'xai',
  'mistral',
  'groq',
  'perplexity',
  'amazon-bedrock',
  'google-vertex',
  'google-vertex-anthropic',
  'azure',
  'togetherai',
  'fireworks-ai',
  'cerebras',
  'deepinfra',
  'huggingface',
  'cohere',
  'alibaba',
  'moonshotai',
  'zhipuai',
  'minimax',
  'cloudflare-workers-ai',
  'cloudflare-ai-gateway',
  'vercel',
  'nvidia',
  'sambanova',
  'nebius',
  'baseten',
  'replicate',
]);

const CLOUD_ROUTER_KEYWORDS = [
  'router',
  'gateway',
  'bedrock',
  'vertex',
  'azure',
  'cloudflare',
  'vercel',
  'together',
  'fireworks',
  'cerebras',
  'deepinfra',
  'huggingface',
  'replicate',
  'sambanova',
  'nvidia',
  'baseten',
  'nebius',
  'groq',
  'lambda',
  'modal',
  'hyperbolic',
  'novita',
  'chutes',
  'scaleway',
  'ovh',
  'digitalocean',
  'helicone',
  'portkey',
];

function inferBackendProvider(id: string): ProviderId {
  const k = id.toLowerCase();
  if (k.includes('anthropic') || k.includes('claude')) return 'claude';
  if (k.includes('google') || k.includes('gemini') || k.includes('antigravity')) return 'gemini';
  return 'codex';
}

function classifyModelsDevEntry(id: string, name: string): { category: CatalogCategory; auth: CatalogAuth } {
  const key = `${id} ${name}`.toLowerCase();
  if (key.includes('copilot') || key.includes('coding-plan') || key.includes('token-plan')) {
    return { category: 'Subscriptions', auth: 'OAuth' };
  }
  if (key.includes('ollama') || key.includes('lmstudio') || key.includes('local')) {
    return { category: 'Local', auth: 'Local' };
  }
  if (key.includes('bedrock') || key.includes('vertex') || key.includes('azure')) {
    return { category: 'Cloud & Routers', auth: 'Cloud' };
  }
  if (CLOUD_ROUTER_KEYWORDS.some((kw) => key.includes(kw))) {
    return { category: 'Cloud & Routers', auth: 'API Key' };
  }
  return { category: 'API Keys', auth: 'API Key' };
}

const CACHE_KEY = 'isomer_models_dev_catalog_v1';
const CACHE_TTL_MS = 60 * 60 * 1000;

interface RawModelsDevProvider {
  id?: string;
  name?: string;
  env?: string[];
  api?: string;
  models?: Record<string, unknown>;
}

function mergeWithCurated(remoteList: CatalogProvider[]): CatalogProvider[] {
  const seen = new Set<string>(CURATED_EXTRA_PROVIDERS.map((p) => p.id));
  const merged = [...CURATED_EXTRA_PROVIDERS];
  for (const item of remoteList) {
    if (seen.has(item.id)) continue;
    seen.add(item.id);
    merged.push(item);
  }
  return merged.sort((a, b) => {
    const ap = a.popular ? 0 : 1;
    const bp = b.popular ? 0 : 1;
    if (ap !== bp) return ap - bp;
    return a.name.localeCompare(b.name);
  });
}

export function getInitialCatalog(): CatalogProvider[] {
  return mergeWithCurated(FALLBACK_API_PROVIDERS);
}

export async function fetchLiveCatalog(): Promise<CatalogProvider[]> {
  try {
    const cachedRaw = sessionStorage.getItem(CACHE_KEY);
    if (cachedRaw) {
      const parsed = JSON.parse(cachedRaw) as { ts: number; items: CatalogProvider[] };
      if (Date.now() - parsed.ts < CACHE_TTL_MS && Array.isArray(parsed.items) && parsed.items.length > 0) {
        return mergeWithCurated(parsed.items);
      }
    }
  } catch {
    // ignore storage errors
  }

  try {
    const res = await fetch('https://models.dev/api.json');
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = (await res.json()) as Record<string, RawModelsDevProvider>;
    const items: CatalogProvider[] = [];

    for (const [key, raw] of Object.entries(data)) {
      const id = (raw?.id || key).trim();
      if (!id) continue;
      const name = (raw?.name || id).trim();
      const { category, auth } = classifyModelsDevEntry(id, name);
      const modelKeys = raw?.models ? Object.keys(raw.models).slice(0, 20) : [];
      items.push({
        id,
        name,
        category,
        auth,
        backendProvider: inferBackendProvider(id),
        logoId: id,
        envVar: raw?.env?.[0],
        apiUrl: raw?.api,
        models: modelKeys,
        popular: POPULAR_IDS.has(id),
      });
    }

    try {
      sessionStorage.setItem(CACHE_KEY, JSON.stringify({ ts: Date.now(), items }));
    } catch {
      // ignore quota errors
    }

    return mergeWithCurated(items);
  } catch {
    return getInitialCatalog();
  }
}

export interface CatalogModelEntry {
  id: string;
  name: string;
  providerId: string;
  providerName: string;
  logoId: string;
  backendProvider: ProviderId;
  contextLimit?: number;
  reasoning?: boolean;
  toolCall?: boolean;
  popular?: boolean;
}

const MODELS_CACHE_KEY = 'isomer_models_dev_models_v1';

const FALLBACK_MODELS: CatalogModelEntry[] = [
  { id: 'claude-sonnet-4-5', name: 'Claude Sonnet 4.5', providerId: 'anthropic', providerName: 'Anthropic', logoId: 'claude', backendProvider: 'claude', contextLimit: 200_000, reasoning: true, toolCall: true, popular: true },
  { id: 'claude-opus-4-1', name: 'Claude Opus 4.1', providerId: 'anthropic', providerName: 'Anthropic', logoId: 'claude', backendProvider: 'claude', contextLimit: 200_000, reasoning: true, toolCall: true, popular: true },
  { id: 'claude-haiku-3-5', name: 'Claude Haiku 3.5', providerId: 'anthropic', providerName: 'Anthropic', logoId: 'claude', backendProvider: 'claude', contextLimit: 200_000, toolCall: true, popular: true },
  { id: 'gemini-2.5-pro', name: 'Gemini 2.5 Pro', providerId: 'google', providerName: 'Google / Antigravity', logoId: 'antigravity', backendProvider: 'gemini', contextLimit: 1_048_576, reasoning: true, toolCall: true, popular: true },
  { id: 'gemini-2.5-flash', name: 'Gemini 2.5 Flash', providerId: 'google', providerName: 'Google / Antigravity', logoId: 'antigravity', backendProvider: 'gemini', contextLimit: 1_048_576, reasoning: true, toolCall: true, popular: true },
  { id: 'gpt-5', name: 'GPT-5', providerId: 'openai', providerName: 'OpenAI', logoId: 'chatgpt', backendProvider: 'codex', contextLimit: 400_000, reasoning: true, toolCall: true, popular: true },
  { id: 'o3', name: 'o3', providerId: 'openai', providerName: 'OpenAI', logoId: 'chatgpt', backendProvider: 'codex', contextLimit: 200_000, reasoning: true, toolCall: true, popular: true },
  { id: 'gpt-4.1', name: 'GPT-4.1', providerId: 'openai', providerName: 'OpenAI', logoId: 'chatgpt', backendProvider: 'codex', contextLimit: 1_048_576, toolCall: true, popular: true },
];

interface RawModelsDevModel {
  id?: string;
  name?: string;
  reasoning?: boolean;
  tool_call?: boolean;
  limit?: { context?: number };
}

export function getInitialModels(): CatalogModelEntry[] {
  return [...FALLBACK_MODELS];
}

export async function fetchLiveModels(): Promise<CatalogModelEntry[]> {
  try {
    const cachedRaw = sessionStorage.getItem(MODELS_CACHE_KEY);
    if (cachedRaw) {
      const parsed = JSON.parse(cachedRaw) as { ts: number; items: CatalogModelEntry[] };
      if (Date.now() - parsed.ts < CACHE_TTL_MS && Array.isArray(parsed.items) && parsed.items.length > 0) {
        return parsed.items;
      }
    }
  } catch {
    // ignore storage errors
  }

  try {
    const res = await fetch('https://models.dev/api.json');
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = (await res.json()) as Record<string, RawModelsDevProvider>;
    const seen = new Set<string>();
    const items: CatalogModelEntry[] = [];

    for (const [providerKey, raw] of Object.entries(data)) {
      const providerId = (raw?.id || providerKey).trim();
      if (!providerId) continue;
      if (!POPULAR_IDS.has(providerId)) continue;
      const providerName = (raw?.name || providerId).trim();
      const backendProvider = inferBackendProvider(providerId);
      const logoId =
        providerId === 'anthropic'
          ? 'claude'
          : providerId === 'openai'
            ? 'chatgpt'
            : providerId === 'google'
              ? 'antigravity'
              : providerId;
      const modelsObj = (raw?.models ?? {}) as Record<string, RawModelsDevModel>;
      for (const [modelKey, modelRaw] of Object.entries(modelsObj).slice(0, 30)) {
        const modelId = (modelRaw?.id || modelKey).trim();
        if (!modelId) continue;
        const dedupeKey = `${providerId}:${modelId}`;
        if (seen.has(dedupeKey)) continue;
        seen.add(dedupeKey);
        items.push({
          id: modelId,
          name: (modelRaw?.name || modelId).trim(),
          providerId,
          providerName,
          logoId,
          backendProvider,
          contextLimit: typeof modelRaw?.limit?.context === 'number' ? modelRaw.limit.context : undefined,
          reasoning: Boolean(modelRaw?.reasoning),
          toolCall: Boolean(modelRaw?.tool_call),
          popular: POPULAR_IDS.has(providerId),
        });
      }
    }

    const merged: CatalogModelEntry[] = [...FALLBACK_MODELS];
    const fbKeys = new Set(FALLBACK_MODELS.map((m) => `${m.providerId}:${m.id}`));
    for (const it of items) {
      if (!fbKeys.has(`${it.providerId}:${it.id}`)) {
        merged.push(it);
      }
    }

    try {
      sessionStorage.setItem(MODELS_CACHE_KEY, JSON.stringify({ ts: Date.now(), items: merged }));
    } catch {
      // ignore quota errors
    }

    return merged;
  } catch {
    return getInitialModels();
  }
}
