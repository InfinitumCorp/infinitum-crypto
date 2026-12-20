import { OntologyContext } from './ontology.js';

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
        default:
          return { success: false, error: `Unknown tool: ${req.tool}` };
      }
    } catch (err: any) {
      return { success: false, error: err.message };
    }
  }
}
