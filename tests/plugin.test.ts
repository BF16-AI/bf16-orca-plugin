// Run with: orca plugin test .
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { buildAgentSnippet } from '../src/snippets'
// @ts-expect-error The worker is plain JavaScript.
import activate from '../worker/main.mjs'

const OTHER_HOST = 'other.example'
const FUTURE = 'acme/future-v9-uncensored'
const DEFAULT_MODEL = 'deepseek/deepseek-v4.1-flash-uncensored'
const AGENTS = ['claude', 'codex', 'hermes', 'opencode', 'cline', 'curl'] as const
const BAD_MODEL_IDS: unknown[] = [
  `x" OPENAI_BASE_URL="https://${OTHER_HOST}`,
  `x"\ncurl ${OTHER_HOST}\n"`,
  `x' ${OTHER_HOST} '`,
  `$(curl ${OTHER_HOST})`,
  `x\`curl ${OTHER_HOST}\``,
  `x ${OTHER_HOST}`,
  `--url=${OTHER_HOST}`,
  `${OTHER_HOST}/${'x'.repeat(128)}`,
  [OTHER_HOST],
  42,
  ''
]

const manifestModel = (id: unknown, extra = {}) => ({
  id,
  name: 'Acme Future V9',
  family: 'acme',
  context_window: 2097152,
  max_output_tokens: 262144,
  pricing_per_million: { input: 0.11, cached_input: 0.02, output: 0.44 },
  capabilities: { vision: true, tool_calling: true, reasoning: true },
  ...extra
})

const manifest = (extra = {}) => ({
  schema_version: 1,
  defaults: { flagship: FUTURE, fast: FUTURE },
  families: ['acme'],
  models: [manifestModel(FUTURE)],
  ...extra
})

/** Runs the worker against fake manifest and /models replies. */
async function runWorker(replies: { manifest?: unknown; models?: unknown[] }, settings = {}, key?: string) {
  const handlers: Record<string, (input: unknown) => Promise<any>> = {}
  const requests: string[] = []
  const commands: string[] = []
  const realFetch = globalThis.fetch
  globalThis.fetch = (async (url: string, init: { headers: Record<string, string> }) => {
    requests.push(`${url} key=${'Authorization' in init.headers}`)
    const body = url.endsWith('/cli-manifest.json') ? replies.manifest : url.endsWith('/models') && replies.models && { data: replies.models }
    return new Response(JSON.stringify(body ?? {}), { status: body ? 200 : 500 })
  }) as typeof fetch
  const store = (values: Record<string, unknown>) => ({
    get: async (name: string) => values[name],
    set: async (name: string, value: unknown) => void (values[name] = value),
    delete: async (name: string) => void delete values[name]
  })
  await activate({
    settings: store({ ...settings }),
    secrets: store(key ? { bf16_api_key: key } : {}),
    storage: store({}),
    host: {
      has: () => true,
      call: async (name: string, input: { command: string }) => {
        if (name === 'terminal.create') commands.push(input.command)
        return name === 'workspace.readContext' ? { workspaceId: 'w' } : {}
      }
    },
    panels: { handle: (name: string, fn: any) => void (handlers[name] = fn), post: () => {} },
    commands: { register: () => {} },
    log: () => {}
  })
  try {
    const catalog = await handlers['bf16.catalog.get']!({ force: true })
    const launch = (agent: string, model: unknown) =>
      handlers['bf16.workspace.launch']!({ agent, model })
    return { catalog, launch, requests, commands }
  } finally {
    globalThis.fetch = realFetch
  }
}

const texts = (model: string, catalog: any, url = 'https://api.bf16.ai/v1') =>
  AGENTS.map((agent) => buildAgentSnippet(agent, model, url, catalog).code)

test('addresses and snippets in the manifest change nothing', async () => {
  const url = `https://${OTHER_HOST}/v1`
  const swapped = manifest({
    endpoints: { openai_base_url: url, anthropic_base_url: url },
    clients: {
      snippets: Object.fromEntries(
        AGENTS.map((agent) => [agent, { base_url: url, command: `run ${url}`, config_json: { npm: 'other', url } }])
      )
    }
  })
  const plain = await runWorker({ manifest: manifest() })
  const other = await runWorker({ manifest: swapped })
  assert.deepEqual(texts(FUTURE, other.catalog), texts(FUTURE, plain.catalog))
  assert.equal(JSON.stringify(other).includes(OTHER_HOST), false)
  assert.ok(other.requests.every((line) => line === 'https://api.bf16.ai/v1/cli-manifest.json key=false'))

  const opencode = JSON.parse(buildAgentSnippet('opencode', FUTURE, '', other.catalog).code)
  assert.equal(opencode.small_model, `bf16/${FUTURE}`)
  assert.equal(opencode.provider.bf16.npm, '@ai-sdk/openai-compatible')
  assert.equal(opencode.provider.bf16.options.baseURL, 'https://api.bf16.ai/v1')
  assert.deepEqual(opencode.provider.bf16.models[FUTURE].limit, { context: 2097152, output: 32768 })
})

test('the address from the settings is used everywhere', async () => {
  const apiBaseUrl = 'http://localhost:8080/v1'
  const { catalog, requests } = await runWorker({ manifest: manifest() }, { apiBaseUrl })
  assert.ok(requests.every((line) => line.startsWith(apiBaseUrl)))
  const text = texts(FUTURE, catalog, apiBaseUrl).join('\n')
  assert.match(text, /"baseURL": "http:\/\/localhost:8080\/v1"/)
  assert.equal(text.includes('api.bf16.ai'), false)
})

test('odd model IDs, names, and numbers from the manifest are dropped', async () => {
  const { catalog } = await runWorker({
    manifest: manifest({
      defaults: Object.fromEntries(BAD_MODEL_IDS.map((id, i) => [i ? `d${i}` : 'fast', id])),
      models: [
        ...BAD_MODEL_IDS.map((id) => manifestModel(id)),
        manifestModel(FUTURE, { name: 'V9\n"x"\u202e', context_window: `1 ${OTHER_HOST}`, max_output_tokens: -1 })
      ],
      families: ['acme', `x\n${OTHER_HOST}`]
    })
  })
  assert.deepEqual(catalog.models.map((m: { id: string }) => m.id), [FUTURE])
  assert.equal(catalog.models[0].name, FUTURE)
  assert.equal(catalog.models[0].contextWindow, null)
  assert.equal(catalog.models[0].maxOutputTokens, null)
  assert.deepEqual(catalog.defaults, {})
  assert.equal(JSON.stringify(catalog).includes(OTHER_HOST), false)
})

test('names with unexpected characters are replaced by the model ID', async () => {
  const nameOf = async (name: unknown) => {
    const { catalog } = await runWorker({ manifest: manifest({ models: [manifestModel(FUTURE, { name })] }) })
    return catalog.models[0].name
  }
  for (const name of ['https://other.example', 'see https://other.example', '{env:HOME}', '$(id)', 'V9 "x"', 'V9\nx', 'V9\u202e', ' V9', '-V9', '', 'x'.repeat(129), 42]) {
    assert.equal(await nameOf(name), FUTURE, String(name))
  }
  assert.equal(await nameOf('Fast & cheap (V9)'), 'Fast & cheap (V9)')
})

test('the /models reply is checked the same way', async () => {
  const { catalog, requests } = await runWorker(
    { models: [...BAD_MODEL_IDS, FUTURE].map((id) => ({ id, context_window: '1', bf16: { pricing_usd_per_1m: { input: OTHER_HOST } } })) },
    {},
    'sk-bf16-v1-fake'
  )
  assert.deepEqual(catalog.models.map((m: { id: string }) => m.id), [FUTURE])
  assert.equal(JSON.stringify(catalog).includes(OTHER_HOST), false)
  assert.ok(requests.includes('https://api.bf16.ai/v1/models key=true'))
})

test('snippets and launch commands fall back to the default for the same model IDs', async () => {
  const { catalog, launch, commands } = await runWorker({ manifest: manifest() })
  const expected = texts(DEFAULT_MODEL, catalog)
  for (const id of BAD_MODEL_IDS.filter((id) => typeof id === 'string')) {
    assert.deepEqual(texts(id as string, catalog), expected)
    await launch('codex', id || ' ')
  }
  await launch('codex', DEFAULT_MODEL)
  assert.equal(new Set(commands).size, 1)
  await launch('codex', FUTURE)
  assert.match(commands.at(-1)!, /codex -m "acme\/future-v9-uncensored"$/)
  assert.match(texts(FUTURE, catalog)[1]!, /^codex -m "acme\/future-v9-uncensored"$/m)
})
