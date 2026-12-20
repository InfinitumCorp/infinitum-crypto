# Infinitum-Crypto Databricks-style Ontology

The **Infinitum Ontology Layer** provides a Databricks-style Unity Ontology implementation in native TypeScript/Node, connecting all domain data, lineage, metrics, governance policies, and AI agent action bindings.

## Architecture

1. **Semantic Object and Relationship Layer (Unity Catalog Style)**:
   - Typed Object Types with primary keys, required/optional properties, versioning, and metadata.
   - Typed Link Types defining valid source and target types with cardinality constraints (`one-to-one`, `one-to-many`, `many-to-many`).
   - Governed Metric Definitions with single canonical computations.

2. **Lineage and Provenance Graph**:
   - Field and object-level lineage tracking (`LineageEdge`).
   - Full impact analysis (`getImpact`) to trace downstream data consumers and agent dependencies.

3. **Governed Action Types & Agent Bindings**:
   - Declarative actions with parameter type validation.
   - Role-Based Access Control (RBAC) and attribute-based security policies.
   - Dry-run / simulation capabilities returning planned changes without state mutation.
   - Immutable, hash-chained audit logging (`AuditLogEntry`).

4. **Query & Indexing Engine**:
   - Filtered search over objects.
   - Multi-hop link traversal.
   - Governed metric aggregation.

## Product Domain Seed

The ontology is seeded with real blockchain and crypto domain models:
- **Objects**: Wallet (public addresses only; never private keys/seed phrases), Asset, Transaction, Chain, Contract, Portfolio.
- **Links**: `Wallet-holds-Asset`, `Transaction-to-Wallet`, etc.
- **Metrics**: `portfolio_value`, `transaction_count`.
- **Actions**: `label_wallet`, `track_asset`.
