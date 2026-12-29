const DEFAULT_API_BASE_URL = 'https://api.bf16.ai/v1'
const DEFAULT_MODEL = 'deepseek/deepseek-v4.1-flash-uncensored'
const DEFAULT_AGENT = 'claude'
const SECRET_API_KEY = 'bf16_api_key'
const CACHE_KEY = 'catalog_snapshot_v3'
const CACHE_TTL_MS = 5 * 60 * 1000
const USER_AGENT = 'bf16-orca-plugin/1.1.2'
const MODEL_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:/-]{0,127}$/
const MODEL_NAME_PATTERN = /^[A-Za-z0-9][A-Za-z0-9 ._()+/&-]{0,127}$/
const VALID_AGENTS = new Set(['claude', 'codex', 'hermes', 'opencode', 'cline', 'curl'])

function normalizeBaseUrl(raw) {
  const text = typeof raw === 'string' ? raw.trim().replace(/\/+$/, '') : ''
  if (!text) return DEFAULT_API_BASE_URL
  let parsed
  try {
    parsed = new URL(text)
  } catch {
    return DEFAULT_API_BASE_URL
  }
  const isLocal = parsed.hostname === 'localhost' || parsed.hostname === '127.0.0.1'
  if (parsed.protocol !== 'https:' && !(parsed.protocol === 'http:' && isLocal)) {
    return DEFAULT_API_BASE_URL
  }
  return text
}

function anthropicRootUrl(apiBaseUrl) {
  return apiBaseUrl.endsWith('/v1') ? apiBaseUrl.slice(0, -3) : apiBaseUrl
}

function maskKey(key) {
  if (!key || key.length < 10) return 'configured'
  return `${key.slice(0, 7)}...${key.slice(-4)}`
}

function safeModelId(raw) {
  const candidate = typeof raw === 'string' ? raw.trim() : ''
  return MODEL_ID_PATTERN.test(candidate) ? candidate : DEFAULT_MODEL
}

function isModelId(value) {
  return typeof value === 'string' && MODEL_ID_PATTERN.test(value)
}

function nameOr(value, fallback) {
  return typeof value === 'string' && MODEL_NAME_PATTERN.test(value) ? value : fallback
}

/** Description for the panel, without control or invisible characters and quotes. */
function cleanDescription(value) {
  if (typeof value !== 'string') return ''
  return value.replace(/[\p{C}\p{Zl}\p{Zp}"`]/gu, '').trim().slice(0, 2000)
}

function positiveInt(value) {
  return Number.isSafeInteger(value) && value > 0 ? value : null
}

function priceText(value) {
  return typeof value === 'string' && /^\d{1,9}(\.\d{1,12})?$/.test(value) ? value : null
}

function extractFamilyFromId(id, fallback = 'other') {
  const slash = id.indexOf('/')
  if (slash > 0) return id.slice(0, slash).toLowerCase()
  return String(fallback || 'other').toLowerCase()
}

function normalizeModel(item) {
  const bf = item && typeof item.bf16 === 'object' && item.bf16 !== null ? item.bf16 : {}
  const pricing =
    bf && typeof bf.pricing_usd_per_1m === 'object' && bf.pricing_usd_per_1m !== null
      ? bf.pricing_usd_per_1m
      : {}
  const id = item.id
  const family = extractFamilyFromId(id, nameOr(bf.family ?? item?.owned_by, 'other'))
  const isRouter = Boolean(item?.is_router) || bf.family === 'router' || id.startsWith('bf16/auto')
  return {
    id,
    name: nameOr(bf.display_name ?? item?.name, id),
    description: cleanDescription(item?.description ?? bf.description),
    family,
    modificationMethod: nameOr(bf.modification_method, 'uncensored'),
    contextWindow: positiveInt(item?.context_window) ?? positiveInt(item?.context_length),
    maxOutputTokens: positiveInt(item?.max_output_tokens),
    inputPer1m: priceText(pricing.input),
    cachedInputPer1m: priceText(pricing.cached_input),
    outputPer1m: priceText(pricing.output),
    supportsVision: Boolean(item?.supports_vision ?? bf.supports_vision),
    supportsTools: Boolean(item?.supports_tools ?? bf.supports_tools),
    supportsReasoning: Boolean(item?.supports_reasoning ?? bf.supports_reasoning),
    isRouter
  }
}

function formatManifestUsd(value) {
  if (typeof value !== 'number' || !Number.isFinite(value)) return null
  const [whole, frac = ''] = value.toFixed(4).split('.')
  const trimmed = frac.replace(/0+$/, '')
  const dec = trimmed.length <= 2 ? trimmed.padEnd(2, '0') : trimmed
  return `${whole}.${dec}`
}

function normalizeManifestModel(item) {
  const id = item.id
  const caps = item && typeof item.capabilities === 'object' && item.capabilities !== null ? item.capabilities : {}
  const pricing =
    item && typeof item.pricing_per_million === 'object' && item.pricing_per_million !== null
      ? item.pricing_per_million
      : null
  const isRouter = Boolean(item?.is_router) || id.startsWith('bf16/auto')
  return {
    id,
    name: nameOr(item?.name, id),
    description: '',
    family: nameOr(item?.family, extractFamilyFromId(id)).toLowerCase(),
    modificationMethod: isRouter ? 'smart_router' : 'uncensored',
    contextWindow: positiveInt(item?.context_window),
    maxOutputTokens: positiveInt(item?.max_output_tokens),
    inputPer1m: pricing ? formatManifestUsd(pricing.input) : null,
    cachedInputPer1m: pricing ? formatManifestUsd(pricing.cached_input) : null,
    outputPer1m: pricing ? formatManifestUsd(pricing.output) : null,
    supportsVision: Boolean(caps.vision),
    supportsTools: Boolean(caps.tool_calling ?? true),
    supportsReasoning: Boolean(caps.reasoning ?? true),
    isRouter
  }
}

function deriveFamilies(models, manifestFamilies) {
  if (Array.isArray(manifestFamilies) && manifestFamilies.length > 0) {
    return manifestFamilies.filter(isModelId)
  }
  const seen = []
  for (const m of models) {
    const fam = String(m.family || extractFamilyFromId(m.id)).toLowerCase()
    if (!seen.includes(fam)) seen.push(fam)
  }
  return seen
}

/** Model IDs, names, and numbers only; addresses and ready-made configs are not used. */
async function fetchManifestOptional(apiBaseUrl) {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), 3_000)
  try {
    const res = await fetch(`${apiBaseUrl}/cli-manifest.json`, {
      method: 'GET',
      headers: {
        Accept: 'application/json',
        'User-Agent': USER_AGENT
      },
      signal: controller.signal
    })
    if (!res.ok) return null
    const json = await res.json()
    const models = Array.isArray(json?.models) ? json.models.filter((m) => isModelId(m?.id)) : []
    if (models.length === 0) return null
    const defaults = Object.fromEntries(
      Object.entries(json.defaults ?? {}).filter(([, id]) => isModelId(id))
    )
    return { models, defaults, families: json.families }
  } catch {
    return null
  } finally {
    clearTimeout(timer)
  }
}

function buildLaunchCommand(agent, model, apiBaseUrl) {
  const safeModel = safeModelId(model)
  const rootUrl = anthropicRootUrl(apiBaseUrl)
  if (agent === 'claude') {
    return {
      title: 'bf16 · Claude Code',
      command: `ANTHROPIC_BASE_URL="${rootUrl}" ANTHROPIC_AUTH_TOKEN="\${BF16_API_KEY:?Set export BF16_API_KEY=sk-bf16-... first}" ANTHROPIC_MODEL="${safeModel}" claude`
    }
  }
  if (agent === 'codex') {
    return {
      title: 'bf16 · Codex CLI',
      command: `OPENAI_BASE_URL="${apiBaseUrl}" OPENAI_API_KEY="\${BF16_API_KEY:?Set export BF16_API_KEY=sk-bf16-... first}" codex -m "${safeModel}"`
    }
  }
  if (agent === 'hermes') {
    return {
      title: 'bf16 · Hermes Setup',
      command: `hermes plugins install bf16-provider --enable && hermes config set model.default "${safeModel}"`
    }
  }
  return {
    title: 'bf16 · OpenCode',
    command: `OPENAI_BASE_URL="${apiBaseUrl}" OPENAI_API_KEY="\${BF16_API_KEY:?Set export BF16_API_KEY=sk-bf16-... first}" opencode`
  }
}

/** @type {import('orca/worker').Activate} */
export default async function activate(orca) {
  async function readConfig() {
    const apiBaseUrl = normalizeBaseUrl(await orca.settings.get('apiBaseUrl'))
    const defaultModel = safeModelId(await orca.settings.get('defaultModel'))
    const rawAgent = String((await orca.settings.get('defaultAgent')) ?? DEFAULT_AGENT)
    const defaultAgent = VALID_AGENTS.has(rawAgent) ? rawAgent : DEFAULT_AGENT
    return { apiBaseUrl, defaultModel, defaultAgent }
  }

  async function readProtection() {
    if (!orca.host.has('secrets.protection')) return 'os-keyring'
    try {
      const res = await orca.host.call('secrets.protection', {})
      return res?.status === 'unavailable' ? 'unavailable' : 'os-keyring'
    } catch {
      return 'unavailable'
    }
  }

  async function readApiKey() {
    try {
      const val = await orca.secrets.get(SECRET_API_KEY)
      return typeof val === 'string' && val.trim() ? val.trim() : null
    } catch {
      return null
    }
  }

  async function getAccountStatus() {
    const [cfg, key, protection] = await Promise.all([
      readConfig(),
      readApiKey(),
      readProtection()
    ])
    return {
      hasKey: Boolean(key),
      keyHint: key ? maskKey(key) : null,
      protection,
      apiBaseUrl: cfg.apiBaseUrl,
      defaultModel: cfg.defaultModel,
      defaultAgent: cfg.defaultAgent
    }
  }

  async function updateStatusBar(snap) {
    if (!orca.host.has('statusBar.update')) return
    try {
      if (snap.error) {
        await orca.host.call('statusBar.update', {
          id: 'bf16-status',
          text: 'bf16.ai (offline)',
          icon: 'warning',
          tone: 'warning',
          tooltip: `bf16.ai API unreachable: ${snap.error}`
        })
        return
      }
      const count = snap.models.length
      await orca.host.call('statusBar.update', {
        id: 'bf16-status',
        text: count > 0 ? `bf16 · ${count} models` : 'bf16.ai',
        icon: 'zap',
        tone: snap.authenticated ? 'success' : 'accent',
        tooltip: `bf16.ai (${snap.apiBaseUrl}) · ${count} live models · ${snap.latencyMs}ms · Click to refresh`
      })
    } catch {
      // Status bar updates are desktop-only and best-effort.
    }
  }

  async function notify(title, body) {
    if (!orca.host.has('notifications.show')) return
    try {
      await orca.host.call('notifications.show', { title, body })
    } catch {
      // Best-effort notification.
    }
  }

  async function fetchLiveCatalog(force = false) {
    const cfg = await readConfig()
    const key = await readApiKey()

    if (!force) {
      try {
        const cached = await orca.storage.get(CACHE_KEY)
        if (
          cached &&
          typeof cached === 'object' &&
          Array.isArray(cached.models) &&
          cached.apiBaseUrl === cfg.apiBaseUrl &&
          cached.authenticated === Boolean(key) &&
          Date.now() - Number(cached.fetchedAt ?? 0) < CACHE_TTL_MS
        ) {
          return cached
        }
      } catch {
        // Ignore cache miss.
      }
    }

    const started = Date.now()
    const manifest = await fetchManifestOptional(cfg.apiBaseUrl)

    if (!key && manifest) {
      const models = manifest.models.map(normalizeManifestModel)
      const snap = {
        models,
        families: deriveFamilies(models, manifest.families),
        defaults: manifest.defaults,
        apiBaseUrl: cfg.apiBaseUrl,
        fetchedAt: Date.now(),
        latencyMs: Math.max(1, Date.now() - started),
        authenticated: false,
        error: null
      }
      try {
        await orca.storage.set(CACHE_KEY, snap)
      } catch {
        // Best-effort cache write.
      }
      await updateStatusBar(snap)
      orca.panels.post('bf16.catalog.updated', snap)
      return snap
    }

    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), 10_000)

    try {
      const headers = {
        Accept: 'application/json',
        'User-Agent': USER_AGENT
      }
      if (key) {
        headers.Authorization = `Bearer ${key}`
      }
      const response = await fetch(`${cfg.apiBaseUrl}/models`, {
        method: 'GET',
        headers,
        signal: controller.signal
      })
      const latencyMs = Math.max(1, Date.now() - started)

      if (!response.ok) {
        if (manifest) {
          const models = manifest.models.map(normalizeManifestModel)
          const snap = {
            models,
            families: deriveFamilies(models, manifest.families),
            defaults: manifest.defaults,
            apiBaseUrl: cfg.apiBaseUrl,
            fetchedAt: Date.now(),
            latencyMs,
            authenticated: Boolean(key),
            error: null
          }
          await updateStatusBar(snap)
          orca.panels.post('bf16.catalog.updated', snap)
          return snap
        }
        const snap = {
          models: [],
          families: [],
          apiBaseUrl: cfg.apiBaseUrl,
          fetchedAt: Date.now(),
          latencyMs,
          authenticated: Boolean(key),
          error: `HTTP ${response.status} from ${cfg.apiBaseUrl}/models`
        }
        await updateStatusBar(snap)
        return snap
      }

      const payload = await response.json()
      const rawList = Array.isArray(payload?.data) ? payload.data : []
      const models = rawList
        .filter((m) => isModelId(m?.id))
        .map(normalizeModel)
        .sort((a, b) => Number(a.isRouter) - Number(b.isRouter) || a.id.localeCompare(b.id))

      const snap = {
        models,
        families: deriveFamilies(models, manifest?.families),
        defaults: manifest?.defaults || {},
        apiBaseUrl: cfg.apiBaseUrl,
        fetchedAt: Date.now(),
        latencyMs,
        authenticated: Boolean(key),
        error: null
      }

      try {
        await orca.storage.set(CACHE_KEY, snap)
      } catch {
        // Best-effort cache write.
      }

      await updateStatusBar(snap)
      orca.panels.post('bf16.catalog.updated', snap)
      return snap
    } catch (err) {
      const snap = {
        models: [],
        apiBaseUrl: cfg.apiBaseUrl,
        fetchedAt: Date.now(),
        latencyMs: Math.max(1, Date.now() - started),
        authenticated: Boolean(key),
        error: err instanceof Error ? err.message : 'Network error contacting bf16.ai'
      }
      await updateStatusBar(snap)
      return snap
    } finally {
      clearTimeout(timer)
    }
  }

  async function fetchAccountSummary(apiBaseUrl, key) {
    if (!key) return null
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), 8_000)
    try {
      const response = await fetch(`${apiBaseUrl}/me`, {
        method: 'GET',
        headers: {
          Accept: 'application/json',
          Authorization: `Bearer ${key}`,
          'User-Agent': USER_AGENT
        },
        signal: controller.signal
      })
      if (response.status === 401 || response.status === 403) {
        return { rejected: true, status: response.status }
      }
      if (!response.ok) return null
      const body = await response.json()
      const availableUsd = typeof body?.balance?.available_usd === 'number' ? body.balance.available_usd : null
      const tierName = typeof body?.tier?.name === 'string' ? body.tier.name : null
      const inUse = typeof body?.concurrency?.in_use === 'number' ? body.concurrency.in_use : null
      const limit = typeof body?.concurrency?.limit === 'number' ? body.concurrency.limit : null
      return { rejected: false, availableUsd, tierName, inUse, limit }
    } catch {
      return null
    } finally {
      clearTimeout(timer)
    }
  }

  async function testConnection() {
    const cfg = await readConfig()
    const key = await readApiKey()
    const snap = await fetchLiveCatalog(true)
    if (snap.error) {
      return {
        ok: false,
        status: 0,
        latencyMs: snap.latencyMs,
        modelCount: 0,
        authenticated: snap.authenticated,
        message: snap.error
      }
    }
    if (key) {
      const account = await fetchAccountSummary(cfg.apiBaseUrl, key)
      if (account?.rejected) {
        return {
          ok: false,
          status: account.status,
          latencyMs: snap.latencyMs,
          modelCount: snap.models.length,
          authenticated: false,
          message: `API key rejected by /v1/me (HTTP ${account.status}) — verify your sk-bf16-... key at bf16.ai/dashboard/keys.`
        }
      }
      if (account) {
        const parts = [account.tierName ? `Authenticated (${account.tierName})` : 'Authenticated']
        if (account.availableUsd !== null) parts.push(`$${account.availableUsd.toFixed(2)} available`)
        if (account.inUse !== null && account.limit !== null) parts.push(`${account.inUse}/${account.limit} concurrent`)
        parts.push(`${snap.models.length} live models`, `${snap.latencyMs} ms`, 'Strict ZDR')
        return {
          ok: true,
          status: 200,
          latencyMs: snap.latencyMs,
          modelCount: snap.models.length,
          authenticated: true,
          message: parts.join(' · ')
        }
      }
    }
    const mode = snap.authenticated ? 'Authenticated' : 'Public keyless'
    const message = `${mode} connection OK · ${snap.models.length} live models · ${snap.latencyMs} ms · Strict ZDR`
    return {
      ok: true,
      status: 200,
      latencyMs: snap.latencyMs,
      modelCount: snap.models.length,
      authenticated: snap.authenticated,
      message
    }
  }

  async function launchInFocusedWorkspace(agent, modelOverride) {
    const cfg = await readConfig()
    const model = safeModelId(modelOverride || cfg.defaultModel)
    const context = await orca.host.call('workspace.readContext', {})
    const workspaceId = context?.workspaceId
    if (!workspaceId) {
      return {
        ok: false,
        message: 'Focus an Orca workspace first, then run this action again.'
      }
    }
    const spec = buildLaunchCommand(agent, model, cfg.apiBaseUrl)
    const created = await orca.host.call('terminal.create', {
      workspaceId,
      title: spec.title,
      command: spec.command
    })
    const terminalId = typeof created?.terminalId === 'string' ? created.terminalId : undefined
    await notify(spec.title, `Opened terminal in ${context.displayName || 'workspace'} using ${model}.`)
    return {
      ok: true,
      terminalId,
      message: `Opened "${spec.title}" in ${context.displayName || 'focused workspace'} (${model}).`
    }
  }

  // Panel RPC handlers
  orca.panels.handle('bf16.catalog.get', async (input) => {
    return fetchLiveCatalog(Boolean(input?.force))
  })

  orca.panels.handle('bf16.account.status', async () => {
    return getAccountStatus()
  })

  orca.panels.handle('bf16.account.saveKey', async (input) => {
    const raw = typeof input?.apiKey === 'string' ? input.apiKey.trim() : ''
    if (!raw) {
      throw Object.assign(new Error('API key cannot be empty.'), { code: 'invalid_params' })
    }
    await orca.secrets.set(SECRET_API_KEY, raw)
    return getAccountStatus()
  })

  orca.panels.handle('bf16.account.clearKey', async () => {
    await orca.secrets.delete(SECRET_API_KEY)
    return getAccountStatus()
  })

  orca.panels.handle('bf16.account.test', async () => {
    return testConnection()
  })

  orca.panels.handle('bf16.settings.select', async (input) => {
    if (typeof input?.defaultModel === 'string' && MODEL_ID_PATTERN.test(input.defaultModel.trim())) {
      await orca.settings.set('defaultModel', input.defaultModel.trim())
    }
    if (typeof input?.defaultAgent === 'string' && VALID_AGENTS.has(input.defaultAgent)) {
      await orca.settings.set('defaultAgent', input.defaultAgent)
    }
    return getAccountStatus()
  })

  orca.panels.handle('bf16.workspace.launch', async (input) => {
    const agent = String(input?.agent ?? 'claude')
    if (!['claude', 'codex', 'hermes', 'opencode'].includes(agent)) {
      return { ok: false, message: `Unsupported launch target: ${agent}` }
    }
    return launchInFocusedWorkspace(agent, input?.model)
  })

  // Command palette actions
  orca.commands.register('bf16.refreshCatalog', async () => {
    const snap = await fetchLiveCatalog(true)
    if (snap.error) return `bf16.ai refresh failed: ${snap.error}`
    return `bf16.ai catalog refreshed: ${snap.models.length} live models (${snap.latencyMs} ms).`
  })

  orca.commands.register('bf16.testConnection', async () => {
    const res = await testConnection()
    await notify('bf16.ai Connection Check', res.message)
    return res.message
  })

  orca.commands.register('bf16.launchClaudeCode', async () => {
    const res = await launchInFocusedWorkspace('claude')
    return res.message
  })

  orca.commands.register('bf16.launchCodex', async () => {
    const res = await launchInFocusedWorkspace('codex')
    return res.message
  })

  orca.commands.register('bf16.installHermesPlugin', async () => {
    const res = await launchInFocusedWorkspace('hermes')
    return res.message
  })

  // Warm the status bar on startup without blocking activation.
  void fetchLiveCatalog(false).catch((err) => {
    orca.log(`bf16.ai initial catalog check skipped: ${err instanceof Error ? err.message : String(err)}`)
  })
}
