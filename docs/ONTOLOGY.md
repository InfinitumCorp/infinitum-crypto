# Databricks-Style Unity Ontology & Governance Layer (`docs/ONTOLOGY.md`)

Infinitum-Crypto incorporates a production-grade, Databricks Unity-style Ontology layer for structured crypto-economic domain modeling, governance, lineage tracking, metric aggregation, policy checks, and AI agent integration.

## 1. Core Architecture

### Object Types & Primary Keys
Every entity in the ontology belongs to a registered `ObjectTypeDefinition` which defines its schema version, required properties, and primary key:
- **Wallet**: Public addresses (`address`), risk score, optional label. (Private keys and seed phrases are strictly prohibited).
- **Asset**: Symbols (`symbol`), name, decimals.
- **Transaction**: Hashes (`txHash`), from/to addresses, value.
- **Chain**: Chain ID (`chainId`), name.
- **Contract**: Contract address (`contractAddress`), name.
- **Portfolio**: Portfolio ID (`portfolioId`), owner address, total USD value.

### Link Types
Typed directional and many-to-many relationships connecting object instances:
- `Wallet-holds-Asset` (Many-to-Many)
- `Transaction-to-Wallet` (Many-to-One)

### Governed Metrics
Declarative KPIs and derived attributes with canonical computations:
- `portfolio_value`: Direct evaluation of portfolio USD valuation.
- `transaction_count`: Graph aggregation of matching transaction volume across addresses.

## 2. Lineage & Provenance Graph
Tracks upstream and downstream data transformations (e.g., `raw_txs` -> `cleaned_txs` -> `wallet_features` -> `risk_model`), supporting instant downstream impact analysis.

## 3. Governed Actions, RBAC/ABAC Policies & Audit Logs
- Declarative `ActionDefinition` bindings with parameter validation.
- Role-Based Access Control (`policyCheck`) ensuring only authorized roles (e.g. `admin`) execute state mutations.
- Dry-run / simulation support (`dryTest: true`) returning planned state without mutating storage.
- Append-only hash-chained audit logging ensuring tamper-evident provenance.

## 4. Agent & API Surface (`OntologyApiServer`)

`OntologyApiServer` exposes a governed tool interface for AI agents and HTTP clients:
- `ontology_get_object`: Retrieve typed object instances by primary key.
- `ontology_search_objects`: Query objects matching property predicates.
- `ontology_traverse`: Navigate link graph edges from start objects.
- `ontology_compute_metric`: Evaluate governed metrics on target objects.
- `ontology_execute_action`: Run declarative actions with policy enforcement, parameter validation, dry-run simulation, and audit logging.
- `ontology_get_impact`: Perform lineage impact analysis.
