# ONTOLOGY.md

The Databricks-style Ontology layer provides a semantic object and relationship structure for InfinitumCorp/infinitum-crypto.

## Core Model
- **Object Types**: Typed registry of entities (e.g., Wallet, Asset, Transaction, Chain, Contract, Portfolio).
- **Link Types**: Directional relationships between objects with cardinality constraints (e.g., Wallet-holds-Asset).
- **Metric Definitions**: Governed KPIs with canonical computations.
- **Action Types**: Declarative actions bound to object types, including parameter validation, RBAC/ABAC policy checks, and dry-run simulation.

## Lineage and Provenance
Lineage edges track upstream sources to downstream consumers, allowing for automated impact analysis and auditability.

Edges are `{ upstreamId, upstreamType, downstreamId, downstreamType, transformation, timestamp, upstreamField?, downstreamField? }`. The node kinds `source`, `transformation`, `metric`, `consumer` and `agent` have special meanings; any other type is an ontology object type or external dataset. When a field is omitted, the edge applies to the whole object.

- `ctx.addLineage(edge)` validates ids, fields (they must be declared properties on `strict` object types) and the timestamp. It ignores exact duplicates and returns `false` for them. It rejects self-loops and any edge that would create a cycle, so lineage stays a DAG.
- A metric that declares `inputs: ['balance']` records `<Type>.<field> -> metric:<name>` edges automatically when it is registered. Unknown input properties are rejected.
- `ctx.getFieldImpact(id, field?, maxDepth=32)` returns downstream hops (`{ edge, depth }`) and follows only edges that cover the changed column. `ctx.getUpstream(id, field?)` returns provenance. `ctx.impactSummary(id, field?)` returns the distinct affected nodes with their affected fields (or `'all'`), plus the consumers and agents among them. `ctx.getImpact(id)` remains the object-level BFS.
- Snapshot loads replay every lineage edge through `addLineage`, so a tampered cyclic or malformed lineage graph is rejected and leaves the existing state untouched.
- Agent tools: `ontology_field_impact { id, field?, maxDepth? }` returns `{ hops, summary }`, and `ontology_upstream { id, field?, maxDepth? }` returns hops.

## Schema Validation, Versioning and Links

- **Typed properties.** Every write (`putObject`, committed actions, and action dry-runs) is checked against the declared property types: `string`, `number` (finite), `boolean`, `timestamp` (epoch ms or ISO-8601), `address`. Optional properties may be absent or `null`. Types marked `strict: true` reject undeclared properties; other types are open. `validateObject()` checks a record without writing it.
- **Public addresses only.** `address` values must be a single token of at most 128 characters. Strings with whitespace (seed phrases) and 64-hex strings shaped like private keys are rejected.
- **Registry checks.** The primary key must be a declared, non-boolean property, property keys must match their names, and `version` must be a positive integer. Registering the same definition again does nothing. Changing a definition without raising `version` is an error, and so is registering an older version. A version bump is applied only if every stored object still validates. Each bump is added as a frozen `{objectType, fromVersion, toVersion, timestamp}` record to `schemaHistory`.
- **Links.** `addLink` requires both endpoints to exist as objects of the link's `sourceType`/`targetType` and enforces cardinality: `one-to-one` (one target per source and one source per target), `many-to-one` (one target per source), `one-to-many` (one source per target), and `many-to-many`. Adding the same link again is a no-op and returns `false`. `traverse` looks up targets only in the link's target type.
- **Actions.** Parameters use the same type checks and are validated before preconditions run (so preconditions may rely on well-typed params). An action may not change the target's primary key.

## Audit and Persistence
All committed actions append a deep-frozen `AuditLogEntry`. `currentHash` is SHA-256 over the canonical JSON (keys sorted) of every other field, and `previousHash` links to the prior entry (genesis = 64 zeros). `verifyAuditChain(log)` recomputes the chain and reports the first tampered, reordered or truncated entry. Dry runs never write audit entries.

Persistence: `ctx.toSnapshot()` / `ctx.loadSnapshot(s)` and `ctx.saveToFile(path)` / `ctx.loadFromFile(path)` (atomic temp-file + rename, mode 0600, format `infinitum-ontology-snapshot/v1`). Only data persists (objects, links, lineage, audit log, schema versions); definitions with code (metrics, actions) are re-registered by the host before loading. Loading checks the format, schema versions against the registry, primary keys, required properties, link types and the audit chain, validates into a scratch context first, and leaves existing state untouched on any failure.

## Query Engine (`src/ontology-query.ts`)
All queries run against the stored objects and links of an `OntologyContext` and return copies.
- `queryObjects(ctx, type, { filters, sortBy, sortDir, limit, offset })` returns `{ total, items }`. Filters are JSON-safe `{ property, op, value }` with ops `eq neq gt gte lt lte in contains prefix exists` (`contains` is case-insensitive; range ops only match values of the same JS type). Default sort is the primary key; `limit` is 0..1000 (default 100).
- `neighbours(ctx, { type, id }, { direction: 'out'|'in'|'both', linkTypes })` returns typed one-hop neighbours with the link name and direction.
- `reachable(ctx, start, maxDepth, opts)` does a cycle-safe BFS and returns each reachable node with its hop distance.
- `findPaths(ctx, from, to, maxDepth, { maxPaths, ... })` returns simple paths (no repeated node), shortest first. `maxDepth` is 1..6 and `maxPaths` is 1..100.
- `aggregateMetric(ctx, metric, { groupBy, fn, filters })` evaluates the metric's single canonical computation on every matching object, then groups by a property (`null` key for missing values) and reduces with `sum` (default), `avg`, `min`, `max` or `count`. A non-numeric metric value is an error, not a silent NaN.

Agent tools in `OntologyApiServer.handleToolCall`: `ontology_query_objects`, `ontology_neighbours`, `ontology_reachable`, `ontology_find_paths`, `ontology_aggregate_metric`, `ontology_field_impact`, `ontology_upstream` (plus the existing `ontology_get_object`, `ontology_search_objects`, `ontology_traverse`, `ontology_compute_metric`, `ontology_execute_action`, `ontology_get_impact`). Errors come back as `{ success: false, error }`.

## Row- and Column-Level Policies (`src/ontology-policy.ts`)
`PolicyEngine` adds declarative RBAC/ABAC access policies. Each `AccessPolicy` has a `name`, an `objectType`, `roles` (`'*'` = any caller), optional `rowFilters` (query-engine filters), `rowMatchAttributes` (ABAC: object property -> caller attribute, e.g. `{ tenant: 'tenant' }`), `hiddenColumns` and `actions` (action names or `'*'`; omit for read-only). Callers are `Principal`s: `{ roles, attributes? }`.

- **Opt-in, then default-deny.** A type with no policies is open, as before. Once it has one, a row is visible only when some applicable policy *grants* it (role matches, every row filter matches, every ABAC attribute equals). A missing attribute never matches.
- **Columns.** A column on a row is shown when at least one granting policy does not hide it. The primary key cannot be hidden. Stored data is never modified.
- **No oracles.** Filters, sorting and `groupBy` run on the redacted row, so hidden columns can't be probed. Neighbours, reachability and paths skip invisible nodes.
- **Actions.** `engine.install()` sets `context.accessGuard`, so `executeAction` checks every action, dry-run included. A granting policy must list the action. Every changed column must be writable (not hidden) under such a policy, and the planned row must still be granted afterwards, so a caller cannot move a row out of their own scope. Denied actions throw `PolicyDeniedError` and write no audit entry.
- **Metrics.** On a governed type, a metric runs only if no `inputs` it declares is hidden by any policy that applies to the caller. A metric that declares no inputs is denied whenever the caller has hidden columns. Aggregations count visible rows only.
- **Agent surface.** `OntologyApiServer(context, policies?)` uses the given engine or the one installed on the context. It applies views to `ontology_get_object`, `ontology_search_objects`, `ontology_traverse`, `ontology_query_objects`, `ontology_neighbours`, `ontology_reachable` and `ontology_find_paths`, and authorizes `ontology_compute_metric` and `ontology_aggregate_metric`. `ontology_list_policies` lists the registered policies.
- Policies are configuration, not data: register them at startup after types and actions. Snapshots do not store them.

## Crypto Domain Seed (`src/ontology-domain.ts`)

`createCryptoOntology({ filePath?, policies? })` returns `{ context, policies, api, save() }`: the product's real semantic layer with its definitions registered, default policies installed, the agent tool surface (`api`) wired, and (when `filePath` is given) state loaded from / saved to a snapshot file. `registerCryptoOntology(ctx)` registers only the definitions (idempotent); `installCryptoPolicies(ctx)` registers the default policies and installs the engine as `context.accessGuard`. The module never seeds rows — hosts and tests put their own data.

**Object types** (all `strict: true`, `version: 1`, metadata `{ domain: 'crypto', product: 'infinitum-crypto', catalog: 'main.crypto' }`):

| Type | Primary key | Properties |
| --- | --- | --- |
| `Wallet` | `address` (address) | `label` string, `riskScore` number, `tracked` boolean, `firstSeen` timestamp |
| `Asset` | `symbol` (string) | `name` string (required), `decimals` number (required), `contractAddress` address, `tracked` boolean |
| `Transaction` | `txHash` (string) | `fromAddress`, `toAddress` (address, required), `value` number (required), `assetSymbol` string, `blockNumber` number, `timestamp` timestamp |
| `Chain` | `chainId` (number) | `name` string (required), `nativeSymbol` string |
| `Contract` | `contractAddress` (address) | `name` string (required), `chainId` number, `verified` boolean |
| `Portfolio` | `portfolioId` (string) | `ownerAddress` address (required), `totalValueUSD` number (required), `updatedAt` timestamp |

`address` properties accept public addresses only, so seed phrases and private-key-shaped values are rejected on write.

**Link types:** `Wallet-holds-Asset` (Wallet -> Asset, many-to-many), `Transaction-from-Wallet` and `Transaction-to-Wallet` (Transaction -> Wallet, many-to-one), `Asset-on-Chain` and `Contract-on-Chain` (-> Chain, many-to-one), `Portfolio-owned-by-Wallet` (Portfolio -> Wallet, many-to-one).

**Metrics:** `portfolio_value` on `Portfolio` (canonical: `totalValueUSD`; inputs `['totalValueUSD']`) and `transaction_count` on `Wallet` (counts stored `Transaction` rows where the wallet is sender or recipient; inputs `['address']`).

**Actions:** `label_wallet` on `Wallet` — parameter `newLabel: string`, admin-only `policyCheck`, precondition: trimmed label non-empty, at most 128 chars and different from the current label; sets `label`. `track_asset` on `Asset` — parameter `tracked: boolean`, precondition: the flag actually changes; sets `tracked`.

**Lineage:** sources `source:chain-indexer` -> `Transaction` and `Wallet.address`, `source:token-registry` -> `Asset`, `source:contract-registry` -> `Contract`; `Wallet.address` -> `Portfolio.ownerAddress`; `Transaction` -> `metric:transaction_count`; `metric:portfolio_value` and `Portfolio.totalValueUSD` -> `agent:portfolio-assistant`; `metric:transaction_count` -> `consumer:wallet-activity-dashboard`. Seeded edges use the fixed timestamp `CRYPTO_LINEAGE_TIMESTAMP` so registration and snapshot reloads stay deterministic.

**Default policies** (`cryptoDefaultPolicies()`): chain data is public — `wallet-read`, `asset-read`, `transaction-read`, `chain-read`, `contract-read` grant `'*'` read access; `wallet-label-admin` and `asset-track-admin` grant the actions to `admin` only. `Portfolio` is private: `portfolio-owner` grants rows to roles `portfolio-owner` / `agent` only when the caller's `wallet` attribute equals `ownerAddress` (ABAC), and `portfolio-admin` grants `admin` every row. So with the default agent principal `{ roles: ['agent'] }` no portfolio is visible until a `wallet` attribute is supplied.

```ts
import { createCryptoOntology } from './src/ontology-domain.js';

const onto = createCryptoOntology({ filePath: 'data/crypto-ontology.json' });
onto.context.putObject('Wallet', { address: '0xA11CE…', label: 'Whale 1' });
onto.api.handleToolCall({
  tool: 'ontology_execute_action',
  arguments: { actionName: 'label_wallet', targetId: '0xA11CE…', params: { newLabel: 'Treasury' } },
  user: { roles: ['admin'] }
});
onto.save(); // atomic snapshot; a new process loads it through the same filePath
```

## Usage

```ts
import { createCryptoOntology } from "./ontology-domain.js";

const onto = createCryptoOntology({ filePath: "ontology.json" }); // loads snapshot if present
const tools = onto.api.listTools();            // MCP-style descriptors
// forward agent calls: onto.api.handleToolCall(request) -> response
onto.save();                                   // persist objects, links, lineage, audit chain
```

Agents interact with the `OntologyContext` to register entities, compute metrics, or trigger governed actions. Prefer the `OntologyApiServer` tool surface, which applies policies on every call.

## Extension

1. Define an Object Type (primary key, typed properties, metadata) and register it with `context.registerObjectType`. Changing a registered type must bump its schema version.
2. Define Link Types with cardinality and source/target type constraints.
3. Define governed metrics (`MetricDefinition`) with declared inputs and one canonical computation.
4. Define Action Types with typed parameters, preconditions and a `policyCheck`; always dry-run first.
5. Add lineage edges (source -> object/field -> metric -> consumer/agent) so impact analysis covers the new concept.
6. Add policies with `PolicyEngine.register`. A type becomes default-deny after its first policy.
7. Add tests next to `test/ontology-domain-module.test.ts`; the test command picks up `test/**/*.test.ts` automatically.

Rules: public addresses only, never private keys or seed phrases; audit entries are append-only and hash-chained, never edit them.

## MCP-style tool descriptors

`OntologyApiServer.listTools()` (and the exported `ONTOLOGY_TOOLS`) returns `{ name, description, inputSchema }` for every `ontology_*` tool, with JSON-schema inputs and required fields. An MCP adapter can expose these directly and forward calls to `handleToolCall`. A test checks that the list matches the tools the handler implements.

## HTTP surface
`createOntologyHttpServer(api, authenticate)` (src/ontology-http.ts) serves `GET /ontology/tools` and `POST /ontology/call`. The user always comes from `authenticate`, never the request body; bodies over 256KB get 413.
