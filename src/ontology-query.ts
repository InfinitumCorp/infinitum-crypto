import { OntologyContext } from './ontology.js';

/**
 * Ontology query engine: declarative (JSON-safe) filtered search, link
 * neighbours, depth-limited multi-hop path finding and group-by aggregation
 * over governed metrics. Runs directly against an OntologyContext's stored
 * objects and links; no mock data.
 */

export type FilterOp = 'eq' | 'neq' | 'gt' | 'gte' | 'lt' | 'lte' | 'in' | 'contains' | 'prefix' | 'exists';

export interface PropertyFilter {
  property: string;
  op: FilterOp;
  value?: unknown;
}

/**
 * Access view: given an object of a type, return the copy the caller may see
 * (columns redacted) or null when the row is invisible. Supplied by the policy
 * layer (ontology-policy.ts); never taken from JSON input.
 */
export type ObjectView = (typeName: string, obj: Record<string, any>) => Record<string, any> | null;

export interface TraversalOptions {
  direction?: Direction;
  linkTypes?: string[];
  view?: ObjectView;
}

export interface QueryOptions {
  filters?: PropertyFilter[];
  view?: ObjectView;
  sortBy?: string;
  sortDir?: 'asc' | 'desc';
  limit?: number;
  offset?: number;
}

export interface QueryResult {
  total: number;
  items: Record<string, any>[];
}

export const FILTER_OPS: readonly FilterOp[] = ['eq', 'neq', 'gt', 'gte', 'lt', 'lte', 'in', 'contains', 'prefix', 'exists'];
export const MAX_QUERY_LIMIT = 1000;
export const MAX_TRAVERSAL_DEPTH = 6;
export const MAX_PATHS = 100;

export interface NodeRef {
  type: string;
  id: string;
}

export interface PathStep {
  linkTypeName: string;
  direction: 'out' | 'in';
  node: NodeRef;
}

export interface OntologyPath {
  start: NodeRef;
  steps: PathStep[];
}

export type Direction = 'out' | 'in' | 'both';

export interface Neighbour {
  linkTypeName: string;
  direction: 'out' | 'in';
  node: NodeRef;
  object: Record<string, any>;
}

export type AggregateFn = 'sum' | 'avg' | 'min' | 'max' | 'count';
export const AGGREGATE_FNS: readonly AggregateFn[] = ['sum', 'avg', 'min', 'max', 'count'];

export interface AggregateOptions {
  groupBy?: string;
  fn?: AggregateFn;
  filters?: PropertyFilter[];
  view?: ObjectView;
}

export interface AggregateGroup {
  key: string | null;
  count: number;
  value: number;
}

function cmp(a: unknown, b: unknown): number {
  if (typeof a === 'number' && typeof b === 'number') return a - b;
  const sa = String(a);
  const sb = String(b);
  return sa < sb ? -1 : sa > sb ? 1 : 0;
}

export function validateFilter(f: PropertyFilter): void {
  if (!f || typeof f.property !== 'string' || !f.property) throw new Error('Filter needs a property name');
  if (!FILTER_OPS.includes(f.op)) throw new Error(`Unknown filter op: ${String(f.op)}`);
  if (f.op === 'in' && !Array.isArray(f.value)) throw new Error(`Filter ${f.property}: 'in' needs an array value`);
  if ((f.op === 'contains' || f.op === 'prefix') && typeof f.value !== 'string') {
    throw new Error(`Filter ${f.property}: '${f.op}' needs a string value`);
  }
  if (['gt', 'gte', 'lt', 'lte'].includes(f.op) && typeof f.value !== 'number' && typeof f.value !== 'string') {
    throw new Error(`Filter ${f.property}: '${f.op}' needs a number or string value`);
  }
}

/** Own-property read: inherited Object.prototype names (constructor, toString...) are treated as absent. */
function own(o: Record<string, any>, k: string): any {
  return Object.prototype.hasOwnProperty.call(o, k) ? o[k] : undefined;
}

export function matchesFilter(obj: Record<string, any>, f: PropertyFilter): boolean {
  const v = Object.prototype.hasOwnProperty.call(obj, f.property) ? obj[f.property] : undefined;
  switch (f.op) {
    case 'exists': return (v !== undefined && v !== null) === (f.value === undefined ? true : !!f.value);
    case 'eq': return v === f.value;
    case 'neq': return v !== f.value;
    case 'in': return (f.value as unknown[]).includes(v);
    case 'contains': return typeof v === 'string' && v.toLowerCase().includes(String(f.value).toLowerCase());
    case 'prefix': return typeof v === 'string' && v.startsWith(String(f.value));
    case 'gt': case 'gte': case 'lt': case 'lte': {
      if (v === undefined || v === null || typeof v !== typeof f.value) return false;
      const c = cmp(v, f.value);
      return f.op === 'gt' ? c > 0 : f.op === 'gte' ? c >= 0 : f.op === 'lt' ? c < 0 : c <= 0;
    }
  }
}

function requireType(ctx: OntologyContext, typeName: string): void {
  if (!ctx.objectTypes.has(typeName)) throw new Error(`Object type ${typeName} not registered`);
}

/** Filtered, sorted, paginated object search. Results are copies. */
export function queryObjects(ctx: OntologyContext, typeName: string, opts: QueryOptions = {}): QueryResult {
  requireType(ctx, typeName);
  const filters = opts.filters ?? [];
  if (!Array.isArray(filters)) throw new Error('filters must be an array');
  filters.forEach(validateFilter);
  const limit = opts.limit ?? 100;
  const offset = opts.offset ?? 0;
  if (!Number.isInteger(limit) || limit < 0 || limit > MAX_QUERY_LIMIT) throw new Error(`limit must be an integer 0..${MAX_QUERY_LIMIT}`);
  if (!Number.isInteger(offset) || offset < 0) throw new Error('offset must be a non-negative integer');

  const pk = ctx.objectTypes.get(typeName)!.primaryKey;
  // Filters and sorting run on the caller's view, so redacted columns can neither match nor order rows.
  const view = opts.view;
  const all = [...(ctx.objects.get(typeName)?.values() ?? [])]
    .map(o => (view ? view(typeName, o) : o))
    .filter((o): o is Record<string, any> => !!o && filters.every(f => matchesFilter(o, f)));
  const sortBy = opts.sortBy ?? pk;
  const dir = opts.sortDir === 'desc' ? -1 : 1;
  all.sort((a, b) => {
    const av = own(a, sortBy);
    const bv = own(b, sortBy);
    if (av === undefined && bv === undefined) return cmp(a[pk], b[pk]);
    if (av === undefined) return 1;
    if (bv === undefined) return -1;
    return dir * cmp(av, bv) || cmp(a[pk], b[pk]);
  });
  return { total: all.length, items: all.slice(offset, offset + limit).map(o => ({ ...o })) };
}

/** Direct neighbours of a typed node across links (outgoing, incoming or both). */
export function neighbours(
  ctx: OntologyContext,
  node: NodeRef,
  opts: TraversalOptions = {}
): Neighbour[] {
  requireType(ctx, node.type);
  const view = opts.view;
  const see = (type: string, obj: Record<string, any> | undefined) => (obj ? (view ? view(type, obj) : { ...obj }) : null);
  if (view && !see(node.type, ctx.getObject(node.type, String(node.id)))) {
    throw new Error(`Object ${node.type} ${String(node.id)} not found`);
  }
  const dir = opts.direction ?? 'both';
  const allowed = opts.linkTypes ? new Set(opts.linkTypes) : undefined;
  const id = String(node.id);
  const out: Neighbour[] = [];
  for (const link of ctx.links) {
    if (allowed && !allowed.has(link.linkTypeName)) continue;
    const def = ctx.linkTypes.get(link.linkTypeName);
    if (!def) continue;
    if ((dir === 'out' || dir === 'both') && def.sourceType === node.type && link.sourceId === id) {
      const obj = see(def.targetType, ctx.getObject(def.targetType, link.targetId));
      if (obj) out.push({ linkTypeName: link.linkTypeName, direction: 'out', node: { type: def.targetType, id: link.targetId }, object: obj });
    }
    if ((dir === 'in' || dir === 'both') && def.targetType === node.type && link.targetId === id) {
      const obj = see(def.sourceType, ctx.getObject(def.sourceType, link.sourceId));
      if (obj) out.push({ linkTypeName: link.linkTypeName, direction: 'in', node: { type: def.sourceType, id: link.sourceId }, object: obj });
    }
  }
  return out;
}

function visible(ctx: OntologyContext, n: NodeRef, view?: ObjectView): boolean {
  const obj = ctx.getObject(n.type, n.id);
  return !!obj && (!view || !!view(n.type, obj));
}

const key = (n: NodeRef) => `${n.type}\u0000${n.id}`;

function checkDepth(maxDepth: number): void {
  if (!Number.isInteger(maxDepth) || maxDepth < 1 || maxDepth > MAX_TRAVERSAL_DEPTH) {
    throw new Error(`maxDepth must be an integer 1..${MAX_TRAVERSAL_DEPTH}`);
  }
}

/** All nodes reachable within maxDepth hops, with their hop distance (BFS, cycle-safe). */
export function reachable(
  ctx: OntologyContext,
  start: NodeRef,
  maxDepth: number,
  opts: TraversalOptions = {}
): Array<{ node: NodeRef; depth: number }> {
  checkDepth(maxDepth);
  const startRef = { type: start.type, id: String(start.id) };
  if (!visible(ctx, startRef, opts.view)) throw new Error(`Start ${startRef.type} ${startRef.id} not found`);
  const seen = new Set([key(startRef)]);
  const result: Array<{ node: NodeRef; depth: number }> = [];
  let frontier = [startRef];
  for (let depth = 1; depth <= maxDepth && frontier.length; depth++) {
    const next: NodeRef[] = [];
    for (const n of frontier) {
      for (const nb of neighbours(ctx, n, opts)) {
        const k = key(nb.node);
        if (seen.has(k)) continue;
        seen.add(k);
        result.push({ node: nb.node, depth });
        next.push(nb.node);
      }
    }
    frontier = next;
  }
  return result;
}

/**
 * Simple (no repeated node) paths from start to target of at most maxDepth hops,
 * shortest first, capped at maxPaths.
 */
export function findPaths(
  ctx: OntologyContext,
  start: NodeRef,
  target: NodeRef,
  maxDepth: number,
  opts: TraversalOptions & { maxPaths?: number } = {}
): OntologyPath[] {
  checkDepth(maxDepth);
  const maxPaths = opts.maxPaths ?? MAX_PATHS;
  if (!Number.isInteger(maxPaths) || maxPaths < 1 || maxPaths > MAX_PATHS) throw new Error(`maxPaths must be an integer 1..${MAX_PATHS}`);
  const s = { type: start.type, id: String(start.id) };
  const t = { type: target.type, id: String(target.id) };
  if (!visible(ctx, s, opts.view)) throw new Error(`Start ${s.type} ${s.id} not found`);
  if (!visible(ctx, t, opts.view)) throw new Error(`Target ${t.type} ${t.id} not found`);
  const targetKey = key(t);
  const found: OntologyPath[] = [];
  // BFS over partial paths so results come out shortest first.
  let layer: Array<{ steps: PathStep[]; visited: Set<string>; at: NodeRef }> = [{ steps: [], visited: new Set([key(s)]), at: s }];
  for (let depth = 1; depth <= maxDepth && layer.length && found.length < maxPaths; depth++) {
    const next: typeof layer = [];
    for (const p of layer) {
      for (const nb of neighbours(ctx, p.at, opts)) {
        const k = key(nb.node);
        if (p.visited.has(k)) continue;
        const steps = [...p.steps, { linkTypeName: nb.linkTypeName, direction: nb.direction, node: nb.node }];
        if (k === targetKey) {
          found.push({ start: s, steps });
          if (found.length >= maxPaths) break;
          continue;
        }
        next.push({ steps, visited: new Set([...p.visited, k]), at: nb.node });
      }
      if (found.length >= maxPaths) break;
    }
    layer = next;
  }
  return found;
}

/**
 * Group-by aggregation over a governed metric: each object of the metric's
 * type (after filters) is evaluated with the metric's single canonical
 * computation, then grouped by a property and reduced with fn.
 */
export function aggregateMetric(ctx: OntologyContext, metricName: string, opts: AggregateOptions = {}): AggregateGroup[] {
  const metric = ctx.metricDefinitions.get(metricName);
  if (!metric) throw new Error(`Metric ${metricName} not registered`);
  const fn = opts.fn ?? 'sum';
  if (!AGGREGATE_FNS.includes(fn)) throw new Error(`Unknown aggregate fn: ${String(fn)}`);
  requireType(ctx, metric.targetObjectType);
  const filters = opts.filters ?? [];
  if (!Array.isArray(filters)) throw new Error('filters must be an array');
  filters.forEach(validateFilter);
  // Aggregate over every matching object (no pagination cap).
  // With a view, only visible rows count; filters and groupBy see the redacted row,
  // while the canonical computation reads the stored object (the policy layer
  // authorizes the metric's declared inputs before calling this).
  const type = metric.targetObjectType;
  const items: Array<{ full: Record<string, any>; seen: Record<string, any> }> = [];
  for (const full of ctx.objects.get(type)?.values() ?? []) {
    const seen = opts.view ? opts.view(type, full) : full;
    if (seen && filters.every(f => matchesFilter(seen, f))) items.push({ full, seen });
  }
  const groups = new Map<string | null, number[]>();
  for (const { full, seen: obj } of items) {
    const raw = metric.computation(full, ctx);
    const value = typeof raw === 'number' ? raw : Number(raw);
    if (fn !== 'count' && !Number.isFinite(value)) {
      throw new Error(`Metric ${metricName} returned non-numeric value for aggregation`);
    }
    const gv = opts.groupBy ? own(obj, opts.groupBy) : undefined;
    const g = gv === undefined || gv === null ? null : String(gv);
    if (!groups.has(g)) groups.set(g, []);
    groups.get(g)!.push(value);
  }
  const out: AggregateGroup[] = [];
  for (const [g, vals] of groups) {
    let value: number;
    switch (fn) {
      case 'count': value = vals.length; break;
      case 'sum': value = vals.reduce((a, b) => a + b, 0); break;
      case 'avg': value = vals.reduce((a, b) => a + b, 0) / vals.length; break;
      case 'min': value = Math.min(...vals); break;
      case 'max': value = Math.max(...vals); break;
    }
    out.push({ key: g, count: vals.length, value });
  }
  out.sort((a, b) => (a.key === null ? 1 : b.key === null ? -1 : cmp(a.key, b.key)));
  return out;
}
