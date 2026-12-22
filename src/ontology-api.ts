import { OntologyContext } from './ontology.js';
import { PolicyEngine } from './ontology-policy.js';
import { queryObjects, neighbours, findPaths, reachable, aggregateMetric } from './ontology-query.js';

export interface AgentToolRequest {
  tool: string;
  arguments: Record<string, any>;
  user?: { roles: string[]; attributes?: Record<string, string | number | boolean> };
}

export interface AgentToolResponse {
  success: boolean;
  data?: any;
  error?: string;
  auditEntry?: any;
}

export interface ToolDescriptor {
  name: string;
  description: string;
  inputSchema: { type: 'object'; properties: Record<string, any>; required: string[] };
}

const STR = { type: 'string' };
const NUM = { type: 'number' };
const REF = { type: 'object', properties: { type: STR, id: STR }, required: ['type', 'id'] };
const DIR = { type: 'string', enum: ['out', 'in', 'both'] };
const tool = (name: string, description: string, properties: Record<string, any>, required: string[]): ToolDescriptor => ({
  name, description, inputSchema: { type: 'object', properties, required }
});

/** MCP-style descriptors for every tool handled by OntologyApiServer.handleToolCall. */
export const ONTOLOGY_TOOLS: ToolDescriptor[] = [
  tool('ontology_get_object', 'Fetch one object by type and primary key (policy-redacted).', { typeName: STR, id: STR }, ['typeName', 'id']),
  tool('ontology_search_objects', 'Exact-match search on one property of an object type.', { typeName: STR, propertyName: STR, value: {} }, ['typeName', 'propertyName', 'value']),
  tool('ontology_traverse', 'Follow one link type from a start object id.', { startId: STR, linkTypeName: STR }, ['startId', 'linkTypeName']),
  tool('ontology_compute_metric', 'Compute a governed metric for one object.', { metricName: STR, objectId: STR }, ['metricName', 'objectId']),
  tool('ontology_execute_action', 'Run a governed action; set dryRun to plan without committing.', { actionName: STR, targetId: STR, params: { type: 'object' }, dryRun: { type: 'boolean' } }, ['actionName', 'targetId']),
  tool('ontology_get_impact', 'List objects downstream of an upstream node.', { upstreamId: STR }, ['upstreamId']),
  tool('ontology_field_impact', 'Field-level downstream impact with a consumer/agent summary.', { id: STR, field: STR, maxDepth: NUM }, ['id']),
  tool('ontology_upstream', 'Field-level upstream provenance.', { id: STR, field: STR, maxDepth: NUM }, ['id']),
  tool('ontology_query_objects', 'Filtered, sorted, paged object query.', { typeName: STR, filters: { type: 'array' }, sortBy: STR, sortDir: { type: 'string', enum: ['asc', 'desc'] }, limit: NUM, offset: NUM }, ['typeName']),
  tool('ontology_neighbours', 'Direct neighbours of an object.', { type: STR, id: STR, direction: DIR, linkTypes: { type: 'array', items: STR } }, ['type', 'id']),
  tool('ontology_reachable', 'Objects reachable within maxDepth hops.', { type: STR, id: STR, maxDepth: NUM, direction: DIR, linkTypes: { type: 'array', items: STR } }, ['type', 'id']),
  tool('ontology_find_paths', 'Multi-hop paths between two objects with a depth limit.', { from: REF, to: REF, maxDepth: NUM, direction: DIR, linkTypes: { type: 'array', items: STR }, maxPaths: NUM }, ['from', 'to']),
  tool('ontology_aggregate_metric', 'Group-by aggregation of a governed metric.', { metricName: STR, groupBy: STR, fn: { type: 'string', enum: ['sum', 'avg', 'min', 'max', 'count'] }, filters: { type: 'array' } }, ['metricName']),
  tool('ontology_list_policies', 'List registered access policies, optionally for one object type.', { objectType: STR }, [])
];

export class OntologyApiServer {
  /** MCP-style tool descriptors (name, description, JSON-schema input). */
  listTools(): ToolDescriptor[] {
    return ONTOLOGY_TOOLS.map(t => JSON.parse(JSON.stringify(t)));
  }

  /**
   * policies: optional row/column policy engine. When omitted, a PolicyEngine
   * installed on the context (context.accessGuard) is used. Read tools return
   * only rows the caller may see, with hidden columns redacted; metrics are
   * authorized against their declared inputs; actions are enforced in the core.
   */
  constructor(public context: OntologyContext, public policies?: PolicyEngine) {}

  private engine(): PolicyEngine | undefined {
    if (this.policies) return this.policies;
    return this.context.accessGuard instanceof PolicyEngine ? this.context.accessGuard : undefined;
  }

  handleToolCall(req: AgentToolRequest): AgentToolResponse {
    try {
      const user = req.user || { roles: ['agent'] };
      const desc = ONTOLOGY_TOOLS.find(t => t.name === req.tool);
      if (desc) {
        for (const r of desc.inputSchema.required) {
          if (req.arguments?.[r] === undefined || req.arguments[r] === null) {
            return { success: false, error: `Missing required argument '${r}' for ${req.tool}` };
          }
        }
        for (const [k, spec] of Object.entries(desc.inputSchema.properties)) {
          const v = req.arguments?.[k];
          if (v === undefined || v === null) continue;
          const t = (spec as any).type;
          const bad = (t === 'string' && typeof v !== 'string') || (t === 'number' && (typeof v !== 'number' || !Number.isFinite(v))) ||
            (t === 'boolean' && typeof v !== 'boolean') || (t === 'array' && !Array.isArray(v)) ||
            (t === 'object' && (typeof v !== 'object' || Array.isArray(v)));
          if (bad) return { success: false, error: `Argument '${k}' for ${req.tool} must be of type ${t}` };
          const en = (spec as any).enum as any[] | undefined;
          if (en && !en.includes(v)) return { success: false, error: `Argument '${k}' for ${req.tool} must be one of: ${en.join(', ')}` };
          const it = (spec as any).items?.type;
          if (t === 'array' && it === 'string' && (v as any[]).some(x => typeof x !== 'string')) {
            return { success: false, error: `Argument '${k}' for ${req.tool} must be an array of string` };
          }
        }
      }
      const engine = this.engine();
      const view = engine?.viewFor(user);
      const see = (typeName: string, obj: Record<string, any> | undefined) => (obj ? (view ? view(typeName, obj) : obj) : null);
      switch (req.tool) {
        case 'ontology_get_object': {
          const { typeName, id } = req.arguments;
          return { success: true, data: see(typeName, this.context.getObject(typeName, id)) };
        }
        case 'ontology_search_objects': {
          const { typeName, propertyName, value } = req.arguments;
          const results = this.context.searchObjects(typeName, () => true)
            .map(obj => see(typeName, obj))
            .filter((obj): obj is Record<string, any> => !!obj && Object.prototype.hasOwnProperty.call(obj, propertyName) && obj[propertyName] === value);
          return { success: true, data: results };
        }
        case 'ontology_traverse': {
          const { startId, linkTypeName } = req.arguments;
          const def = this.context.linkTypes.get(linkTypeName);
          if (def && view && !see(def.sourceType, this.context.getObject(def.sourceType, String(startId)))) {
            return { success: true, data: [] };
          }
          const targets = this.context.traverse(startId, linkTypeName)
            .map(obj => (def ? see(def.targetType, obj) : obj))
            .filter(Boolean);
          return { success: true, data: targets };
        }
        case 'ontology_compute_metric': {
          const { metricName, objectId } = req.arguments;
          if (engine) {
            engine.authorizeMetric(user, metricName);
            const m = this.context.metricDefinitions.get(metricName)!;
            if (!see(m.targetObjectType, this.context.getObject(m.targetObjectType, String(objectId)))) {
              throw new Error(`Object ${objectId} of type ${m.targetObjectType} not found`);
            }
          }
          const val = this.context.computeMetric(metricName, objectId);
          return { success: true, data: { metricName, objectId, value: val } };
        }
        case 'ontology_execute_action': {
          const { actionName, targetId, params, dryRun } = req.arguments;
          const res = this.context.executeAction(actionName, targetId, params || {}, user, !!dryRun);
          return { success: true, data: res.result || res.plannedState, auditEntry: res.auditEntry };
        }
        case 'ontology_get_impact': {
          const { upstreamId } = req.arguments;
          const impact = this.context.getImpact(upstreamId);
          return { success: true, data: impact };
        }
        case 'ontology_field_impact': {
          const { id, field, maxDepth } = req.arguments;
          return {
            success: true,
            data: { hops: this.context.getFieldImpact(id, field, maxDepth ?? 32), summary: this.context.impactSummary(id, field) }
          };
        }
        case 'ontology_upstream': {
          const { id, field, maxDepth } = req.arguments;
          return { success: true, data: this.context.getUpstream(id, field, maxDepth ?? 32) };
        }
        case 'ontology_query_objects': {
          const { typeName, filters, sortBy, sortDir, limit, offset } = req.arguments;
          return { success: true, data: queryObjects(this.context, typeName, { filters, sortBy, sortDir, limit, offset, view }) };
        }
        case 'ontology_neighbours': {
          const { type, id, direction, linkTypes } = req.arguments;
          return { success: true, data: neighbours(this.context, { type, id }, { direction, linkTypes, view }) };
        }
        case 'ontology_reachable': {
          const { type, id, maxDepth, direction, linkTypes } = req.arguments;
          return { success: true, data: reachable(this.context, { type, id }, maxDepth ?? 2, { direction, linkTypes, view }) };
        }
        case 'ontology_find_paths': {
          const { from, to, maxDepth, direction, linkTypes, maxPaths } = req.arguments;
          if (!from || !to) throw new Error('from and to node refs are required');
          return { success: true, data: findPaths(this.context, from, to, maxDepth ?? 3, { direction, linkTypes, maxPaths, view }) };
        }
        case 'ontology_aggregate_metric': {
          const { metricName, groupBy, fn, filters } = req.arguments;
          engine?.authorizeMetric(user, metricName);
          return { success: true, data: aggregateMetric(this.context, metricName, { groupBy, fn, filters, view }) };
        }
        case 'ontology_list_policies': {
          const { objectType } = req.arguments ?? {};
          return { success: true, data: engine ? engine.list(objectType) : [] };
        }
        default:
          return { success: false, error: `Unknown tool: ${req.tool}` };
      }
    } catch (err: any) {
      return { success: false, error: err.message };
    }
  }
}
