# HYDRA — Chief of Staff

A compact, runnable showcase of a **multi-agent orchestration architecture** — a "chief of staff" that routes your requests to specialist agents: a registry-driven mesh of specialist agents coordinated by an orchestrator, talking to multiple LLM providers (Claude **and** Gemini) through a single normalized interface, backed by a persistent-context layer (structured SQLite + semantic vector memory). It distills the patterns behind a larger multi-agent system into a clean, self-contained reference — the architecture only, with no secrets, no personal data, and no proprietary integrations. It runs end-to-end with **zero setup** (mock provider + in-memory stores), and upgrades to real models and databases by setting environment variables.

---

## Architecture

```mermaid
flowchart TD
    U[User message] --> O[Orchestrator]
    O -->|keyword routing| R{routeToAgent}
    R --> H[HealthAgent]
    R --> F[FinanceAgent]
    R --> S[ResearchAgent]
    R --> M[MonitorAgent · no-LLM]

    O -. handoff tool .-> F
    H & F & S --> A[Base Agent: tool loop · retries · context injection]

    A --> PR[ProviderRouter]
    PR -->|anthropic/*| AN[Anthropic adapter → Claude]
    PR -->|google/*| GE[Gemini adapter → Gemini]
    PR -->|fallback| MK[Mock adapter]

    A --> CTX[Context layer]
    CTX --> DB[(SQLite · structured)]
    CTX --> VM[(Vector memory · semantic)]

    A -.fire-and-forget.-> BUS[(Event bus · Redis / in-process)]
    A --> BUD[Budget guard · tiers + circuit breaker]

    REG[[registry.js · single source of truth]] -.config.-> O
    REG -.config.-> A
    REG -.config.-> BUD
```

Three patterns are on display:

1. **Multi-agent orchestration** — `src/registry.js`, `src/orchestrator.js`, `src/agent.js`, `src/bus.js`
2. **Cross-provider tool routing** — `src/providers/` (router + Claude/Gemini/mock adapters)
3. **Persistent-context pattern** — `src/context/` (SQLite schema + store + vector memory)

---

## Cross-provider routing (Claude + Gemini behind one interface)

Agents never import a provider SDK. Each agent declares a **provider-prefixed model** in the registry — `anthropic/claude-haiku-4-5` or `google/gemini-2.5-flash`. At call time:

1. The **`ProviderRouter`** (`src/providers/router.js`) reads the prefix and dispatches to the matching **adapter**.
2. Each adapter (`anthropic.js`, `gemini.js`) translates a single **normalized request** — `{ model, messages, tools, temperature }` — into that provider's native API, and translates the native response (text **+ tool calls + token usage**) back into a single **normalized response** — `{ content, toolCalls, usage }`.
3. Because both providers speak the same normalized contract, the base agent's **tool-use loop is written once** and works across providers unchanged.
4. **Tiered model selection** (`router.selectModel(base, complexity)`) trades cost for capability *within a provider family* — cheap model for easy turns, escalate for hard ones.
5. If a provider's SDK or API key is missing, the router transparently falls back to a deterministic **mock** so the project always runs.

```
agent.model = "anthropic/claude-haiku-4-5"
      │
      ▼
ProviderRouter.parseModel() → provider="anthropic"
      │
      ▼
AnthropicProvider.complete({ messages, tools, … })  ──►  Claude Messages API
      ▲
      └─ normalized { content, toolCalls, usage } ◄── (translated back)
```

Swapping a model from Claude to Gemini is a **one-line registry edit** — no agent code changes.

---

## Persistent context (schema & approach)

Two complementary stores, **schema and approach only — no data ships with this repo**:

- **Structured store** (`src/context/store.js` + `schema.sql`) — SQLite (WAL, prepared statements) for durable, queryable facts: conversation history, per-agent state, daily logs, a memory index, and a task/handoff ledger. Tables are created empty on first run.
- **Vector memory** (`src/context/vector-memory.js`) — semantic recall: each memory is embedded and retrieved by cosine similarity. The demo uses a deterministic offline embedder; production swaps in a real embedding model behind the same call, and a real vector DB (e.g. LanceDB). A **dual-write hook** mirrors the migration approach of writing to a primary + shadow store and reading from the primary.

`better-sqlite3` is optional — without it, an in-memory store with the same API is used automatically.

---

## Agents

| Agent | Role | Model (default) | LLM? |
|-------|------|-----------------|------|
| `orchestrator` | Routes, delegates via handoff, synthesizes | `google/gemini-2.5-flash` | yes |
| `health` | Wellness / activity summaries | `anthropic/claude-haiku-4-5` | yes |
| `finance` | Budgeting guidance | `google/gemini-2.5-pro` | yes |
| `research` | Analysis / comparison | `anthropic/claude-sonnet-4-6` | yes |
| `monitor` | Deterministic health checks | — | **no-LLM** |

The `monitor` agent demonstrates that not every agent needs a model — some just run logic on demand.

---

## Setup

Requires **Node.js ≥ 20**.

```bash
git clone https://github.com/asasin235/hydra-chief-of-staff.git
cd hydra-chief-of-staff

# 1. (optional) install optional deps for real providers / SQLite / Redis
npm install

# 2. configure (optional — the demo runs without any of this)
cp .env.example .env
#   edit .env: set ANTHROPIC_API_KEY and/or GEMINI_API_KEY for real models

# 3. run the demo
npm start          # or: node src/index.js
```

With no `.env`, the demo uses the **mock provider** and **in-memory stores**, so it runs offline. Setting `ANTHROPIC_API_KEY` or `GEMINI_API_KEY` switches the matching agents to real models. See [`.env.example`](.env.example) for every supported variable (all with placeholder values).

For a deeper walk-through, see [`docs/architecture.md`](docs/architecture.md).

---

## Project layout

```
src/
  registry.js            single source of truth for agent config + routing
  orchestrator.js        routing, handoff, shared context
  agent.js               base Agent: tool loop, retries, context injection
  budget.js              tier-based budget + circuit breaker
  bus.js                 event bus (Redis or in-process)
  providers/             cross-provider router + Claude/Gemini/mock adapters
  context/               SQLite schema + store + vector memory
  agents/                example tool-sets (health, finance, research, monitor)
  index.js               runnable demo
prompts/                 agent persona prompts
docs/architecture.md     design deep-dive
```

## License

MIT — see [LICENSE](LICENSE).
