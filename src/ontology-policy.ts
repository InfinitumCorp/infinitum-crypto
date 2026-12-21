import { OntologyContext, OntologyAccessGuard, Principal, canonicalJson } from './ontology.js';
import { PropertyFilter, ObjectView, matchesFilter, validateFilter } from './ontology-query.js';

/**
 * Declarative RBAC/ABAC row- and column-level access policies for the ontology.
 *
 * Semantics:
 * - An object type with no policies is ungoverned (open), so earlier behaviour holds.
 * - Once a type has any policy it is default-deny: a row is visible only if at
 *   least one policy *grants* it, meaning the policy applies to one of the caller's roles
 *   ('*' = any caller), every rowFilter matches and every rowMatchAttributes
 *   property equals the caller's attribute (a missing attribute never matches).
 * - Columns: a column is visible on a row when at least one granting policy
 *   does not hide it. The primary key is never hidden.
 * - Filters, sorting and groupBy run on the redacted row, so hidden columns
 *   cannot be used as an oracle.
 * - Actions: a granting policy must list the action (or '*'). Changed columns
 *   must be writable under such a policy (not hidden by it), and the planned
 *   row must still be granted afterwards (no writing a row out of your scope).
 * - Metrics: a governed metric on a governed type must declare `inputs`, and
 *   none may be hidden by any policy that applies to the caller.
 */
export interface AccessPolicy {
  name: string;
  objectType: string;
  /** Roles the policy applies to; '*' applies to any caller. */
  roles: string[];
  /** Static row predicate (all must match). */
  rowFilters?: PropertyFilter[];
  /** ABAC: object property -> caller attribute name; row visible only when equal. */
  rowMatchAttributes?: Record<string, string>;
  /** Columns redacted from callers granted only by this policy. */
  hiddenColumns?: string[];
  /** Actions permitted on granted rows ('*' = every action on the type). Omit = read-only. */
  actions?: string[];
  description?: string;
}

export class PolicyDeniedError extends Error {
  constructor(message: string) {
    super(`Policy denied: ${message}`);
    this.name = 'PolicyDeniedError';
  }
}

const NAME_RE = /^[A-Za-z][A-Za-z0-9_.:-]{0,127}$/;

export class PolicyEngine implements OntologyAccessGuard {
  private policies = new Map<string, AccessPolicy>();

  constructor(private ctx: OntologyContext) {}

  /** Attach this engine to the context so executeAction enforces it. */
  install(): this {
    this.ctx.accessGuard = this;
    return this;
  }

  list(objectType?: string): AccessPolicy[] {
    return [...this.policies.values()].filter(p => !objectType || p.objectType === objectType);
  }

  register(policy: AccessPolicy): void {
    if (!policy || typeof policy.name !== 'string' || !NAME_RE.test(policy.name)) {
      throw new Error('Policy needs a name matching ' + NAME_RE);
    }
    if (this.policies.has(policy.name)) throw new Error(`Policy ${policy.name} already registered`);
    const typeDef = this.ctx.objectTypes.get(policy.objectType);
    if (!typeDef) throw new Error(`Policy ${policy.name}: object type ${policy.objectType} not registered`);
    if (!Array.isArray(policy.roles) || policy.roles.length === 0 || policy.roles.some(r => typeof r !== 'string' || !r)) {
      throw new Error(`Policy ${policy.name}: roles must be a non-empty array of role names`);
    }
    const props = typeDef.properties;
    const declared = (n: string) => Object.prototype.hasOwnProperty.call(props, n);
    for (const f of policy.rowFilters ?? []) {
      validateFilter(f);
      if (!declared(f.property)) throw new Error(`Policy ${policy.name}: row filter property ${f.property} not declared on ${policy.objectType}`);
    }
    for (const [prop, attr] of Object.entries(policy.rowMatchAttributes ?? {})) {
      if (!declared(prop)) throw new Error(`Policy ${policy.name}: row match property ${prop} not declared on ${policy.objectType}`);
      if (typeof attr !== 'string' || !attr) throw new Error(`Policy ${policy.name}: row match for ${prop} needs an attribute name`);
    }
    for (const c of policy.hiddenColumns ?? []) {
      if (!declared(c)) throw new Error(`Policy ${policy.name}: hidden column ${c} not declared on ${policy.objectType}`);
      if (c === typeDef.primaryKey) throw new Error(`Policy ${policy.name}: primary key ${c} cannot be hidden`);
    }
    for (const a of policy.actions ?? []) {
      if (a === '*') continue;
      const def = this.ctx.actionDefinitions.get(a);
      if (!def) throw new Error(`Policy ${policy.name}: action ${a} not registered`);
      if (def.targetObjectType !== policy.objectType) {
        throw new Error(`Policy ${policy.name}: action ${a} targets ${def.targetObjectType}, not ${policy.objectType}`);
      }
    }
    this.policies.set(policy.name, Object.freeze(JSON.parse(JSON.stringify(policy))) as AccessPolicy);
  }

  governs(typeName: string): boolean {
    for (const p of this.policies.values()) if (p.objectType === typeName) return true;
    return false;
  }

  /** Policies on typeName that apply to the caller's roles (row predicates not yet checked). */
  applicable(user: Principal, typeName: string): AccessPolicy[] {
    const roles = new Set(user?.roles ?? []);
    return this.list(typeName).filter(p => p.roles.includes('*') || p.roles.some(r => roles.has(r)));
  }

  private grantsRow(p: AccessPolicy, user: Principal, obj: Record<string, any>): boolean {
    if (!(p.rowFilters ?? []).every(f => matchesFilter(obj, f))) return false;
    for (const [prop, attr] of Object.entries(p.rowMatchAttributes ?? {})) {
      const want = user?.attributes?.[attr];
      if (want === undefined || want === null || obj[prop] !== want) return false;
    }
    return true;
  }

  /** Policies granting this row to the caller. */
  granting(user: Principal, typeName: string, obj: Record<string, any>): AccessPolicy[] {
    return this.applicable(user, typeName).filter(p => this.grantsRow(p, user, obj));
  }

  /** Redacted copy of obj for the caller, or null when the row is not visible. */
  view(user: Principal, typeName: string, obj: Record<string, any>): Record<string, any> | null {
    if (!this.governs(typeName)) return { ...obj };
    const grants = this.granting(user, typeName, obj);
    if (grants.length === 0) return null;
    const kept = Object.entries(obj).filter(([k]) => grants.some(p => !(p.hiddenColumns ?? []).includes(k)));
    // fromEntries defines own properties, so a "__proto__" key is copied rather than hitting the prototype setter.
    return Object.fromEntries(kept);
  }

  /** ObjectView for the query engine bound to one caller. */
  viewFor(user: Principal): ObjectView {
    return (typeName, obj) => this.view(user, typeName, obj);
  }

  /** Columns hidden by any policy that applies to the caller on this type. */
  restrictedColumns(user: Principal, typeName: string): Set<string> {
    const out = new Set<string>();
    for (const p of this.applicable(user, typeName)) for (const c of p.hiddenColumns ?? []) out.add(c);
    return out;
  }

  authorizeAction(user: Principal, actionName: string, typeName: string, obj: Record<string, any>): void {
    if (!this.governs(typeName)) return;
    const grants = this.granting(user, typeName, obj);
    if (grants.length === 0) throw new PolicyDeniedError(`row ${typeName} is not visible to roles [${(user?.roles ?? []).join(', ')}]`);
    if (!grants.some(p => (p.actions ?? []).some(a => a === '*' || a === actionName))) {
      throw new PolicyDeniedError(`action ${actionName} is not granted on ${typeName} to roles [${(user?.roles ?? []).join(', ')}]`);
    }
  }

  authorizeWrite(user: Principal, actionName: string, typeName: string, before: Record<string, any>, after: Record<string, any>): void {
    if (!this.governs(typeName)) return;
    const allows = (p: AccessPolicy) => (p.actions ?? []).some(a => a === '*' || a === actionName);
    const writers = this.granting(user, typeName, before).filter(allows);
    const changed = [...new Set([...Object.keys(before), ...Object.keys(after)])]
      .filter(k => canonicalJson(before[k] ?? null) !== canonicalJson(after[k] ?? null));
    for (const col of changed) {
      if (!writers.some(p => !(p.hiddenColumns ?? []).includes(col))) {
        throw new PolicyDeniedError(`column ${typeName}.${col} is not writable by action ${actionName}`);
      }
    }
    if (!this.granting(user, typeName, after).some(allows)) {
      throw new PolicyDeniedError(`action ${actionName} would move the ${typeName} row outside the caller's policy scope`);
    }
  }

  /** A governed metric may only run if its declared inputs are visible to the caller. */
  authorizeMetric(user: Principal, metricName: string): void {
    const metric = this.ctx.metricDefinitions.get(metricName);
    if (!metric) throw new Error(`Metric ${metricName} not registered`);
    const type = metric.targetObjectType;
    if (!this.governs(type)) return;
    if (this.applicable(user, type).length === 0) {
      throw new PolicyDeniedError(`no policy on ${type} applies to roles [${(user?.roles ?? []).join(', ')}]`);
    }
    const restricted = this.restrictedColumns(user, type);
    if (restricted.size === 0) return;
    if (!metric.inputs) throw new PolicyDeniedError(`metric ${metricName} declares no inputs and ${type} has hidden columns for this caller`);
    const leaked = metric.inputs.filter(c => restricted.has(c));
    if (leaked.length) throw new PolicyDeniedError(`metric ${metricName} reads hidden column(s) ${leaked.join(', ')}`);
  }
}
