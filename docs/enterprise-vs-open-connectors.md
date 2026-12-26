# Open-Source Connectors and Commercial Managed Connectors

This repository publishes open TypeScript connector contracts, normalization utilities, and public-data adapters under the Apache License, Version 2.0. Sprinklenet maintains a clear boundary between this open integration layer and the commercial managed connectors operated inside Knowledge Spaces.

## What Is Open Source in This Repository

Everything in `@sprinklenet/knowledge-spaces-connectors` is open source under Apache-2.0 and has zero runtime dependencies:

- **Shared governance connector contracts (`src/contracts.ts`):** Frozen TypeScript interfaces (`Connector`, `IdentityConnector`, `WorkTrackingConnector`, `LearningRecordsConnector`, `PublicDataSourceAdapter`, `NormalizedDocument`, and `KnowledgeSpacesContextPayload`) shared with Merlin Open Core and customer applications.
- **Deterministic normalization and bounded context assembly (`src/normalize.ts`):** SHA-256 content hashing, whitespace and HTML sanitization, entity decoding, and hard character and byte bounds compatible with the public Knowledge Spaces `POST /bots/{bot_id}/chat` `context` field.
- **Reference public-data adapters (`src/adapters/`):** Working adapters for public federal endpoints (`UsaSpendingAdapter` for USAspending.gov and `EcfrAdapter` for the Electronic Code of Federal Regulations) that require no private credentials and expose no proprietary platform internals.
- **Reference in-memory connectors (`src/reference/memory-connectors.ts`):** Starter implementations of `IdentityConnector`, `WorkTrackingConnector` (with strict idempotent `requestId` handling), and `LearningRecordsConnector` for local development, integration scaffolding, and automated test suites.

Organizations can inspect, fork, and build their own adapters against these contracts without vendor lock-in.

## What Remains Commercial in Knowledge Spaces

Production enterprise deployments require security, access-control, and operational guarantees that live inside Sprinklenet's commercial Knowledge Spaces platform rather than in a public client library:

- **Retrieval-time document ACL enforcement:** Synchronizing source permissions from enterprise directories, identity providers, and document repositories so every retrieval step restricts passages to the documents a specific caller is authorized to read.
- **Managed enterprise system connectors:** Maintained connectors for enterprise ERP and financial systems, human capital and learning platforms, cloud data warehouses, data governance catalogs, permission-aware document stores, IT service management systems, and legacy operational platforms.
- **Credential and boundary governance:** Secret rotation, scoped service principals, customer-managed encryption keys, private VPC or VNet peering, and deployment inside customer AWS, Azure, Google Cloud, or scoped on-premises environments.
- **Continuous sync and operational controls:** Incremental delta ingestion, schema evolution handling, rate-limit coordination, retry queues, dead-letter monitoring, and service-level support.
- **Platform control plane:** Four-tier role-based access control, PII masking or blocking, prompt-injection screening, per-application spend budgets, model routing across multiple foundation model families, and append-only SHA-256 hash-chained audit trails supporting NIST SP 800-53 AU-9.

## How Organizations Adopt Both

1. **Start with open contracts and public data:** Install `@sprinklenet/knowledge-spaces-connectors` to connect public regulatory or spending datasets to a Knowledge Spaces bot using your Organization API Key, or wire the frozen contracts into Merlin Open Core for local governance workflows.
2. **Build custom internal adapters behind the same interfaces:** Implement `IdentityConnector`, `WorkTrackingConnector`, `LearningRecordsConnector`, or `PublicDataSourceAdapter` for your internal systems without rewriting calling application code.
3. **Move to managed Knowledge Spaces for enterprise data:** When a workload requires governed ingestion, retrieval-time ACL enforcement, or customer-cloud deployment, engage Sprinklenet for a hosted organization workspace or a dedicated deployment.

## Commercial Access and Federal Procurement

- Developer platform and API documentation: [sprinklenet.com/developers](https://sprinklenet.com/developers/)
- Knowledge Spaces platform overview: [sprinklenet.com/knowledge-spaces](https://sprinklenet.com/knowledge-spaces/)
- Integrations and supported models: [sprinklenet.com/integrations-and-models](https://sprinklenet.com/integrations-and-models/)
- Federal procurement under GSA MAS `47QTCA25D00F0` (SINs `54151S`, `541611`, and `OLM`): [sprinklenet.com/gsa-schedule](https://sprinklenet.com/gsa-schedule/)
- Enterprise plans, security review, and six-week pilots: [sprinklenet.com/contact](https://sprinklenet.com/contact/)
