# ONTOLOGY.md

The Databricks-style Ontology layer provides a semantic object and relationship structure for InfinitumCorp/infinitum-crypto.

## Core Model
- **Object Types**: Typed registry of entities (e.g., Wallet, Asset, Transaction, Chain, Contract, Portfolio).
- **Link Types**: Directional relationships between objects with cardinality constraints (e.g., Wallet-holds-Asset).
- **Metric Definitions**: Governed KPIs with canonical computations.
- **Action Types**: Declarative actions bound to object types, including parameter validation, RBAC/ABAC policy checks, and dry-run simulation.

## Lineage and Provenance
Lineage edges track upstream sources to downstream consumers, allowing for automated impact analysis and auditability.

## Audit and Persistence
All committed actions append a deep-frozen `AuditLogEntry`. `currentHash` is SHA-256 over the canonical JSON (keys sorted) of every other field, and `previousHash` links to the prior entry (genesis = 64 zeros). `verifyAuditChain(log)` recomputes the chain and reports the first tampered, reordered or truncated entry. Dry runs never write audit entries.

Persistence: `ctx.toSnapshot()` / `ctx.loadSnapshot(s)` and `ctx.saveToFile(path)` / `ctx.loadFromFile(path)` (atomic temp-file + rename, mode 0600, format `infinitum-ontology-snapshot/v1`). Only data persists (objects, links, lineage, audit log, schema versions); definitions with code (metrics, actions) are re-registered by the host before loading. Loading checks the format, schema versions against the registry, primary keys, required properties, link types and the audit chain, validates into a scratch context first, and leaves existing state untouched on any failure.

## Usage
Agents interact with the `OntologyContext` instance to register entities, compute metrics, or trigger governed actions.

## Extension
To add new concepts:
1. Define the Object Type and register via `context.registerObjectType`.
2. Define Links and Actions.
3. Implement metrics in `MetricDefinition`.
