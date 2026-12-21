import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync, renameSync, mkdirSync, unlinkSync } from 'node:fs';
import { dirname } from 'node:path';

export type PropertyType = 'string' | 'number' | 'boolean' | 'address' | 'timestamp';

export interface PropertyDefinition {
  name: string;
  type: PropertyType;
  required?: boolean;
  description?: string;
}

export interface ObjectTypeDefinition {
  name: string;
  primaryKey: string;
  properties: Record<PropertyType | string, PropertyDefinition>;
  version: number;
  metadata?: Record<string, string>;
  deprecated?: boolean;
  /** When true, writes may only contain declared properties. Default false (open schema). */
  strict?: boolean;
}

export interface LinkTypeDefinition {
  name: string;
  sourceType: string;
  targetType: string;
  cardinality: 'one-to-one' | 'one-to-many' | 'many-to-many' | 'many-to-one';
  description?: string;
}

export interface MetricDefinition {
  name: string;
  targetObjectType: string;
  computation: (obj: Record<string, any>, context: OntologyContext) => number | string;
  description?: string;
  /**
   * Properties of targetObjectType the canonical computation reads. When declared,
   * registerMetric records field-level lineage edges `<Type>.<field> -> metric:<name>`.
   */
  inputs?: string[];
}

export interface ActionDefinition {
  name: string;
  targetObjectType: string;
  parameters: Record<string, PropertyType>;
  preconditions?: (obj: Record<string, any>, params: Record<string, any>, context: OntologyContext) => boolean;
  policyCheck?: (user: { roles: string[] }, obj: Record<string, any>, params: Record<string, any>) => boolean;
  execute: (obj: Record<string, any>, params: Record<string, any>, context: OntologyContext) => Record<string, any>;
}

/** Caller identity for policy checks; attributes feed ABAC row predicates. */
export interface Principal {
  roles: string[];
  attributes?: Record<string, string | number | boolean>;
}

/**
 * Row/column access guard consulted by executeAction (see ontology-policy.ts
 * PolicyEngine). Methods throw on denial.
 */
export interface OntologyAccessGuard {
  authorizeAction(user: Principal, actionName: string, typeName: string, obj: Record<string, any>): void;
  authorizeWrite(user: Principal, actionName: string, typeName: string, before: Record<string, any>, after: Record<string, any>): void;
}

export interface LineageEdge {
  upstreamId: string;
  upstreamType: string;
  downstreamId: string;
  downstreamType: string;
  transformation: string;
  timestamp: number;
  /** Column/property on the upstream node; omitted = whole object. */
  upstreamField?: string;
  /** Column/property on the downstream node; omitted = whole object. */
  downstreamField?: string;
}

/** Lineage node kinds with special meaning; any other upstream/downstreamType is treated as an ontology object type or dataset. */
export const LINEAGE_NODE_KINDS = ['source', 'transformation', 'metric', 'consumer', 'agent'] as const;

export interface LineageNodeRef {
  id: string;
  field?: string;
}

export interface LineageHop {
  edge: LineageEdge;
  depth: number;
}

/** Field-level lineage edges implied by a metric's declared inputs: `<Type>.<field> -> metric:<name>`. Deterministic (timestamp 0) so they dedupe across reloads. */
export function metricLineageEdges(def: MetricDefinition): LineageEdge[] {
  return (def.inputs ?? []).map(field => ({
    upstreamId: def.targetObjectType,
    upstreamType: def.targetObjectType,
    upstreamField: field,
    downstreamId: `metric:${def.name}`,
    downstreamType: 'metric',
    transformation: `metric:${def.name}`,
    timestamp: 0
  }));
}

export interface AuditLogEntry {
  id: string;
  timestamp: number;
  actionName: string;
  targetId: string;
  user: string;
  previousHash: string;
  currentHash: string;
  payload: Record<string, any>;
}

export const PROPERTY_TYPES: readonly PropertyType[] = ['string', 'number', 'boolean', 'address', 'timestamp'];

/** A 32-byte hex blob (optionally 0x-prefixed) is the shape of a raw private key, not a public address. */
const PRIVATE_KEY_SHAPE = /^(0x)?[0-9a-fA-F]{64}$/;

/**
 * Check one value against a declared property type. Returns an error message or
 * undefined when valid. `address` accepts public addresses only: non-empty, no
 * whitespace (rules out seed phrases), at most 128 chars, and never a 64-hex
 * private-key-shaped string.
 */
export function checkPropertyValue(type: PropertyType, value: unknown): string | undefined {
  switch (type) {
    case 'string':
      return typeof value === 'string' ? undefined : `expected string, got ${typeof value}`;
    case 'number':
      return typeof value === 'number' && Number.isFinite(value) ? undefined : `expected finite number, got ${typeof value === 'number' ? String(value) : typeof value}`;
    case 'boolean':
      return typeof value === 'boolean' ? undefined : `expected boolean, got ${typeof value}`;
    case 'address':
      if (typeof value !== 'string' || value.length === 0) return 'expected non-empty address string';
      if (value.length > 128 || /\s/.test(value)) return 'address must be a single token of at most 128 characters (seed phrases are never accepted)';
      if (PRIVATE_KEY_SHAPE.test(value)) return 'value looks like a private key; only public addresses are accepted';
      return undefined;
    case 'timestamp':
      if (typeof value === 'number') return Number.isFinite(value) && value >= 0 ? undefined : 'expected non-negative epoch milliseconds';
      if (typeof value === 'string' && !Number.isNaN(Date.parse(value))) return undefined;
      return 'expected epoch milliseconds or an ISO-8601 date string';
    default:
      return `unknown property type ${String(type)}`;
  }
}

export interface SchemaVersionRecord {
  objectType: string;
  fromVersion: number;
  toVersion: number;
  timestamp: number;
}

export const GENESIS_HASH = '0'.repeat(64);
export const ONTOLOGY_SNAPSHOT_FORMAT = 'infinitum-ontology-snapshot/v1';

function hasOwn(o: object | undefined, k: string): boolean {
  return !!o && Object.prototype.hasOwnProperty.call(o, k);
}

/** Deterministic JSON: object keys sorted recursively so hashes are stable. */
export function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== 'object') {
    if (typeof value === 'number' && !Number.isFinite(value)) throw new Error('Non-finite number is not serialisable');
    return JSON.stringify(value) ?? 'null';
  }
  if (Array.isArray(value)) return '[' + value.map(canonicalJson).join(',') + ']';
  const keys = Object.keys(value as Record<string, unknown>).filter(k => (value as any)[k] !== undefined).sort();
  return '{' + keys.map(k => JSON.stringify(k) + ':' + canonicalJson((value as any)[k])).join(',') + '}';
}

/** SHA-256 over every audit field except currentHash, chained via previousHash. */
export function hashAuditEntry(entry: Omit<AuditLogEntry, 'currentHash'>): string {
  const { id, timestamp, actionName, targetId, user, previousHash, payload } = entry;
  return createHash('sha256')
    .update(canonicalJson({ id, timestamp, actionName, targetId, user, previousHash, payload }))
    .digest('hex');
}

function deepFreeze<T>(v: T): T {
  if (v && typeof v === 'object' && !Object.isFrozen(v)) {
    Object.freeze(v);
    for (const k of Object.keys(v as object)) deepFreeze((v as any)[k]);
  }
  return v;
}

export interface AuditVerification {
  valid: boolean;
  brokenAt?: number;
  reason?: string;
}

/** Recompute the hash chain; reports the first tampered, reordered or truncated-from-the-front entry. */
export function verifyAuditChain(log: readonly AuditLogEntry[]): AuditVerification {
  let prev = GENESIS_HASH;
  if (!Array.isArray(log)) return { valid: false, brokenAt: 0, reason: 'audit log must be an array' };
  for (let i = 0; i < log.length; i++) {
    const e = log[i];
    if (!e || typeof e !== 'object' || Array.isArray(e)) return { valid: false, brokenAt: i, reason: 'entry is not an object' };
    if (e.previousHash !== prev) return { valid: false, brokenAt: i, reason: 'previousHash does not link to prior entry' };
    if (hashAuditEntry(e) !== e.currentHash) return { valid: false, brokenAt: i, reason: 'currentHash does not match entry content' };
    prev = e.currentHash;
  }
  return { valid: true };
}

/** Serialisable ontology state. Definitions carry code (metrics/actions) and are re-registered by the host; only data persists. */
export interface OntologySnapshot {
  format: typeof ONTOLOGY_SNAPSHOT_FORMAT;
  schemaVersions: Record<string, number>;
  objects: Record<string, Record<string, Record<string, any>>>;
  links: { linkTypeName: string; sourceId: string; targetId: string }[];
  lineageEdges: LineageEdge[];
  auditLog: AuditLogEntry[];
}

export class OntologyContext {
  objectTypes = new Map<string, ObjectTypeDefinition>();
  linkTypes = new Map<string, LinkTypeDefinition>();
  metricDefinitions = new Map<string, MetricDefinition>();
  actionDefinitions = new Map<string, ActionDefinition>();

  objects = new Map<string, Map<string, Record<string, any>>>(); // type -> (id -> properties)
  links = new Array<{ linkTypeName: string; sourceId: string; targetId: string }>();
  lineageEdges = new Array<LineageEdge>();
  auditLog: AuditLogEntry[] = [];
  /** Append-only record of object type schema version bumps. */
  schemaHistory: SchemaVersionRecord[] = [];
  /** Optional row/column policy guard enforced on every action (dry-run included). */
  accessGuard?: OntologyAccessGuard;

  registerObjectType(def: ObjectTypeDefinition): void {
    if (!def || !def.name || !def.primaryKey) {
      throw new Error('Invalid object type definition');
    }
    if (!Number.isInteger(def.version) || def.version < 1) {
      throw new Error(`Object type ${def.name}: version must be a positive integer`);
    }
    for (const [key, prop] of Object.entries(def.properties ?? {})) {
      if (!prop || prop.name !== key) throw new Error(`Object type ${def.name}: property key ${key} must match its definition name`);
      if (!PROPERTY_TYPES.includes(prop.type)) throw new Error(`Object type ${def.name}: property ${key} has unknown type ${String(prop.type)}`);
    }
    const pkProp = hasOwn(def.properties, def.primaryKey) ? def.properties[def.primaryKey] : undefined;
    if (!pkProp) throw new Error(`Object type ${def.name}: primary key ${def.primaryKey} must be a declared property`);
    if (pkProp.type === 'boolean') throw new Error(`Object type ${def.name}: primary key cannot be boolean`);

    const existing = this.objectTypes.get(def.name);
    if (existing) {
      if (def.version < existing.version) {
        throw new Error(`Object type ${def.name}: version ${def.version} is older than registered v${existing.version}`);
      }
      if (def.version === existing.version) {
        if (canonicalJson(def) !== canonicalJson(existing)) {
          throw new Error(`Object type ${def.name}: definition changed without a version bump (still v${def.version})`);
        }
        return;
      }
      // Version bump: every stored object must still satisfy the new schema.
      for (const obj of this.objects.get(def.name)?.values() ?? []) {
        const err = this.objectErrors(def, obj);
        if (err) throw new Error(`Object type ${def.name} v${def.version} rejects existing data: ${err}`);
      }
      this.schemaHistory.push(Object.freeze({
        objectType: def.name, fromVersion: existing.version, toVersion: def.version, timestamp: Date.now()
      }));
    }
    this.objectTypes.set(def.name, def);
    if (!this.objects.has(def.name)) {
      this.objects.set(def.name, new Map());
    }
  }

  registerLinkType(def: LinkTypeDefinition): void {
    if (!def || !def.name || !def.sourceType || !def.targetType) {
      throw new Error('Invalid link type definition');
    }
    if (!this.objectTypes.has(def.sourceType)) {
      throw new Error(`Source type ${def.sourceType} not registered`);
    }
    if (!this.objectTypes.has(def.targetType)) {
      throw new Error(`Target type ${def.targetType} not registered`);
    }
    this.linkTypes.set(def.name, def);
  }

  registerMetric(def: MetricDefinition): void {
    if (!def || !def.name || !def.targetObjectType) {
      throw new Error('Invalid metric definition');
    }
    if (!this.objectTypes.has(def.targetObjectType)) {
      throw new Error(`Target object type ${def.targetObjectType} not registered`);
    }
    if (def.inputs !== undefined) {
      if (!Array.isArray(def.inputs)) throw new Error(`Metric ${def.name} inputs must be an array of property names`);
      const props = this.objectTypes.get(def.targetObjectType)!.properties;
      for (const f of def.inputs) {
        if (typeof f !== 'string' || !hasOwn(props, f)) {
          throw new Error(`Metric ${def.name} input ${String(f)} is not a property of ${def.targetObjectType}`);
        }
      }
    }
    for (const e of metricLineageEdges(def)) this.addLineage(e);
    this.metricDefinitions.set(def.name, def);
  }

  registerAction(def: ActionDefinition): void {
    if (!def || !def.name || !def.targetObjectType) {
      throw new Error('Invalid action definition');
    }
    if (!this.objectTypes.has(def.targetObjectType)) {
      throw new Error(`Target object type ${def.targetObjectType} not registered`);
    }
    this.actionDefinitions.set(def.name, def);
  }

  /** First schema violation of obj against def, or undefined when it conforms. */
  private objectErrors(typeDef: ObjectTypeDefinition, obj: Record<string, any>): string | undefined {
    if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return 'object must be a plain record';
    const pk = hasOwn(obj, typeDef.primaryKey) ? obj[typeDef.primaryKey] : undefined;
    if (pk === undefined || pk === null) {
      return `Primary key ${typeDef.primaryKey} missing for object of type ${typeDef.name}`;
    }
    for (const [propName, propDef] of Object.entries(typeDef.properties)) {
      const v = hasOwn(obj, propName) ? obj[propName] : undefined;
      if (v === undefined || v === null) {
        if (propDef.required || propName === typeDef.primaryKey) {
          return `Required property ${propName} missing for object type ${typeDef.name}`;
        }
        continue;
      }
      const err = checkPropertyValue(propDef.type, v);
      if (err) return `Property ${propName} of ${typeDef.name}: ${err}`;
    }
    if (typeDef.strict) {
      for (const k of Object.keys(obj)) {
        if (!hasOwn(typeDef.properties, k)) return `Property ${k} is not declared on strict object type ${typeDef.name}`;
      }
    }
    return undefined;
  }

  /** Validate obj against its registered type without writing it. */
  validateObject(typeName: string, obj: Record<string, any>): void {
    const typeDef = this.objectTypes.get(typeName);
    if (!typeDef) throw new Error(`Object type ${typeName} not registered`);
    const err = this.objectErrors(typeDef, obj);
    if (err) throw new Error(err);
  }

  putObject(typeName: string, obj: Record<string, any>): void {
    this.validateObject(typeName, obj);
    const typeDef = this.objectTypes.get(typeName)!;
    const pk = hasOwn(obj, typeDef.primaryKey) ? obj[typeDef.primaryKey] : undefined;

    const typeMap = this.objects.get(typeName)!;
    typeMap.set(String(pk), { ...obj });
  }

  getObject(typeName: string, pk: string): Record<string, any> | undefined {
    return this.objects.get(typeName)?.get(String(pk));
  }

  /**
   * Add a typed link. Both endpoints must exist as objects of the link type's
   * source/target types, and cardinality is enforced:
   *  - one-to-one:  a source has at most one target and a target at most one source
   *  - one-to-many: a target has at most one source
   *  - many-to-one: a source has at most one target
   * Re-adding an identical link is a no-op and returns false.
   */
  addLink(linkTypeName: string, sourceId: string, targetId: string): boolean {
    const linkDef = this.linkTypes.get(linkTypeName);
    if (!linkDef) {
      throw new Error(`Link type ${linkTypeName} not registered`);
    }
    sourceId = String(sourceId);
    targetId = String(targetId);
    if (!this.getObject(linkDef.sourceType, sourceId)) {
      throw new Error(`Link ${linkTypeName}: source ${linkDef.sourceType} ${sourceId} not found`);
    }
    if (!this.getObject(linkDef.targetType, targetId)) {
      throw new Error(`Link ${linkTypeName}: target ${linkDef.targetType} ${targetId} not found`);
    }
    const sameType = this.links.filter(l => l.linkTypeName === linkTypeName);
    if (sameType.some(l => l.sourceId === sourceId && l.targetId === targetId)) return false;
    const c = linkDef.cardinality;
    if ((c === 'one-to-one' || c === 'many-to-one') && sameType.some(l => l.sourceId === sourceId)) {
      throw new Error(`Link ${linkTypeName} (${c}): source ${sourceId} already has a target`);
    }
    if ((c === 'one-to-one' || c === 'one-to-many') && sameType.some(l => l.targetId === targetId)) {
      throw new Error(`Link ${linkTypeName} (${c}): target ${targetId} already has a source`);
    }
    this.links.push({ linkTypeName, sourceId, targetId });
    return true;
  }

  /**
   * Record a lineage edge. Validates ids/types/fields/timestamp, ignores exact
   * duplicates and rejects edges that would create a cycle at object level
   * (lineage must stay a DAG so impact analysis terminates meaningfully).
   * Returns false when the edge already existed.
   */
  addLineage(edge: LineageEdge): boolean {
    if (!edge || typeof edge !== 'object') throw new Error('Invalid lineage edge');
    for (const k of ['upstreamId', 'upstreamType', 'downstreamId', 'downstreamType', 'transformation'] as const) {
      if (typeof edge[k] !== 'string' || edge[k].length === 0 || edge[k].length > 256) {
        throw new Error(`Lineage edge ${k} must be a non-empty string (max 256 chars)`);
      }
    }
    for (const k of ['upstreamField', 'downstreamField'] as const) {
      if (edge[k] !== undefined && (typeof edge[k] !== 'string' || edge[k]!.length === 0 || edge[k]!.length > 128)) {
        throw new Error(`Lineage edge ${k} must be a non-empty string (max 128 chars) when set`);
      }
    }
    if (typeof edge.timestamp !== 'number' || !Number.isFinite(edge.timestamp) || edge.timestamp < 0) {
      throw new Error('Lineage edge timestamp must be a non-negative finite number');
    }
    if (edge.upstreamId === edge.downstreamId) throw new Error(`Lineage self-loop on ${edge.upstreamId}`);
    for (const field of [[edge.upstreamType, edge.upstreamField], [edge.downstreamType, edge.downstreamField]] as const) {
      const def = this.objectTypes.get(field[0]);
      if (def && field[1] !== undefined && def.strict && !hasOwn(def.properties, field[1])) {
        throw new Error(`Lineage field ${field[1]} is not a property of strict type ${field[0]}`);
      }
    }
    const clean: LineageEdge = {
      upstreamId: edge.upstreamId, upstreamType: edge.upstreamType,
      downstreamId: edge.downstreamId, downstreamType: edge.downstreamType,
      transformation: edge.transformation, timestamp: edge.timestamp,
      ...(edge.upstreamField !== undefined ? { upstreamField: edge.upstreamField } : {}),
      ...(edge.downstreamField !== undefined ? { downstreamField: edge.downstreamField } : {})
    };
    const dup = this.lineageEdges.some(e => e.upstreamId === clean.upstreamId && e.downstreamId === clean.downstreamId &&
      e.upstreamField === clean.upstreamField && e.downstreamField === clean.downstreamField && e.transformation === clean.transformation);
    if (dup) return false;
    // Cycle check: is upstreamId reachable from downstreamId already?
    const seen = new Set<string>([clean.downstreamId]);
    const queue = [clean.downstreamId];
    while (queue.length) {
      const cur = queue.shift()!;
      if (cur === clean.upstreamId) throw new Error(`Lineage edge ${clean.upstreamId} -> ${clean.downstreamId} would create a cycle`);
      for (const e of this.lineageEdges) {
        if (e.upstreamId === cur && !seen.has(e.downstreamId)) { seen.add(e.downstreamId); queue.push(e.downstreamId); }
      }
    }
    this.lineageEdges.push(clean);
    return true;
  }

  /**
   * Field-level downstream impact. Starting from `id` (optionally a single `field`),
   * follows edges whose upstream side covers that field: an edge with no
   * upstreamField covers every field, and an edge with no downstreamField marks
   * the whole downstream object as affected. Returns each traversed edge with depth.
   */
  getFieldImpact(id: string, field?: string, maxDepth = 32): LineageHop[] {
    return this.walkLineage({ id, field }, 'down', maxDepth);
  }

  /** Field-level upstream provenance: everything `id`/`field` was derived from. */
  getUpstream(id: string, field?: string, maxDepth = 32): LineageHop[] {
    return this.walkLineage({ id, field }, 'up', maxDepth);
  }

  /** Distinct downstream nodes affected by a change to `id`/`field`, grouped with affected fields, plus the consumers/agents among them. */
  impactSummary(id: string, field?: string): { nodes: { id: string; type: string; fields: string[] | 'all' }[]; consumers: string[] } {
    const byId = new Map<string, { id: string; type: string; fields: Set<string> | 'all' }>();
    for (const { edge } of this.getFieldImpact(id, field)) {
      let n = byId.get(edge.downstreamId);
      if (!n) { n = { id: edge.downstreamId, type: edge.downstreamType, fields: new Set() }; byId.set(edge.downstreamId, n); }
      if (edge.downstreamField === undefined) n.fields = 'all';
      else if (n.fields !== 'all') n.fields.add(edge.downstreamField);
    }
    const nodes = [...byId.values()].map(n => ({ id: n.id, type: n.type, fields: n.fields === 'all' ? 'all' as const : [...n.fields].sort() }));
    const consumers = nodes.filter(n => n.type === 'consumer' || n.type === 'agent').map(n => n.id);
    return { nodes, consumers };
  }

  private walkLineage(start: LineageNodeRef, dir: 'up' | 'down', maxDepth: number): LineageHop[] {
    if (typeof start.id !== 'string' || !start.id) throw new Error('Lineage node id is required');
    if (!Number.isInteger(maxDepth) || maxDepth < 1 || maxDepth > 64) throw new Error('maxDepth must be an integer in 1..64');
    const key = (n: LineageNodeRef) => `${n.id}\u0000${n.field ?? '*'}`;
    const visitedNodes = new Set<string>([key(start)]);
    const emitted = new Set<LineageEdge>();
    const out: LineageHop[] = [];
    let frontier: LineageNodeRef[] = [start];
    for (let depth = 1; depth <= maxDepth && frontier.length; depth++) {
      const next: LineageNodeRef[] = [];
      for (const node of frontier) {
        for (const e of this.lineageEdges) {
          const nearId = dir === 'down' ? e.upstreamId : e.downstreamId;
          const nearField = dir === 'down' ? e.upstreamField : e.downstreamField;
          if (nearId !== node.id) continue;
          // Whole-object node matches all edges; a field node matches edges on that field or whole-object edges.
          if (node.field !== undefined && nearField !== undefined && nearField !== node.field) continue;
          if (!emitted.has(e)) { emitted.add(e); out.push({ edge: e, depth }); }
          const far: LineageNodeRef = dir === 'down'
            ? { id: e.downstreamId, field: e.downstreamField }
            : { id: e.upstreamId, field: e.upstreamField };
          if (!visitedNodes.has(key(far))) { visitedNodes.add(key(far)); next.push(far); }
        }
      }
      frontier = next;
    }
    return out;
  }

  getImpact(upstreamId: string): LineageEdge[] {
    const results: LineageEdge[] = [];
    const queue = [upstreamId];
    const visited = new Set<string>();

    while (queue.length > 0) {
      const current = queue.shift()!;
      if (visited.has(current)) continue;
      visited.add(current);

      for (const edge of this.lineageEdges) {
        if (edge.upstreamId === current) {
          results.push(edge);
          queue.push(edge.downstreamId);
        }
      }
    }
    return results;
  }

  computeMetric(metricName: string, objectId: string): number | string {
    const metric = this.metricDefinitions.get(metricName);
    if (!metric) {
      throw new Error(`Metric ${metricName} not registered`);
    }
    const obj = this.getObject(metric.targetObjectType, objectId);
    if (!obj) {
      throw new Error(`Object ${objectId} of type ${metric.targetObjectType} not found`);
    }
    return metric.computation(obj, this);
  }

  executeAction(
    actionName: string,
    targetId: string,
    params: Record<string, any>,
    user: Principal,
    dryRun: boolean = false
  ): { result?: Record<string, any>; plannedState?: Record<string, any>; auditEntry?: AuditLogEntry } {
    if (!user || !Array.isArray(user.roles) || user.roles.some(r => typeof r !== 'string')) {
      throw new Error('Principal must have a roles array of strings');
    }
    const action = this.actionDefinitions.get(actionName);
    if (!action) {
      throw new Error(`Action ${actionName} not registered`);
    }
    const obj = this.getObject(action.targetObjectType, targetId);
    if (!obj) {
      throw new Error(`Target object ${targetId} not found for action ${actionName}`);
    }

    // Policy check
    if (action.policyCheck && !action.policyCheck(user, obj, params)) {
      throw new Error(`Policy check failed for action ${actionName} by user with roles [${user.roles.join(', ')}]`);
    }

    // Row-level policy: the caller must see this row and be granted the action on it.
    this.accessGuard?.authorizeAction(user, actionName, action.targetObjectType, obj);

    // Preconditions
    if (action.preconditions && !action.preconditions(obj, params, this)) {
      throw new Error(`Precondition failed for action ${actionName}`);
    }

    // Parameter type validation
    for (const [pName, expectedType] of Object.entries(action.parameters)) {
      const val = params && hasOwn(params, pName) ? params[pName] : undefined;
      if (val === undefined) {
        throw new Error(`Missing parameter ${pName} for action ${actionName}`);
      }
      const err = checkPropertyValue(expectedType, val);
      if (err) {
        throw new Error(`Parameter ${pName} expected type ${expectedType}, got ${typeof val}: ${err}`);
      }
    }

    const plannedState = action.execute({ ...obj }, params, this);
    // The planned state must still be the same object and satisfy its schema, even in dry-run.
    const pkName = this.objectTypes.get(action.targetObjectType)!.primaryKey;
    if (String(plannedState?.[pkName]) !== String(targetId)) {
      throw new Error(`Action ${actionName} may not change primary key ${pkName}`);
    }
    this.validateObject(action.targetObjectType, plannedState);
    // Column-level policy: only columns the caller may write can change, and the row must stay in scope.
    this.accessGuard?.authorizeWrite(user, actionName, action.targetObjectType, obj, plannedState);

    if (dryRun) {
      return { plannedState };
    }

    // Commit state
    this.putObject(action.targetObjectType, plannedState);

    // Audit log entry with hash chaining
    const previousHash = this.auditLog.length > 0 ? this.auditLog[this.auditLog.length - 1].currentHash : GENESIS_HASH;
    const timestamp = Date.now();
    const entryPayload = { actionName, targetId, params, user, timestamp };
    const unsealed = {
      id: `audit-${this.auditLog.length + 1}`,
      timestamp,
      actionName,
      targetId,
      user: user.roles.join(','),
      previousHash,
      payload: JSON.parse(canonicalJson(entryPayload)) as Record<string, any>
    };
    const auditEntry: AuditLogEntry = deepFreeze({ ...unsealed, currentHash: hashAuditEntry(unsealed) });

    this.auditLog.push(auditEntry);
    return { result: plannedState, auditEntry };
  }

  searchObjects(typeName: string, predicate: (obj: Record<string, any>) => boolean): Record<string, any>[] {
    const typeMap = this.objects.get(typeName);
    if (!typeMap) return [];
    const results: Record<string, any>[] = [];
    for (const obj of typeMap.values()) {
      if (predicate(obj)) {
        results.push(obj);
      }
    }
    return results;
  }

  traverse(startId: string, linkTypeName: string): Record<string, any>[] {
    const linkDef = this.linkTypes.get(linkTypeName);
    if (!linkDef) return [];
    const results: Record<string, any>[] = [];
    for (const link of this.links) {
      if (link.linkTypeName !== linkTypeName || link.sourceId !== String(startId)) continue;
      const target = this.getObject(linkDef.targetType, link.targetId);
      if (target) results.push(target);
    }
    return results;
  }

  /** Export all ontology data as a JSON-safe snapshot. */
  toSnapshot(): OntologySnapshot {
    const objects: OntologySnapshot['objects'] = Object.create(null);
    for (const [typeName, typeMap] of this.objects) {
      objects[typeName] = Object.fromEntries([...typeMap].map(([id, o]) => [id, { ...o }]));
    }
    const schemaVersions: Record<string, number> = Object.create(null);
    for (const [name, def] of this.objectTypes) schemaVersions[name] = def.version;
    return JSON.parse(JSON.stringify({
      format: ONTOLOGY_SNAPSHOT_FORMAT,
      schemaVersions,
      objects,
      links: this.links,
      lineageEdges: this.lineageEdges,
      auditLog: this.auditLog
    }));
  }

  /**
   * Replace this context's data with a snapshot. Every type, link and object is
   * re-validated against the currently registered definitions, schema versions
   * must match, and the audit hash chain must verify; nothing is applied on failure.
   */
  loadSnapshot(snapshot: OntologySnapshot): void {
    if (!snapshot || snapshot.format !== ONTOLOGY_SNAPSHOT_FORMAT) {
      throw new Error('Unsupported ontology snapshot format');
    }
    const isPlain = (v: unknown) => !!v && typeof v === 'object' && !Array.isArray(v);
    if (snapshot.schemaVersions != null && !isPlain(snapshot.schemaVersions)) throw new Error('Snapshot schemaVersions must be an object');
    if (snapshot.objects != null && !isPlain(snapshot.objects)) throw new Error('Snapshot objects must be an object');
    if (snapshot.links != null && !Array.isArray(snapshot.links)) throw new Error('Snapshot links must be an array');
    if (snapshot.lineageEdges != null && !Array.isArray(snapshot.lineageEdges)) throw new Error('Snapshot lineageEdges must be an array');
    for (const [name, version] of Object.entries(snapshot.schemaVersions ?? {})) {
      const def = this.objectTypes.get(name);
      if (!def) throw new Error(`Snapshot references unregistered object type ${name}`);
      if (def.version !== version) {
        throw new Error(`Schema version mismatch for ${name}: snapshot v${version}, registry v${def.version}`);
      }
    }
    const audit = verifyAuditChain(snapshot.auditLog ?? []);
    if (!audit.valid) throw new Error(`Audit log integrity check failed at entry ${audit.brokenAt}: ${audit.reason}`);

    // Validate into a scratch context so a bad snapshot leaves this one untouched.
    const scratch = new OntologyContext();
    for (const def of this.objectTypes.values()) scratch.registerObjectType(def);
    for (const def of this.linkTypes.values()) scratch.registerLinkType(def);
    for (const [typeName, byId] of Object.entries(snapshot.objects ?? {})) {
      if (!this.objectTypes.has(typeName)) throw new Error(`Snapshot references unregistered object type ${typeName}`);
      if (!Object.prototype.hasOwnProperty.call(snapshot.schemaVersions ?? {}, typeName)) throw new Error(`Snapshot has objects for ${typeName} but no schema version`);
      const pk = this.objectTypes.get(typeName)!.primaryKey;
      if (!byId || typeof byId !== 'object' || Array.isArray(byId)) throw new Error(`Snapshot objects for ${typeName} must be an id-keyed object`);
      for (const [id, obj] of Object.entries(byId)) {
        if (!obj || typeof obj !== 'object' || Array.isArray(obj)) throw new Error(`Snapshot object ${typeName} ${id} must be an object`);
        if (String(obj[pk]) !== id) throw new Error(`Snapshot object key ${id} does not match primary key of ${typeName}`);
        scratch.putObject(typeName, obj);
      }
    }
    for (const l of snapshot.links ?? []) {
      if (!l || typeof l !== 'object') throw new Error('Snapshot link must be an object');
      if (typeof l.sourceId !== 'string' || typeof l.targetId !== 'string') throw new Error('Snapshot link sourceId and targetId must be strings');
      scratch.addLink(l.linkTypeName, l.sourceId, l.targetId);
    }

    for (const e of snapshot.lineageEdges ?? []) scratch.addLineage(e);
    for (const m of this.metricDefinitions.values()) for (const e of metricLineageEdges(m)) scratch.addLineage(e);

    // Everything validated: commit atomically.
    this.objects = scratch.objects;
    this.links = scratch.links;
    this.lineageEdges = scratch.lineageEdges;
    this.auditLog = (snapshot.auditLog ?? []).map(e => deepFreeze(JSON.parse(JSON.stringify(e))));
  }

  /** Atomically persist the snapshot to a JSON file (write temp + rename). */
  saveToFile(path: string): void {
    mkdirSync(dirname(path), { recursive: true });
    const tmp = `${path}.${process.pid}.tmp`;
    try {
      writeFileSync(tmp, JSON.stringify(this.toSnapshot(), null, 2) + '\n', { mode: 0o600 });
      renameSync(tmp, path);
    } catch (err) {
      // Never leave a stray temp snapshot behind when the write or rename fails.
      try { unlinkSync(tmp); } catch { /* temp may not exist */ }
      throw err;
    }
  }

  /** Load and verify a snapshot previously written by saveToFile. */
  loadFromFile(path: string): void {
    let parsed: unknown;
    try {
      parsed = JSON.parse(readFileSync(path, 'utf8'));
    } catch (err) {
      if (err instanceof SyntaxError) throw new Error(`Ontology snapshot file is not valid JSON: ${err.message}`);
      throw err;
    }
    this.loadSnapshot(parsed as OntologySnapshot);
  }
}
