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
All state-changing actions are logged with hash-chained provenance to ensure immutability. The ontology engine supports persistent storage, querying, and link traversal.

## Usage
Agents interact with the `OntologyContext` instance to register entities, compute metrics, or trigger governed actions.

## Extension
To add new concepts:
1. Define the Object Type and register via `context.registerObjectType`.
2. Define Links and Actions.
3. Implement metrics in `MetricDefinition`.
