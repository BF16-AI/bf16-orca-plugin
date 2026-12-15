import {
  atom,
  Badge,
  Button,
  Callout,
  Card,
  CodeView,
  EmptyState,
  Heading,
  IconButton,
  Input,
  KeyValue,
  Link,
  List,
  ListItem,
  plugin,
  read,
  Row,
  Select,
  Separator,
  set,
  Spinner,
  Stack,
  Tab,
  Tabs,
  Text,
  type PanelContext
} from 'orca'
import type {
  AccountStatus,
  AgentPresetId,
  CatalogModel,
  CatalogSnapshot,
  ConnectionTestResult
} from './protocol'
import { buildAgentSnippet, formatContextWindow, formatPricing } from './snippets'

const activeTab = atom<string>('models')
const loadingCatalog = atom(false)
const catalog = atom<CatalogSnapshot>({
  models: [],
  apiBaseUrl: 'https://api.bf16.ai/v1',
  fetchedAt: 0,
  latencyMs: 0,
  authenticated: false,
  error: null
})
const account = atom<AccountStatus>({
  hasKey: false,
  keyHint: null,
  protection: 'os-keyring',
  apiBaseUrl: 'https://api.bf16.ai/v1',
  defaultModel: 'deepseek/deepseek-v4.1-flash-uncensored',
  defaultAgent: 'claude'
})

const searchQuery = atom('')
const familyFilter = atom('all')
const selectedModel = atom('deepseek/deepseek-v4.1-flash-uncensored')
const selectedAgent = atom<AgentPresetId>('claude')

const keyDraft = atom('')
const savingKey = atom(false)
const testing = atom(false)
const launching = atom(false)
const testResult = atom<ConnectionTestResult | null>(null)
const launchNotice = atom<{ tone: 'success' | 'danger'; text: string } | null>(null)

async function refreshCatalog(force = false): Promise<void> {
  set(loadingCatalog, true)
  try {
    const snap = await plugin.request('bf16.catalog.get', { force })
    set(catalog, snap)
  } catch (err) {
    set(catalog, {
      ...read(catalog),
      error: err instanceof Error ? err.message : 'Failed to reach bf16.ai API.'
    })
  } finally {
    set(loadingCatalog, false)
  }
}

async function refreshAccount(): Promise<void> {
  try {
    const status = await plugin.request('bf16.account.status', {})
    set(account, status)
    if (status.defaultModel) {
      set(selectedModel, status.defaultModel)
    }
    if (status.defaultAgent) {
      set(selectedAgent, status.defaultAgent)
    }
  } catch {
    // Keep defaults if worker is still starting.
  }
}

async function selectModel(modelId: string): Promise<void> {
  set(selectedModel, modelId)
  try {
    const updated = await plugin.request('bf16.settings.select', { defaultModel: modelId })
    set(account, updated)
  } catch {
    // Selection remains active locally even if settings persistence fails.
  }
}

async function selectAgent(agentId: AgentPresetId): Promise<void> {
  set(selectedAgent, agentId)
  try {
    const updated = await plugin.request('bf16.settings.select', { defaultAgent: agentId })
    set(account, updated)
  } catch {
    // Selection remains active locally.
  }
}

async function saveApiKey(): Promise<void> {
  const trimmed = read(keyDraft).trim()
  if (!trimmed) return
  set(savingKey, true)
  set(testResult, null)
  try {
    const updated = await plugin.request('bf16.account.saveKey', { apiKey: trimmed })
    set(account, updated)
    set(keyDraft, '')
    await refreshCatalog(true)
  } catch (err) {
    set(testResult, {
      ok: false,
      status: 0,
      latencyMs: 0,
      modelCount: 0,
      authenticated: false,
      message: err instanceof Error ? err.message : 'Could not store API key.'
    })
  } finally {
    set(savingKey, false)
  }
}

async function clearApiKey(): Promise<void> {
  set(savingKey, true)
  set(testResult, null)
  try {
    const updated = await plugin.request('bf16.account.clearKey', {})
    set(account, updated)
    await refreshCatalog(true)
  } finally {
    set(savingKey, false)
  }
}

async function runConnectionTest(): Promise<void> {
  set(testing, true)
  try {
    const res = await plugin.request('bf16.account.test', {})
    set(testResult, res)
    if (res.ok) {
      await refreshCatalog(true)
    }
  } catch (err) {
    set(testResult, {
      ok: false,
      status: 0,
      latencyMs: 0,
      modelCount: 0,
      authenticated: false,
      message: err instanceof Error ? err.message : 'Connection test failed.'
    })
  } finally {
    set(testing, false)
  }
}

async function launchWorkspaceAgent(agent: 'claude' | 'codex' | 'hermes' | 'opencode'): Promise<void> {
  set(launching, true)
  set(launchNotice, null)
  try {
    const res = await plugin.request('bf16.workspace.launch', {
      agent,
      model: read(selectedModel)
    })
    set(launchNotice, {
      tone: res.ok ? 'success' : 'danger',
      text: res.message
    })
  } catch (err) {
    set(launchNotice, {
      tone: 'danger',
      text: err instanceof Error ? err.message : 'Could not launch workspace terminal.'
    })
  } finally {
    set(launching, false)
  }
}

export function setup(ctx: PanelContext): void {
  ctx.subscriptions.push(
    plugin.on('bf16.catalog.updated', (snap) => {
      set(catalog, snap)
    })
  )
  void refreshAccount()
  void refreshCatalog(false)
}

const FAMILY_LABELS: Record<string, string> = {
  deepseek: 'DeepSeek',
  moonshotai: 'Kimi (Moonshot)',
  kimi: 'Kimi',
  qwen: 'Qwen',
  'zai-org': 'GLM (Z.ai)',
  glm: 'GLM',
  bf16: 'bf16',
}

function formatFamilyLabel(family: string): string {
  const key = family.toLowerCase()
  if (FAMILY_LABELS[key]) return FAMILY_LABELS[key]
  return key
    .split(/[-_]+/)
    .filter(Boolean)
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join(' ')
}

function deriveFamilyFilterOptions(snap: CatalogSnapshot): Array<{ value: string; label: string }> {
  const rawFamilies =
    Array.isArray(snap.families) && snap.families.length > 0
      ? snap.families
      : Array.from(
          new Set(
            snap.models
              .filter((m) => !m.isRouter)
              .map((m) => m.family.toLowerCase())
          )
        )
  const uniqueFamilies: string[] = []
  for (const fam of rawFamilies) {
    const normalized = String(fam).trim().toLowerCase()
    if (!normalized || normalized === 'router' || uniqueFamilies.includes(normalized)) {
      continue
    }
    uniqueFamilies.push(normalized)
  }
  return [
    { value: 'all', label: 'All' },
    { value: 'router', label: 'Routers' },
    ...uniqueFamilies.map((fam) => ({
      value: fam,
      label: formatFamilyLabel(fam)
    }))
  ]
}

function filterModels(models: CatalogModel[], query: string, family: string): CatalogModel[] {
  const q = query.trim().toLowerCase()
  return models.filter((m) => {
    if (family === 'router' && !m.isRouter) return false
    if (family !== 'all' && family !== 'router') {
      const prefix = m.id.includes('/') ? m.id.split('/')[0]!.toLowerCase() : ''
      if (m.family.toLowerCase() !== family && prefix !== family) return false
    }
    if (!q) return true
    return (
      m.id.toLowerCase().includes(q) ||
      m.name.toLowerCase().includes(q) ||
      m.description.toLowerCase().includes(q)
    )
  })
}

function ModelsView() {
  const snap = read(catalog)
  const busy = read(loadingCatalog)
  const active = read(selectedModel)
  const filtered = filterModels(snap.models, read(searchQuery), read(familyFilter))
  const currentModel = snap.models.find((m) => m.id === active) ?? null

  return (
    <Stack gap="sm">
      <Row gap="xs">
        <Input
          label="Search models"
          labelHidden
          type="search"
          placeholder="Search DeepSeek, Qwen, GLM, Kimi, router..."
          value={read(searchQuery)}
          onChange={(value) => set(searchQuery, value)}
        />
        <Select
          label="Model family"
          labelHidden
          value={read(familyFilter)}
          onChange={(value) => set(familyFilter, value)}
          options={deriveFamilyFilterOptions(snap)}
        />
      </Row>

      {snap.error ? (
        <Callout tone="danger" title="Catalog fetch failed" icon="warning">
          <Text size="sm">{snap.error}</Text>
        </Callout>
      ) : null}

      {busy && snap.models.length === 0 ? (
        <Row gap="xs" align="center">
          <Spinner label="Loading live bf16.ai catalog" />
          <Text muted size="sm">
            Fetching live catalog from {snap.apiBaseUrl}/models...
          </Text>
        </Row>
      ) : null}

      {!busy && filtered.length === 0 ? (
        <EmptyState
          title="No matching models"
          description="Clear the search filter or refresh the live catalog."
          icon="search"
        >
          <Button variant="outline" icon="refresh" onPress={() => void refreshCatalog(true)}>
            Refresh catalog
          </Button>
        </EmptyState>
      ) : null}

      {filtered.length > 0 ? (
        <List label="bf16.ai live models">
          {filtered.map((m) => (
            <ListItem
              key={m.id}
              title={m.name}
              description={`${m.id} · ${formatPricing(m.inputPer1m, m.outputPer1m, m.cachedInputPer1m)}`}
              icon={m.isRouter ? 'zap' : 'bot'}
              current={m.id === active}
              onPress={() => void selectModel(m.id)}
            >
              <Row gap="xs" wrap>
                <Badge tone={m.isRouter ? 'accent' : 'neutral'}>
                  {formatContextWindow(m.contextWindow)}
                </Badge>
                {m.modificationMethod === 'uncensored' ? (
                  <Badge tone="success">Uncensored</Badge>
                ) : null}
                {m.supportsVision ? <Badge tone="neutral">Vision</Badge> : null}
                {m.supportsTools ? <Badge tone="neutral">Tools</Badge> : null}
                {m.supportsReasoning ? <Badge tone="neutral">Reasoning</Badge> : null}
              </Row>
            </ListItem>
          ))}
        </List>
      ) : null}

      {currentModel ? (
        <Card title="Selected Model" description={currentModel.id}>
          <Stack gap="xs">
            <Text size="sm" muted>
              {currentModel.description}
            </Text>
            <KeyValue
              label="Selected model specifications"
              items={[
                { label: 'Context', value: formatContextWindow(currentModel.contextWindow) },
                {
                  label: 'Pricing',
                  value: formatPricing(
                    currentModel.inputPer1m,
                    currentModel.outputPer1m,
                    currentModel.cachedInputPer1m
                  )
                },
                { label: 'Privacy', value: 'Strict Zero Data Retention', tone: 'success' }
              ]}
            />
            <Row gap="xs">
              <Button
                variant="solid"
                tone="accent"
                icon="terminal"
                onPress={() => set(activeTab, 'setup')}
              >
                Use in Orca Setup
              </Button>
            </Row>
          </Stack>
        </Card>
      ) : null}
    </Stack>
  )
}

function SetupView() {
  const acct = read(account)
  const snap = read(catalog)
  const agent = read(selectedAgent)
  const model = read(selectedModel)
  const activeMeta = snap.models.find((m) => m.id === model) ?? null
  const snippet = buildAgentSnippet(
    agent,
    model,
    acct.apiBaseUrl,
    activeMeta,
    snap.clientSnippets
  )
  const notice = read(launchNotice)
  const isBusy = read(launching)

  return (
    <Stack gap="sm">
      <Card
        title="Configure Orca Agents"
        description="Point any CLI or ACP agent inside Orca at bf16.ai"
      >
        <Stack gap="sm">
          <Select
            label="Target Agent"
            value={agent}
            onChange={(value) => void selectAgent(value as AgentPresetId)}
            options={[
              { value: 'claude', label: 'Claude Code (Anthropic Messages)' },
              { value: 'codex', label: 'Codex CLI (OpenAI Responses)' },
              { value: 'hermes', label: 'Hermes Agent (Official Catalog)' },
              { value: 'opencode', label: 'OpenCode (opencode.json)' },
              { value: 'cline', label: 'Cline / Roo Code (OpenAI Compatible)' },
              { value: 'curl', label: 'cURL / Smoke Test' }
            ]}
          />

          <KeyValue
            label="Active target configuration"
            items={[
              { label: 'Endpoint', value: acct.apiBaseUrl, code: true },
              { label: 'Model', value: model, code: true },
              { label: 'Protocol', value: snippet.protocol }
            ]}
          />

          <Text size="sm" muted>
            {snippet.summary}
          </Text>

          <CodeView
            label={`${snippet.label} setup snippet`}
            code={snippet.code}
            language={snippet.language}
            wrap
          />

          {snippet.launchable ? (
            <Row gap="xs" wrap>
              <Button
                variant="solid"
                tone="accent"
                icon="play"
                disabled={isBusy}
                onPress={() =>
                  void launchWorkspaceAgent(agent as 'claude' | 'codex' | 'hermes' | 'opencode')
                }
              >
                {isBusy ? 'Opening terminal...' : (snippet.launchLabel ?? 'Launch in Workspace')}
              </Button>
            </Row>
          ) : null}

          {notice ? (
            <Callout
              tone={notice.tone}
              title={notice.tone === 'success' ? 'Workspace terminal ready' : 'Launch notice'}
              icon={notice.tone === 'success' ? 'check' : 'warning'}
            >
              <Text size="sm">{notice.text}</Text>
            </Callout>
          ) : null}
        </Stack>
      </Card>

      <Callout tone="accent" title="Built-in bf16 MCP Server" icon="plug">
        <Stack gap="xs">
          <Text size="sm">
            This plugin also registers the official bf16 MCP server (bf16-mcp-server) under Settings
            → MCP servers → From plugins, giving your Orca agents live pricing, cost estimation, and
            client config generation.
          </Text>
          <Link href="https://bf16.ai/docs/clients/orca">Read the full Orca + Orca Bots guide</Link>
        </Stack>
      </Callout>
    </Stack>
  )
}

function AccountView() {
  const acct = read(account)
  const snap = read(catalog)
  const probe = read(testResult)
  const isSaving = read(savingKey)
  const isTesting = read(testing)

  return (
    <Stack gap="sm">
      <Card
        title="API Key & Connection"
        description="Stored locally in Orca's OS keyring. Never logged or shared."
      >
        <Stack gap="sm">
          <KeyValue
            label="Connection status"
            items={[
              { label: 'Endpoint', value: acct.apiBaseUrl, code: true },
              {
                label: 'API Key',
                value: acct.hasKey ? `Saved (${acct.keyHint ?? 'configured'})` : 'Not set (public catalog)',
                tone: acct.hasKey ? 'success' : 'neutral'
              },
              {
                label: 'Key Storage',
                value: acct.protection === 'os-keyring' ? 'OS Keyring (encrypted)' : 'Unavailable',
                tone: acct.protection === 'os-keyring' ? 'success' : 'warning'
              },
              {
                label: 'Last Latency',
                value: snap.latencyMs > 0 ? `${snap.latencyMs} ms` : 'Not measured'
              }
            ]}
          />

          <Input
            label="BF16 API Key"
            type="password"
            placeholder="sk-bf16-v1-..."
            value={read(keyDraft)}
            disabled={isSaving || acct.protection !== 'os-keyring'}
            onChange={(value) => set(keyDraft, value)}
            onSubmit={() => void saveApiKey()}
          />

          <Row gap="xs" wrap>
            <Button
              variant="solid"
              tone="accent"
              icon="check"
              disabled={isSaving || !read(keyDraft).trim() || acct.protection !== 'os-keyring'}
              onPress={() => void saveApiKey()}
            >
              {isSaving ? 'Saving...' : 'Save Key'}
            </Button>
            <Button
              variant="outline"
              icon="activity"
              disabled={isTesting}
              onPress={() => void runConnectionTest()}
            >
              {isTesting ? 'Testing...' : 'Test Connection'}
            </Button>
            {acct.hasKey ? (
              <Button
                variant="ghost"
                tone="danger"
                icon="delete"
                disabled={isSaving}
                onPress={() => void clearApiKey()}
              >
                Remove Key
              </Button>
            ) : null}
          </Row>

          {probe ? (
            <Callout
              tone={probe.ok ? 'success' : 'danger'}
              title={probe.ok ? 'Connection verified' : 'Connection check failed'}
              icon={probe.ok ? 'check' : 'error'}
            >
              <Text size="sm">{probe.message}</Text>
            </Callout>
          ) : null}
        </Stack>
      </Card>

      <Card title="Resources" description="Strict Zero Data Retention · No prompt logging">
        <Stack gap="xs">
          <Link href="https://bf16.ai">Create account & get API key (bf16.ai)</Link>
          <Link href="https://bf16.ai/models">Live 1M-context model pricing</Link>
          <Link href="https://bf16.ai/docs/clients/orca">Orca & Orca Bots integration docs</Link>
          <Link href="https://bf16.ai/docs/clients/hermes">Hermes Agent official plugin guide</Link>
        </Stack>
      </Card>
    </Stack>
  )
}

export default function Panel() {
  const snap = read(catalog)
  const busy = read(loadingCatalog)

  return (
    <Stack gap="md">
      <Row justify="between" align="center">
        <Stack gap="none">
          <Heading level={1}>bf16.ai</Heading>
          <Text size="xs" muted>
            Uncensored 1M-context LLM API · Strict ZDR
          </Text>
        </Stack>
        <Row gap="xs" align="center">
          <Badge tone={snap.error ? 'danger' : snap.authenticated ? 'success' : 'accent'}>
            {snap.models.length > 0 ? `${snap.models.length} models` : 'Ready'}
          </Badge>
          <IconButton
            icon="refresh"
            label="Refresh live model catalog"
            variant="ghost"
            disabled={busy}
            onPress={() => void refreshCatalog(true)}
          />
        </Row>
      </Row>

      <Separator orientation="horizontal" />

      <Tabs
        label="bf16.ai views"
        value={read(activeTab)}
        onChange={(value) => set(activeTab, value)}
      >
        <Tab value="models" label="Models" icon="layers">
          <ModelsView />
        </Tab>
        <Tab value="setup" label="Setup" icon="terminal">
          <SetupView />
        </Tab>
        <Tab value="account" label="Account" icon="settings">
          <AccountView />
        </Tab>
      </Tabs>
    </Stack>
  )
}
