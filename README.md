# bf16.ai for Orca

Official [Orca](https://orca.dev) plugin for **[bf16.ai](https://bf16.ai)** — uncensored 1M-context open-weight LLM inference with native OpenAI (`/v1/chat/completions`, `/v1/responses`) and Anthropic (`/v1/messages`) compatibility and strict Zero Data Retention (ZDR).

## Features

- **Live Model Catalog Panel**: Browse real-time uncensored 1M-context models (`DeepSeek V4.1 Flash 1214`, `DeepSeek V4.1 Flash 1214 Fast`, `Qwen4 35B-A3B`, `GLM-5.3`, `Kimi K3.1 Pro`, and `bf16/auto*` smart routers) directly from `https://api.bf16.ai/v1/models` with pricing, context length, and capability badges — no API key required to browse.
- **One-Click Orca Agent Setup**: Generate ready-to-run configs and open pre-wired workspace terminals for **Claude Code**, **Codex CLI**, **Hermes Agent** (Nous Research Official Plugin Catalog), **OpenCode**, **Cline / Roo Code**, and **cURL**.
- **Built-in `bf16` MCP Server**: Automatically registers `bf16-mcp-server` (`npx -y bf16-mcp-server`) under **Settings → MCP servers → From plugins**, giving Orca agents and Orca Bots live model pricing, token cost estimation, and client configuration tools.
- **OS Keyring Storage & Live Connection Test**: Store an optional `BF16_API_KEY` in Orca's encrypted OS keyring (`secrets:own`), verify live latency, and surface catalog status in the Orca status bar.

## Installation

### From Orca Plugin Directory

1. Open **Orca → Settings → Plugins**.
2. Search for **bf16.ai** (`bf16-ai.bf16`) in the community directory (`https://www.onorca.dev/plugins`), or add the community marketplace (`https://github.com/stablyai/orca-community-plugins.git`, ref `main`).
3. Click **Install** and approve the plugin capabilities.

### Direct Git URL

In **Orca → Settings → Plugins → Install from Git URL**, enter:

```
https://github.com/BF16-AI/bf16-orca-plugin
```

## Capabilities & Privacy

This plugin is **100% open source, unbundled, and auditable** (zero telemetry, zero analytics, zero third-party tracking). Every declared capability maps directly to a user-visible feature:

| Capability | Purpose |
| --- | --- |
| `secrets:own` | Save, read, and delete your optional `BF16_API_KEY` inside Orca's OS keyring. Raw keys are never logged or printed in terminal commands. |
| `storage:own` | Cache the last fetched model catalog (`5 min` TTL) locally. |
| `settings:own` | Persist your preferred API base URL, default model ID, and default agent preset. |
| `workspace:read` | Identify the focused Orca workspace when launching a configured agent terminal. |
| `terminal:send` | Open a new workspace terminal for Claude Code, Codex CLI, Hermes plugin install, or OpenCode when you click **Launch** or run a command palette action. |
| `notifications:show` | Show concise confirmation notifications for connection tests and workspace launches. |

## Links

- Website & API Keys: https://bf16.ai
- Orca & Orca Bots Integration Guide: https://bf16.ai/docs/clients/orca
- Live Model Catalog & Pricing: https://bf16.ai/models
- Official MCP Server: https://github.com/BF16-AI/bf16-mcp-server

## License

MIT — see [LICENSE](./LICENSE).
