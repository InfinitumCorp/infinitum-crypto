import { createServer, IncomingMessage, ServerResponse, Server } from 'node:http';
import { OntologyApiServer } from './ontology-api.js';

const MAX_BODY = 256 * 1024;

function send(res: ServerResponse, status: number, body: unknown): void {
  const text = JSON.stringify(body);
  res.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff', 'content-length': Buffer.byteLength(text) });
  res.end(text);
}

/**
 * HTTP surface: GET /ontology/tools lists tool descriptors; POST /ontology/call
 * with {tool, arguments, user?} runs a tool. `authenticate` maps the request to a
 * trusted user; a body-supplied `user` is ignored so callers cannot self-elevate.
 */
export function createOntologyHttpHandler(
  api: OntologyApiServer,
  authenticate: (req: IncomingMessage) => { roles: string[]; attributes?: Record<string, string | number | boolean> } | null
) {
  return (req: IncomingMessage, res: ServerResponse): void => {
    const path = (req.url || '').split('?')[0];
    let user: ReturnType<typeof authenticate>;
    try { user = authenticate(req); } catch { return send(res, 401, { success: false, error: 'unauthenticated' }); }
    if (!user || !Array.isArray(user.roles) || !user.roles.every(r => typeof r === 'string')) return send(res, 401, { success: false, error: 'unauthenticated' });
    if (user.attributes !== undefined && (user.attributes === null || typeof user.attributes !== 'object' || Array.isArray(user.attributes) || !Object.values(user.attributes).every(v => ['string', 'number', 'boolean'].includes(typeof v)))) return send(res, 401, { success: false, error: 'unauthenticated' });
    if (req.method === 'GET' && path === '/ontology/tools') return send(res, 200, { success: true, data: api.listTools() });
    if (req.method !== 'POST' || path !== '/ontology/call') return send(res, 404, { success: false, error: 'not found' });
    let size = 0;
    const chunks: Buffer[] = [];
    let aborted = false;
    req.on('data', (c: Buffer) => {
      size += c.length;
      if (size > MAX_BODY) { aborted = true; send(res, 413, { success: false, error: 'body too large' }); req.destroy(); return; }
      chunks.push(c);
    });
    req.on('error', () => { aborted = true; if (!res.headersSent) send(res, 400, { success: false, error: 'request stream error' }); });
    req.on('aborted', () => { aborted = true; });
    req.on('end', () => {
      if (aborted) return;
      let parsed: any;
      try { parsed = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { return send(res, 400, { success: false, error: 'invalid json' }); }
      if (!parsed || typeof parsed.tool !== 'string') return send(res, 400, { success: false, error: 'tool required' });
      if (parsed.arguments !== undefined && (parsed.arguments === null || typeof parsed.arguments !== 'object' || Array.isArray(parsed.arguments))) return send(res, 400, { success: false, error: 'arguments must be an object' });
      let out: ReturnType<typeof api.handleToolCall>;
      try { out = api.handleToolCall({ tool: parsed.tool, arguments: parsed.arguments ?? {}, user }); } catch { return send(res, 500, { success: false, error: 'internal error' }); }
      send(res, out.success ? 200 : 400, out);
    });
  };
}

export function createOntologyHttpServer(api: OntologyApiServer, authenticate: Parameters<typeof createOntologyHttpHandler>[1]): Server {
  return createServer(createOntologyHttpHandler(api, authenticate));
}
