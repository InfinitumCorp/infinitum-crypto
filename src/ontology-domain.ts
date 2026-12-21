import { existsSync } from 'node:fs';
import {
  OntologyContext,
  ObjectTypeDefinition,
  LinkTypeDefinition,
  MetricDefinition,
  ActionDefinition,
  LineageEdge
} from './ontology.js';
import { PolicyEngine, AccessPolicy } from './ontology-policy.js';
import { OntologyApiServer } from './ontology-api.js';

/**
 * The Infinitum-Crypto ontology domain (Unity-Catalog style seed).
 *
 * Registers the product's real semantic layer: Wallet (public addresses only),
 * Asset, Transaction, Chain, Contract and Portfolio object types, the typed
 * links between them, the governed `portfolio_value` and `transaction_count`
 * metrics, the `label_wallet` and `track_asset` actions, their field-level
 * provenance edges, and the default RBAC/ABAC policies.
 *
 * Object *data* is never seeded here: only definitions. Tests (and any host
 * that wants sample rows) put their own deterministic fixtures.
 */

/** Unity-Catalog-style metadata shared by every seeded object type. */
export const CRYPTO_ONTOLOGY_METADATA: Record<string, string> = {
  domain: 'crypto',
  product: 'infinitum-crypto',
  catalog: 'main.crypto'
};

/**
 * Fixed timestamp (2026-01-01T00:00:00Z) for the seeded lineage edges so that
 * repeated registration and snapshot reloads stay byte-for-byte deterministic.
 */
export const CRYPTO_LINEAGE_TIMESTAMP = 1767225600000;

export const CRYPTO_OBJECT_TYPES: ObjectTypeDefinition[] = [
  {
    name: 'Wallet',
    primaryKey: 'address',
    version: 1,
    strict: true,
    metadata: { ...CRYPTO_ONTOLOGY_METADATA, description: 'A public wallet address. Never holds private keys or seed phrases.' },
    properties: {
      address: { name: 'address', type: 'address', required: true, description: 'Public address (single token, never a private key or seed phrase)' },
      label: { name: 'label', type: 'string', description: 'Human-readable label set by label_wallet' },
      riskScore: { name: 'riskScore', type: 'number', description: 'Analyst risk score (0..100)' },
      tracked: { name: 'tracked', type: 'boolean', description: 'Whether the wallet is on the watchlist' },
      firstSeen: { name: 'firstSeen', type: 'timestamp', description: 'First time the address was seen on chain' }
    }
  },
  {
    name: 'Asset',
    primaryKey: 'symbol',
    version: 1,
    strict: true,
    metadata: { ...CRYPTO_ONTOLOGY_METADATA, description: 'A token or coin tracked by the product.' },
    properties: {
      symbol: { name: 'symbol', type: 'string', required: true, description: 'Ticker symbol (e.g. INF5)' },
      name: { name: 'name', type: 'string', required: true, description: 'Display name' },
      decimals: { name: 'decimals', type: 'number', required: true, description: 'Base-10 decimals' },
      contractAddress: { name: 'contractAddress', type: 'address', description: 'Public address of the token contract, when it has one' },
      tracked: { name: 'tracked', type: 'boolean', description: 'Whether the asset is tracked, set by track_asset' }
    }
  },
  {
    name: 'Transaction',
    primaryKey: 'txHash',
    version: 1,
    strict: true,
    metadata: { ...CRYPTO_ONTOLOGY_METADATA, description: 'An on-chain transaction between two public addresses.' },
    properties: {
      txHash: { name: 'txHash', type: 'string', required: true, description: 'Transaction hash' },
      fromAddress: { name: 'fromAddress', type: 'address', required: true, description: 'Sender public address' },
      toAddress: { name: 'toAddress', type: 'address', required: true, description: 'Recipient public address' },
      value: { name: 'value', type: 'number', required: true, description: 'Transferred amount in base units' },
      assetSymbol: { name: 'assetSymbol', type: 'string', description: 'Symbol of the transferred asset' },
      blockNumber: { name: 'blockNumber', type: 'number', description: 'Block height' },
      timestamp: { name: 'timestamp', type: 'timestamp', description: 'Block timestamp' }
    }
  },
  {
    name: 'Chain',
    primaryKey: 'chainId',
    version: 1,
    strict: true,
    metadata: { ...CRYPTO_ONTOLOGY_METADATA, description: 'A blockchain network.' },
    properties: {
      chainId: { name: 'chainId', type: 'number', required: true, description: 'EVM-style numeric chain id' },
      name: { name: 'name', type: 'string', required: true, description: 'Network name' },
      nativeSymbol: { name: 'nativeSymbol', type: 'string', description: 'Native gas token symbol' }
    }
  },
  {
    name: 'Contract',
    primaryKey: 'contractAddress',
    version: 1,
    strict: true,
    metadata: { ...CRYPTO_ONTOLOGY_METADATA, description: 'A deployed smart contract.' },
    properties: {
      contractAddress: { name: 'contractAddress', type: 'address', required: true, description: 'Public contract address' },
      name: { name: 'name', type: 'string', required: true, description: 'Contract name' },
      chainId: { name: 'chainId', type: 'number', description: 'Chain the contract is deployed on' },
      verified: { name: 'verified', type: 'boolean', description: 'Whether source code is verified' }
    }
  },
  {
    name: 'Portfolio',
    primaryKey: 'portfolioId',
    version: 1,
    strict: true,
    metadata: { ...CRYPTO_ONTOLOGY_METADATA, description: 'A valued collection of holdings owned by a wallet.' },
    properties: {
      portfolioId: { name: 'portfolioId', type: 'string', required: true, description: 'Stable portfolio id' },
      ownerAddress: { name: 'ownerAddress', type: 'address', required: true, description: 'Public address of the owning wallet' },
      totalValueUSD: { name: 'totalValueUSD', type: 'number', required: true, description: 'Current portfolio value in USD' },
      updatedAt: { name: 'updatedAt', type: 'timestamp', description: 'Last valuation time' }
    }
  }
];

export const CRYPTO_LINK_TYPES: LinkTypeDefinition[] = [
  { name: 'Wallet-holds-Asset', sourceType: 'Wallet', targetType: 'Asset', cardinality: 'many-to-many', description: 'A wallet holds one or more assets; an asset is held by many wallets.' },
  { name: 'Transaction-from-Wallet', sourceType: 'Transaction', targetType: 'Wallet', cardinality: 'many-to-one', description: 'Sender wallet of a transaction.' },
  { name: 'Transaction-to-Wallet', sourceType: 'Transaction', targetType: 'Wallet', cardinality: 'many-to-one', description: 'Recipient wallet of a transaction.' },
  { name: 'Asset-on-Chain', sourceType: 'Asset', targetType: 'Chain', cardinality: 'many-to-one', description: 'Chain an asset is issued on.' },
  { name: 'Contract-on-Chain', sourceType: 'Contract', targetType: 'Chain', cardinality: 'many-to-one', description: 'Chain a contract is deployed on.' },
  { name: 'Portfolio-owned-by-Wallet', sourceType: 'Portfolio', targetType: 'Wallet', cardinality: 'many-to-one', description: 'Owning wallet of a portfolio.' }
];

/** Governed metrics. Each has exactly one canonical computation; `inputs` feeds field-level lineage and policy checks. */
export function cryptoMetrics(): MetricDefinition[] {
  return [
    {
      name: 'portfolio_value',
      targetObjectType: 'Portfolio',
      description: 'USD value of a portfolio (canonical: the governed totalValueUSD of the Portfolio object).',
      inputs: ['totalValueUSD'],
      computation: (obj) => obj.totalValueUSD
    },
    {
      name: 'transaction_count',
      targetObjectType: 'Wallet',
      description: 'Number of stored transactions where the wallet is sender or recipient.',
      inputs: ['address'],
      computation: (obj, ctx) =>
        ctx.searchObjects('Transaction', t => t.fromAddress === obj.address || t.toAddress === obj.address).length
    }
  ];
}

/** Governed actions. Parameters are typed; preconditions run before execute; dry-run never commits. */
export function cryptoActions(): ActionDefinition[] {
  return [
    {
      name: 'label_wallet',
      targetObjectType: 'Wallet',
      parameters: { newLabel: 'string' },
      policyCheck: (user) => user.roles.includes('admin'),
      preconditions: (obj, params) => {
        const next = typeof params.newLabel === 'string' ? params.newLabel.trim() : '';
        return next.length > 0 && next.length <= 128 && next !== obj.label;
      },
      execute: (obj, params) => ({ ...obj, label: params.newLabel.trim() })
    },
    {
      name: 'track_asset',
      targetObjectType: 'Asset',
      parameters: { tracked: 'boolean' },
      preconditions: (obj, params) => obj.tracked !== params.tracked,
      execute: (obj, params) => ({ ...obj, tracked: params.tracked })
    }
  ];
}

/**
 * Field/object-level provenance for the seeded domain: upstream sources ->
 * transformations -> ontology objects -> governed metrics -> consumers/agents.
 * Metric edges (`<Type>.<field> -> metric:<name>`) are added by registerMetric.
 */
export function cryptoLineage(): LineageEdge[] {
  const t = CRYPTO_LINEAGE_TIMESTAMP;
  return [
    // Sources -> ontology objects
    { upstreamId: 'source:chain-indexer', upstreamType: 'source', downstreamId: 'Transaction', downstreamType: 'Transaction', transformation: 'index_blocks', timestamp: t },
    { upstreamId: 'source:chain-indexer', upstreamType: 'source', downstreamId: 'Wallet', downstreamType: 'Wallet', downstreamField: 'address', transformation: 'extract_addresses', timestamp: t },
    { upstreamId: 'source:token-registry', upstreamType: 'source', downstreamId: 'Asset', downstreamType: 'Asset', transformation: 'ingest_token_metadata', timestamp: t },
    { upstreamId: 'source:contract-registry', upstreamType: 'source', downstreamId: 'Contract', downstreamType: 'Contract', transformation: 'ingest_contracts', timestamp: t },
    // Object -> object field lineage
    { upstreamId: 'Wallet', upstreamType: 'Wallet', upstreamField: 'address', downstreamId: 'Portfolio', downstreamType: 'Portfolio', downstreamField: 'ownerAddress', transformation: 'portfolio_ownership', timestamp: t },
    { upstreamId: 'Transaction', upstreamType: 'Transaction', downstreamId: 'metric:transaction_count', downstreamType: 'metric', transformation: 'count_transactions', timestamp: t },
    // Governed metrics / objects -> downstream consumers and agents
    { upstreamId: 'metric:portfolio_value', upstreamType: 'metric', downstreamId: 'agent:portfolio-assistant', downstreamType: 'agent', transformation: 'tool:ontology_compute_metric', timestamp: t },
    { upstreamId: 'Portfolio', upstreamType: 'Portfolio', upstreamField: 'totalValueUSD', downstreamId: 'agent:portfolio-assistant', downstreamType: 'agent', downstreamField: 'totalValueUSD', transformation: 'tool:ontology_query_objects', timestamp: t },
    { upstreamId: 'metric:transaction_count', upstreamType: 'metric', downstreamId: 'consumer:wallet-activity-dashboard', downstreamType: 'consumer', transformation: 'dashboard:wallet-activity', timestamp: t }
  ];
}

/**
 * Default RBAC/ABAC policies for the seeded domain.
 *
 * On-chain data (wallets, assets, transactions, chains, contracts) is public:
 * every caller may read it. Mutations are admin-only. Portfolios are private:
 * only the owning wallet (ABAC attribute `wallet` == `ownerAddress`) or an
 * admin may see them.
 */
export function cryptoDefaultPolicies(): AccessPolicy[] {
  return [
    { name: 'wallet-read', objectType: 'Wallet', roles: ['*'], description: 'Public wallet addresses are readable by any caller.' },
    { name: 'wallet-label-admin', objectType: 'Wallet', roles: ['admin'], actions: ['label_wallet'], description: 'Admins may label wallets.' },
    { name: 'asset-read', objectType: 'Asset', roles: ['*'], description: 'Asset metadata is public.' },
    { name: 'asset-track-admin', objectType: 'Asset', roles: ['admin'], actions: ['track_asset'], description: 'Admins may track or untrack assets.' },
    { name: 'transaction-read', objectType: 'Transaction', roles: ['*'], description: 'On-chain transactions are public.' },
    { name: 'chain-read', objectType: 'Chain', roles: ['*'], description: 'Chain metadata is public.' },
    { name: 'contract-read', objectType: 'Contract', roles: ['*'], description: 'Deployed contract metadata is public.' },
    { name: 'portfolio-owner', objectType: 'Portfolio', roles: ['portfolio-owner', 'agent'], rowMatchAttributes: { ownerAddress: 'wallet' }, description: 'A caller may read only the portfolios owned by their `wallet` attribute.' },
    { name: 'portfolio-admin', objectType: 'Portfolio', roles: ['admin'], description: 'Admins may read every portfolio.' }
  ];
}

/**
 * Register every seeded object type, link type, metric, action and lineage edge
 * on `ctx`. Idempotent: calling it again on the same context is a no-op.
 */
export function registerCryptoOntology(ctx: OntologyContext): void {
  for (const def of CRYPTO_OBJECT_TYPES) ctx.registerObjectType(def);
  for (const def of CRYPTO_LINK_TYPES) ctx.registerLinkType(def);
  for (const def of cryptoMetrics()) ctx.registerMetric(def);
  for (const def of cryptoActions()) ctx.registerAction(def);
  for (const edge of cryptoLineage()) ctx.addLineage(edge);
}

/** Register the default RBAC/ABAC policies on `ctx` and install the engine as its access guard. */
export function installCryptoPolicies(ctx: OntologyContext): PolicyEngine {
  const engine = new PolicyEngine(ctx);
  for (const policy of cryptoDefaultPolicies()) engine.register(policy);
  return engine.install();
}

export interface CryptoOntologyOptions {
  /**
   * Snapshot file. If it exists it is loaded (after the definitions are
   * registered) so state survives restarts; `save()` writes it atomically.
   */
  filePath?: string;
  /** Install the default RBAC/ABAC policies. Default true. */
  policies?: boolean;
}

export interface CryptoOntology {
  context: OntologyContext;
  policies?: PolicyEngine;
  api: OntologyApiServer;
  /** Persist the current state to the configured filePath. */
  save(): void;
}

/**
 * Build a ready-to-use crypto ontology: definitions + default policies +
 * optional snapshot load + the agent tool surface (`api`). Object data is not
 * seeded; callers `putObject`/`addLink` real rows or load a snapshot.
 */
export function createCryptoOntology(options: CryptoOntologyOptions = {}): CryptoOntology {
  const context = new OntologyContext();
  registerCryptoOntology(context);
  const policies = options.policies === false ? undefined : installCryptoPolicies(context);
  if (options.filePath && existsSync(options.filePath)) {
    context.loadFromFile(options.filePath);
  }
  const api = new OntologyApiServer(context, policies);
  return {
    context,
    policies,
    api,
    save() {
      if (!options.filePath) throw new Error('No filePath configured for this ontology');
      context.saveToFile(options.filePath);
    }
  };
}
