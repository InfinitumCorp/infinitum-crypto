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
    const previousHash = this.auditLog.length > 0 ? this.auditLog[this.auditLog.length - 1].currentHash : '0'.repeat(64);
    const entryPayload = { actionName, targetId, params, user, timestamp: Date.now() };
    const currentHash = Buffer.from(JSON.stringify(entryPayload) + previousHash).toString('hex'); // simple hash chain representation

    const auditEntry: AuditLogEntry = {
      id: `audit-${this.auditLog.length + 1}`,
      timestamp: Date.now(),
      actionName,
      targetId,
      user: user.roles.join(','),
      previousHash,
      currentHash,
      payload: entryPayload
    };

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
}
