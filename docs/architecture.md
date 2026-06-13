# Architecture deep-dive

This document explains *why* the showcase is built the way it is. The code is the
source of truth; this is the narration.

## Request lifecycle

```mermaid
sequenceDiagram
    participant U as User
    participant O as Orchestrator
    participant A as Agent (base)
    participant PR as ProviderRouter
    participant P as Provider (Claude/Gemini/Mock)
    participant C as Context (SQLite + Vector)

    U->>O: message
    O->>O: routeToAgent(message)  (registry keywords)
    O->>A: dispatch(agent, message)
    A->>C: search vector memory + load recent history
    A->>PR: complete({ model, messages, tools })
    PR->>P: native API call (per provider prefix)
    P-->>PR: text + tool calls + usage
    PR-->>A: normalized response
    loop while tool calls (bounded)
        A->>A: execute tool(s)
        A->>PR: complete(transcript + tool results)
        PR-->>A: next response
    end
    A->>C: persist turn + memory
    A-->>O: final text
    O-->>U: answer
```

## Why these boundaries

### Registry as the single source of truth
All agent metadata (model, tier, namespace, persona, routing keywords, context
window) lives in `registry.js`. The orchestrator, base agent, and budget guard
*read* it; none of them hardcode agent facts. Retuning an agent — or swapping its
model from Claude to Gemini — is a one-line edit with no code changes elsewhere.

### One normalized LLM interface, many adapters
Rather than scattering provider SDK calls across the codebase (or coupling to a
single aggregator), every call goes through `ProviderRouter`. Adapters translate
one normalized request/response shape — including **tool calls** and **token
usage** — to and from each provider. Benefits:

- The base agent's tool loop is written **once** and is provider-agnostic.
- Adding a provider = adding one adapter; nothing else changes.
- Tiered model selection (cheap → default → upgrade) is centralized.
- A mock adapter makes the whole system runnable with no keys, which keeps the
  feedback loop fast and CI hermetic.

### Dependency injection over globals
Agents receive their collaborators (router, memory, store, budget, bus) via the
constructor. This keeps the classes testable, makes the data-flow explicit, and
lets the demo wire mock/in-memory implementations without touching agent code.

### Tiered budget + circuit breaker
A shared spend ceiling with per-tier pause thresholds (tier 1: 100%, tier 2: 80%,
tier 3: 60%) sheds optional work before critical work as cost climbs. A
consecutive-failure breaker pauses everything briefly after repeated errors.

### Structured store *and* vector memory
Durable facts (history, state, logs, task ledger) belong in a relational store
you can query precisely. Fuzzy recall ("what did we discuss about X?") belongs in
a vector store. They are separated but linked by a shared id in `memory_index`.
The vector layer exposes a dual-write hook so a production migration can write to
a primary and a shadow store and cut reads over gradually.

### No-LLM agents are first-class
The `monitor` agent has `model: null`. The orchestrator dispatches it by running
its deterministic handler directly instead of calling the router. Treating
logic-only agents the same as model-backed ones keeps the mesh uniform.

### Fire-and-forget bus
Agents publish events (`agent.run`, `handoff.requested`) rather than calling each
other directly. Observers (dashboards, monitors, the orchestrator) subscribe.
Publishing never throws — a bus failure must not take down an agent. Transport is
Redis when `REDIS_URL` is set, otherwise an in-process emitter.

## Handoff

Routing picks a first-hop agent. That agent may delegate a focused sub-question to
a specialist via the injected `handoff` tool; the orchestrator runs the specialist
and returns its answer so the first agent can fold it in. Delegation is limited to
a single hop (`MAX_HANDOFF_DEPTH = 1`), which structurally prevents loops — a
specialist cannot re-delegate.

## What was intentionally left out

This is an architecture showcase, not a product. Omitted on purpose: real data
sources, authentication, a web/dashboard UI, production vector indexing,
persistence of budget across billing periods, and provider-specific niceties
(prompt caching, streaming). Each is a clean extension point.
