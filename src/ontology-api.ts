import { OntologyContext } from './ontology.js';
import { queryObjects, neighbours, findPaths, reachable, aggregateMetric } from './ontology-query.js';

export interface AgentToolRequest {
  tool: string;
  arguments: Record<string, any>;
  user?: { roles: string[] };
}

export interface AgentToolResponse {
  success: boolean;
  data?: any;
  error?: string;
  auditEntry?: any;
}

export class OntologyApiServer {
  constructor(public context: OntologyContext) {}

  handleToolCall(req: AgentToolRequest): AgentToolResponse {
    try {
      const user = req.user || { roles: ['agent'] };
      switch (req.tool) {
        case 'ontology_get_object': {
          const { typeName, id } = req.arguments;
          const obj = this.context.getObject(typeName, id);
          return { success: true, data: obj || null };
        }
        case 'ontology_search_objects': {
          const { typeName, propertyName, value } = req.arguments;
          const results = this.context.searchObjects(typeName, obj => obj[propertyName] === value);
          return { success: true, data: results };
        }
        case 'ontology_traverse': {
          const { startId, linkTypeName } = req.arguments;
          const targets = this.context.traverse(startId, linkTypeName);
          return { success: true, data: targets };
        }
        case 'ontology_compute_metric': {
          const { metricName, objectId } = req.arguments;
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
          return { success: true, data: queryObjects(this.context, typeName, { filters, sortBy, sortDir, limit, offset }) };
        }
        case 'ontology_neighbours': {
          const { type, id, direction, linkTypes } = req.arguments;
          return { success: true, data: neighbours(this.context, { type, id }, { direction, linkTypes }) };
        }
        case 'ontology_reachable': {
          const { type, id, maxDepth, direction, linkTypes } = req.arguments;
          return { success: true, data: reachable(this.context, { type, id }, maxDepth ?? 2, { direction, linkTypes }) };
        }
        case 'ontology_find_paths': {
          const { from, to, maxDepth, direction, linkTypes, maxPaths } = req.arguments;
          if (!from || !to) throw new Error('from and to node refs are required');
          return { success: true, data: findPaths(this.context, from, to, maxDepth ?? 3, { direction, linkTypes, maxPaths }) };
        }
        case 'ontology_aggregate_metric': {
          const { metricName, groupBy, fn, filters } = req.arguments;
          return { success: true, data: aggregateMetric(this.context, metricName, { groupBy, fn, filters }) };
        }
        default:
          return { success: false, error: `Unknown tool: ${req.tool}` };
      }
    } catch (err: any) {
      return { success: false, error: err.message };
    }
  }
}
