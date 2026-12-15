export type AgentPresetId = 'claude' | 'codex' | 'hermes' | 'opencode' | 'cline' | 'curl'

export type CatalogModel = {
  id: string
  name: string
  description: string
  family: string
  modificationMethod: string
  contextWindow: number | null
  maxOutputTokens: number | null
  inputPer1m: string | null
  cachedInputPer1m: string | null
  outputPer1m: string | null
  supportsVision: boolean
  supportsTools: boolean
  supportsReasoning: boolean
  isRouter: boolean
}

export type CatalogSnapshot = {
  models: CatalogModel[]
  families?: string[]
  defaults?: Record<string, string>
  clientSnippets?: Record<string, Record<string, unknown>>
  apiBaseUrl: string
  fetchedAt: number
  latencyMs: number
  authenticated: boolean
  error: string | null
}

export type AccountStatus = {
  hasKey: boolean
  keyHint: string | null
  protection: 'os-keyring' | 'unavailable'
  apiBaseUrl: string
  defaultModel: string
  defaultAgent: AgentPresetId
}

export type ConnectionTestResult = {
  ok: boolean
  status: number
  latencyMs: number
  modelCount: number
  authenticated: boolean
  message: string
}

export type LaunchResult = {
  ok: boolean
  message: string
  terminalId?: string
}

declare module 'orca' {
  interface PluginRequests {
    'bf16.catalog.get': { input: { force?: boolean }; output: CatalogSnapshot }
    'bf16.account.status': { input: Record<string, never>; output: AccountStatus }
    'bf16.account.saveKey': { input: { apiKey: string }; output: AccountStatus }
    'bf16.account.clearKey': { input: Record<string, never>; output: AccountStatus }
    'bf16.account.test': { input: Record<string, never>; output: ConnectionTestResult }
    'bf16.settings.select': {
      input: { defaultModel?: string; defaultAgent?: AgentPresetId }
      output: AccountStatus
    }
    'bf16.workspace.launch': {
      input: { agent: 'claude' | 'codex' | 'hermes' | 'opencode'; model: string }
      output: LaunchResult
    }
  }

  interface PluginPanelEvents {
    'bf16.catalog.updated': CatalogSnapshot
  }
}
