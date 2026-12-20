import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync, renameSync, mkdirSync } from 'node:fs';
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
}

export interface ActionDefinition {
  name: string;
  targetObjectType: string;
  parameters: Record<string, PropertyType>;
  preconditions?: (obj: Record<string, any>, params: Record<string, any>, context: OntologyContext) => boolean;
  policyCheck?: (user: { roles: string[] }, obj: Record<string, any>, params: Record<string, any>) => boolean;
  execute: (obj: Record<string, any>, params: Record<string, any>, context: OntologyContext) => Record<string, any>;
}

export interface LineageEdge {
  upstreamId: string;
  upstreamType: string;
  downstreamId: string;
  downstreamType: string;
  transformation: string;
  timestamp: number;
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

export const GENESIS_HASH = '0'.repeat(64);
export const ONTOLOGY_SNAPSHOT_FORMAT = 'infinitum-ontology-snapshot/v1';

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
  for (let i = 0; i < log.length; i++) {
    const e = log[i];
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

  registerObjectType(def: ObjectTypeDefinition): void {
    if (!def || !def.name || !def.primaryKey) {
      throw new Error('Invalid object type definition');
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

  putObject(typeName: string, obj: Record<string, any>): void {
    const typeDef = this.objectTypes.get(typeName);
    if (!typeDef) {
      throw new Error(`Object type ${typeName} not registered`);
    }
    const pk = obj[typeDef.primaryKey];
    if (pk === undefined || pk === null) {
      throw new Error(`Primary key ${typeDef.primaryKey} missing for object of type ${typeName}`);
    }

    // Validate properties
    for (const [propName, propDef] of Object.entries(typeDef.properties)) {
      if (propDef.required && obj[propName] === undefined) {
        throw new Error(`Required property ${propName} missing for object type ${typeName}`);
      }
    }

    const typeMap = this.objects.get(typeName)!;
    typeMap.set(String(pk), { ...obj });
  }

  getObject(typeName: string, pk: string): Record<string, any> | undefined {
    return this.objects.get(typeName)?.get(String(pk));
  }

  addLink(linkTypeName: string, sourceId: string, targetId: string): void {
    const linkDef = this.linkTypes.get(linkTypeName);
    if (!linkDef) {
      throw new Error(`Link type ${linkTypeName} not registered`);
    }
    this.links.push({ linkTypeName, sourceId, targetId });
  }

  addLineage(edge: LineageEdge): void {
    this.lineageEdges.push(edge);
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
    user: { roles: string[] },
    dryRun: boolean = false
  ): { result?: Record<string, any>; plannedState?: Record<string, any>; auditEntry?: AuditLogEntry } {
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

    // Preconditions
    if (action.preconditions && !action.preconditions(obj, params, this)) {
      throw new Error(`Precondition failed for action ${actionName}`);
    }

    // Parameter type validation
    for (const [pName, expectedType] of Object.entries(action.parameters)) {
      const val = params[pName];
      if (val === undefined) {
        throw new Error(`Missing parameter ${pName} for action ${actionName}`);
      }
      if (typeof val !== expectedType && expectedType !== 'address') {
        throw new Error(`Parameter ${pName} expected type ${expectedType}, got ${typeof val}`);
      }
    }

    const plannedState = action.execute(obj, params, this);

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
    const matchedLinks = this.links.filter(l => l.linkTypeName === linkTypeName && l.sourceId === startId);
    const results: Record<string, any>[] = [];
    for (const link of matchedLinks) {
      // Find which target type matches
      for (const [typeName, typeMap] of this.objects.entries()) {
        if (typeMap.has(link.targetId)) {
          results.push(typeMap.get(link.targetId)!);
        }
      }
    }
    return results;
  }

  /** Export all ontology data as a JSON-safe snapshot. */
  toSnapshot(): OntologySnapshot {
    const objects: OntologySnapshot['objects'] = {};
    for (const [typeName, typeMap] of this.objects) {
      objects[typeName] = Object.fromEntries([...typeMap].map(([id, o]) => [id, { ...o }]));
    }
    const schemaVersions: Record<string, number> = {};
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
      const pk = this.objectTypes.get(typeName)!.primaryKey;
      for (const [id, obj] of Object.entries(byId)) {
        if (String(obj[pk]) !== id) throw new Error(`Snapshot object key ${id} does not match primary key of ${typeName}`);
        scratch.putObject(typeName, obj);
      }
    }
    for (const l of snapshot.links ?? []) scratch.addLink(l.linkTypeName, l.sourceId, l.targetId);

    this.objects = scratch.objects;
    this.links = scratch.links;
    this.lineageEdges = (snapshot.lineageEdges ?? []).map(e => ({ ...e }));
    this.auditLog = (snapshot.auditLog ?? []).map(e => deepFreeze(JSON.parse(JSON.stringify(e))));
  }

  /** Atomically persist the snapshot to a JSON file (write temp + rename). */
  saveToFile(path: string): void {
    mkdirSync(dirname(path), { recursive: true });
    const tmp = `${path}.${process.pid}.tmp`;
    writeFileSync(tmp, JSON.stringify(this.toSnapshot(), null, 2) + '\n', { mode: 0o600 });
    renameSync(tmp, path);
  }

  /** Load and verify a snapshot previously written by saveToFile. */
  loadFromFile(path: string): void {
    this.loadSnapshot(JSON.parse(readFileSync(path, 'utf8')) as OntologySnapshot);
  }
}
