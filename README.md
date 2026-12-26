# Knowledge Spaces Connectors

Open TypeScript connector contracts, normalization utilities, and reference public-data source adapters for [Knowledge Spaces](https://sprinklenet.com/knowledge-spaces/) by Sprinklenet.

`@sprinklenet/knowledge-spaces-connectors` is licensed under Apache-2.0, targets Node.js `>=22.13.0`, ships ESM with full `.d.ts` type declarations, and carries zero runtime dependencies.

## What This Package Provides

- **Frozen connector contracts (`src/contracts.ts`):** Shared interfaces for `Connector`, `IdentityConnector`, `WorkTrackingConnector`, `LearningRecordsConnector`, `PublicDataSourceAdapter`, `NormalizedDocument`, and `KnowledgeSpacesContextPayload`. The governance interfaces match Merlin Open Core's connector contract verbatim.
- **Normalization and bounded context assembly (`src/normalize.ts`):** Deterministic SHA-256 content hashing via `node:crypto`, whitespace normalization, HTML tag stripping and entity decoding, and `buildKnowledgeSpacesContext()` with hard character and UTF-8 byte limits designed for the `context` parameter on `POST /bots/{bot_id}/chat`.
- **USAspending.gov adapter (`src/adapters/usaspending.ts`):** Queries the public `POST https://api.usaspending.gov/api/v2/search/spending_by_award/` endpoint with explicit `fields` and `filters.award_type_codes` (defaulting to `["A", "B", "C", "D"]`), handles nullable award fields safely, and emits canonical `https://www.usaspending.gov/award/{id}` citations.
- **eCFR adapter (`src/adapters/ecfr.ts`):** Queries public `GET https://www.ecfr.gov/api/search/v1/results` and `/api/versioner/v1/titles.json`, validates optional CFR `title` parameters as integers from `1` through `50`, removes `<mark>` highlight tags and HTML entities from `full_text_excerpt`, and emits canonical `https://www.ecfr.gov/` citations.
- **Reference in-memory connectors (`src/reference/memory-connectors.ts`):** Starter implementations of `InMemoryIdentityConnector`, `InMemoryWorkTrackingConnector` (with strict idempotent `requestId` handling), and `InMemoryLearningRecordsConnector` for local wiring and automated testing.

Read [Open-Source Connectors and Commercial Managed Connectors](docs/enterprise-vs-open-connectors.md) for the boundary between this Apache-2.0 package and Sprinklenet's commercial managed enterprise connectors.

## Requirements

- Node.js `>=22.13.0`
- TypeScript `5.9+` (for TypeScript consumers)

## Quickstart

### Bridge Public Federal Data Into Knowledge Spaces

```ts
import {
  EcfrAdapter,
  UsaSpendingAdapter,
  buildKnowledgeSpacesContext,
} from "@sprinklenet/knowledge-spaces-connectors";

const usaspending = new UsaSpendingAdapter({ timeoutMs: 10_000 });
const awards = await usaspending.search({
  keywords: ["cloud infrastructure"],
  agencies: [{ name: "General Services Administration" }],
  limit: 5,
});

const ecfr = new EcfrAdapter({ timeoutMs: 10_000 });
const regulations = await ecfr.search({
  query: "commercial products",
  title: 48,
  perPage: 5,
});

const contextPayload = buildKnowledgeSpacesContext(
  "federal-public-data",
  [...awards, ...regulations],
  { maxChars: 8000, maxBytes: 12000 },
);

const response = await fetch(
  `https://spaces.sprinklenet.com/api/bots/${encodeURIComponent(process.env.KS_BOT_ID!)}/chat`,
  {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "X-API-Key": process.env.KS_API_KEY!,
    },
    body: JSON.stringify({
      session_id: crypto.randomUUID(),
      text: "Summarize the relevant contract clauses and recent federal awards.",
      context: contextPayload,
    }),
  },
);
```

### Use Reference In-Memory Governance Connectors

```ts
import {
  InMemoryIdentityConnector,
  InMemoryLearningRecordsConnector,
  InMemoryWorkTrackingConnector,
} from "@sprinklenet/knowledge-spaces-connectors";

const identity = new InMemoryIdentityConnector({
  users: [
    {
      subject: "analyst@agency.gov",
      displayName: "Governance Analyst",
      roles: ["reviewer", "auditor"],
    },
  ],
});

const workTracking = new InMemoryWorkTrackingConnector({ keyPrefix: "GOV" });
const learning = new InMemoryLearningRecordsConnector({
  completions: [
    {
      subject: "analyst@agency.gov",
      course: "ai-risk-foundations",
      completedAt: "2026-11-15T14:30:00.000Z",
    },
  ],
});

const reviewer = await identity.resolveUser("analyst@agency.gov");
const isAuditor = await identity.verifyRole("analyst@agency.gov", "auditor");
const task = await workTracking.createTask({
  useCaseId: 42,
  title: "Review model risk documentation",
  owner: reviewer?.subject ?? "unassigned",
  requestId: "req-use-case-42-review",
});
await workTracking.transitionTask(task.key, "in_progress");
const training = await learning.readCompletion("analyst@agency.gov", "ai-risk-foundations");
```

## Security and Reliability Design

- **HTTPS enforcement:** Both public-data adapters reject non-HTTPS base URLs, embedded URL credentials, and base URL query or fragment strings by default.
- **Explicit request timeouts:** Every outbound HTTP call attaches `AbortSignal.timeout(timeoutMs)` and surfaces typed `AdapterError` instances on timeout, network failure, non-2xx responses, or malformed JSON.
- **USAspending 422 prevention:** `UsaSpendingAdapter` always sends an explicit `fields` array and `filters.award_type_codes` (`["A", "B", "C", "D"]` by default) so live queries do not fail validation.
- **Deterministic normalization:** `createNormalizedDocument` produces stable SHA-256 `contentHash` values over normalized UTF-8 text, and `buildKnowledgeSpacesContext` enforces both `maxChars` and `maxBytes` without splitting UTF-16 surrogate pairs.

## Development and Verification

```bash
npm install
npm run typecheck
npm run build
npm test
bash scripts/verify-clean.sh
```

All tests run completely offline using injected mock `fetch` handlers.

## Sprinklenet Open-Source Ecosystem

- [knowledge-spaces-api-docs](https://github.com/SprinklenetAI/knowledge-spaces-api-docs): Public OpenAPI 3 contract, guides, and streaming chat references for Knowledge Spaces.
- [knowledge-spaces-sdk](https://github.com/SprinklenetAI/knowledge-spaces-sdk): Standalone TypeScript and Python clients covering the full public Knowledge Spaces HTTP API.
- [knowledge-spaces-chat-ui](https://github.com/SprinklenetAI/knowledge-spaces-chat-ui): Streaming Server-Sent Events chat interface with inline citations and server-side proxy hardening.
- [knowledge-spaces-mcp](https://github.com/SprinklenetAI/knowledge-spaces-mcp): Model Context Protocol server connecting coding assistants and desktop clients to governed Knowledge Spaces bots.
- [enterprise-ai-governance-toolkits](https://github.com/SprinklenetAI/enterprise-ai-governance-toolkits): Ungated workbooks, checklists, and model retirement tracking data for enterprise and federal AI governance teams.
- [Merlin Open Core](https://github.com/SprinklenetAI/merlin-open-core): Open-core AI governance workspace sharing the connector interfaces exported by this package.

## Platform and Federal Procurement

Knowledge Spaces is Sprinklenet's governed enterprise AI control plane and knowledge application layer, offered as a managed service or deployed inside a customer's AWS, Azure, Google Cloud, or scoped on-premises environment. Sprinklenet is a Small Business and GSA Multiple Award Schedule contract holder (`47QTCA25D00F0`, SINs `54151S`, `541611`, and `OLM`).

- Developer platform and pricing: <https://sprinklenet.com/developers/>
- Security white paper: <https://sprinklenet.com/knowledge-spaces-security/>
- Federal ordering on GSA MAS: <https://sprinklenet.com/gsa-schedule/>
- Enterprise connectors and contact: <https://sprinklenet.com/contact/>

## License

Apache License, Version 2.0. See [LICENSE](LICENSE) and [NOTICE](NOTICE).
