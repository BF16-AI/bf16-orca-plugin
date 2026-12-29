import type { AgentPresetId, CatalogModel } from './protocol'

export type AgentSnippet = {
  id: AgentPresetId
  label: string
  protocol: string
  summary: string
  language: string
  code: string
  launchable: boolean
  launchLabel?: string
}

export function normalizeBaseUrl(raw: string): string {
  const trimmed = (raw || 'https://api.bf16.ai/v1').trim().replace(/\/+$/, '')
  return trimmed || 'https://api.bf16.ai/v1'
}

export function anthropicRootUrl(apiBaseUrl: string): string {
  const normalized = normalizeBaseUrl(apiBaseUrl)
  return normalized.endsWith('/v1') ? normalized.slice(0, -3) : normalized
}

const DEFAULT_MODEL = 'deepseek/deepseek-v4.1-flash-uncensored'
// Same rule as MODEL_ID_PATTERN in worker/main.mjs, which builds the launch commands.
const MODEL_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:/-]{0,127}$/

function safeModelId(raw: string): string {
  const candidate = (raw || '').trim()
  return MODEL_ID_PATTERN.test(candidate) ? candidate : DEFAULT_MODEL
}

export type SnippetCatalog = {
  models: CatalogModel[]
  defaults?: Record<string, string>
}

function buildOpenCodeModels(models: CatalogModel[], model: string): Record<string, unknown> {
  const concrete = models.filter((m) => !m.isRouter)
  if (concrete.length === 0) {
    return { [model]: { name: model, limit: { context: 1048576, output: 32768 } } }
  }
  return Object.fromEntries(
    concrete.map((m) => [
      m.id,
      {
        name: m.name,
        ...(m.supportsVision ? { attachment: true } : {}),
        reasoning: m.supportsReasoning,
        temperature: true,
        tool_call: m.supportsTools,
        modalities: {
          input: m.supportsVision ? ['text', 'image'] : ['text'],
          output: ['text']
        },
        // Clients send the output limit with every request and the full amount is
        // reserved from the balance until the reply ends, so stay below the maximum.
        limit: {
          context: m.contextWindow || 1048576,
          output: Math.min(m.maxOutputTokens || 32768, 32768)
        }
      }
    ])
  )
}

/** Only model IDs, names, and numbers come from the catalog; the rest is fixed here. */
export function buildAgentSnippet(
  agent: AgentPresetId,
  modelId: string,
  apiBaseUrl: string,
  catalog?: SnippetCatalog | null
): AgentSnippet {
  const baseUrl = normalizeBaseUrl(apiBaseUrl)
  const rootUrl = anthropicRootUrl(baseUrl)
  const model = safeModelId(modelId)

  switch (agent) {
    case 'claude':
      return {
        id: 'claude',
        label: 'Claude Code',
        protocol: 'Native Anthropic Messages (/v1/messages)',
        summary:
          'Point Claude Code at bf16.ai for uncensored 1M-context coding sessions inside Orca Chat, Terminal, or Orca Bots.',
        language: 'bash',
        code: [
          `export ANTHROPIC_BASE_URL="${rootUrl}"`,
          'export ANTHROPIC_AUTH_TOKEN="$BF16_API_KEY"',
          `export ANTHROPIC_MODEL="${model}"`,
          'claude'
        ].join('\n'),
        launchable: true,
        launchLabel: 'Launch Claude Code in Workspace'
      }

    case 'codex':
      return {
        id: 'codex',
        label: 'Codex CLI',
        protocol: 'Native OpenAI Responses (/v1/responses)',
        summary:
          'Run OpenAI Codex CLI on bf16.ai with automatic prompt caching, tool calling, and strict Zero Data Retention.',
        language: 'bash',
        code: [
          `export OPENAI_BASE_URL="${baseUrl}"`,
          'export OPENAI_API_KEY="$BF16_API_KEY"',
          `codex -m "${model}"`
        ].join('\n'),
        launchable: true,
        launchLabel: 'Launch Codex CLI in Workspace'
      }

    case 'hermes':
      return {
        id: 'hermes',
        label: 'Hermes Agent (Official Catalog)',
        protocol: 'Nous Research Official Plugin Catalog',
        summary:
          'Install the official bf16-provider plugin once — Orca automatically discovers Hermes models for native Chat and Orca Bots.',
        language: 'bash',
        code: [
          'hermes plugins install bf16-provider --enable',
          'export BF16_API_KEY="sk-bf16-..."',
          `hermes config set model.default "${model}"`,
          'hermes'
        ].join('\n'),
        launchable: true,
        launchLabel: 'Install Official Hermes Plugin'
      }

    case 'opencode': {
      const smallModel = catalog?.defaults?.fast
      const code = JSON.stringify(
        {
          $schema: 'https://opencode.ai/config.json',
          ...(smallModel ? { small_model: `bf16/${safeModelId(smallModel)}` } : {}),
          provider: {
            bf16: {
              npm: '@ai-sdk/openai-compatible',
              name: 'bf16.ai',
              options: {
                baseURL: baseUrl,
                apiKey: '{env:BF16_API_KEY}'
              },
              models: buildOpenCodeModels(catalog?.models ?? [], model)
            }
          },
          model: `bf16/${model}`
        },
        null,
        2
      )
      return {
        id: 'opencode',
        label: 'OpenCode',
        protocol: 'OpenAI-Compatible (/v1/chat/completions)',
        summary:
          'Add bf16.ai to opencode.json so every Orca OpenCode workspace tab picks up live 1M-context uncensored models.',
        language: 'json',
        code,
        launchable: true,
        launchLabel: 'Open OpenCode Terminal'
      }
    }

    case 'cline':
      return {
        id: 'cline',
        label: 'Cline / Roo Code',
        protocol: 'OpenAI-Compatible + Public /v1/models',
        summary:
          'Select "OpenAI Compatible" in Cline or Roo Code settings and paste the endpoint below (models auto-discover without a key).',
        language: 'text',
        code: [
          'API Provider: OpenAI Compatible',
          `Base URL:     ${baseUrl}`,
          'API Key:      sk-bf16-...',
          `Model ID:     ${model}`
        ].join('\n'),
        launchable: false
      }

    case 'curl':
      return {
        id: 'curl',
        label: 'cURL / Smoke Test',
        protocol: 'Public /v1/models + Chat Completions',
        summary:
          'Verify live model discovery (no key required) and test an authenticated completion request.',
        language: 'bash',
        code: [
          '# 1. Public keyless model catalog',
          `curl -s "${baseUrl}/models" | jq '.data[].id'`,
          '',
          '# 2. Authenticated chat completion',
          `curl -s "${baseUrl}/chat/completions" \\`,
          '  -H "Authorization: Bearer $BF16_API_KEY" \\',
          '  -H "Content-Type: application/json" \\',
          `  -d '{"model":"${model}","messages":[{"role":"user","content":"Reply with OK"}]}'`
        ].join('\n'),
        launchable: false
      }
  }
}

export function formatContextWindow(tokens: number | null): string {
  if (!tokens || tokens <= 0) return 'Auto'
  if (tokens >= 1_000_000) return '1M ctx'
  if (tokens >= 1000) return `${Math.round(tokens / 1024)}K ctx`
  return `${tokens} ctx`
}

export function formatPricing(
  input: string | null,
  output: string | null,
  cached: string | null
): string {
  if (!input || !output) return 'Dynamic router'
  const base = `$${input} / $${output} per 1M`
  return cached ? `${base} (cache $${cached})` : base
}
