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

export class OntologyApiServer {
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
