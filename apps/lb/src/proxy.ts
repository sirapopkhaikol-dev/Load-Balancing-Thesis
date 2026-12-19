import {
  Agent, createServer, request, type IncomingHttpHeaders, type IncomingMessage, type ServerResponse,
} from 'node:http';
import type { AddressInfo } from 'node:net';
import { createHistogram, performance } from 'node:perf_hooks';
import { parseTask } from '#shared/tasks.ts';
import type { Policy, RequestInfo, ServerView } from './policy.ts';

export interface Target {
  id: string;
  address: string;
  port: number;
  workers: number;
  speed: number;
}

export interface LbOptions {
  bind: string;
  port: number;
  targets: Target[];
  policy: Policy;
  /** รอคำตอบจาก backend ได้นานสุดเท่านี้ เกินแล้วตอบ 504 */
  timeoutMs?: number;
  commit?: string;
}

export interface LoadBalancer {
  port: number;
  metrics: () => LbMetrics;
  close: () => Promise<void>;
}

export interface LbMetrics {
  pid: number;
  policy: string;
  commit: string;
  requests: number;
  decisionUs: { p50: number; p99: number; max: number };
  /** สัดส่วนเวลาที่ event loop ไม่ว่าง ถ้าเข้าใกล้ 1 แปลว่าตัว LB เองเป็นคอขวด */
  eventLoopUtilization: number;
  servers: { id: string; inflight: number; sent: number; ok: number; failed: number; cancelled: number }[];
}

class Server implements ServerView {
  readonly id: string;
  readonly address: string;
  readonly port: number;
  readonly workers: number;
  readonly speed: number;
  inflight = 0;
  sent = 0;
  ok = 0;
  failed = 0;
  cancelled = 0;

  constructor(t: Target) {
    this.id = t.id;
    this.address = t.address;
    this.port = t.port;
    this.workers = t.workers;
    this.speed = t.speed;
  }
}

class TimeoutError extends Error {}

export async function startLoadBalancer(opts: LbOptions): Promise<LoadBalancer> {
  const { policy, timeoutMs = 10_000 } = opts;
  const servers = opts.targets.map((t) => new Server(t));
  // เก็บสายไปหา backend ไว้ใช้ซ้ำ ไม่ต้องต่อ TCP ใหม่ทุก request
  const agent = new Agent({ keepAlive: true, maxFreeSockets: 1024 });
  const decisionNs = createHistogram();
  const loopStart = performance.eventLoopUtilization();

  const metrics = (): LbMetrics => ({
    pid: process.pid,
    policy: policy.name,
    commit: opts.commit ?? '',
    requests: servers.reduce((sum, s) => sum + s.sent, 0),
    decisionUs: {
      p50: decisionNs.percentile(50) / 1000,
      p99: decisionNs.percentile(99) / 1000,
      max: decisionNs.count ? decisionNs.max / 1000 : 0,
    },
    eventLoopUtilization: performance.eventLoopUtilization(loopStart).utilization,
    servers: servers.map(({ id, inflight, sent, ok, failed, cancelled }) => ({ id, inflight, sent, ok, failed, cancelled })),
  });

  const server = createServer((req, res) => {
    if (req.url === '/__lb/metrics') return sendJson(res, 200, metrics());

    const t0 = performance.now();
    const target = servers[policy.pick(describe(req), servers)]!;
    const decisionMs = performance.now() - t0;
    decisionNs.record(Math.max(1, Math.round(decisionMs * 1e6)));

    target.inflight++;
    target.sent++;
    let open = true;
    // ทุกทางออก (สำเร็จ, error, timeout, client หนี) ต้องผ่านตรงนี้ครั้งเดียว ไม่งั้น inflight จะเพี้ยนไปตลอดการทดลอง
    const settle = (outcome: 'ok' | 'failed' | 'cancelled') => {
      if (!open) return;
      open = false;
      target.inflight--;
      target[outcome]++;
    };

    const upstream = request({
      agent,
      host: target.address,
      port: target.port,
      method: req.method,
      path: req.url,
      headers: endToEnd(req.headers),
      timeout: timeoutMs,
    });
    upstream.on('timeout', () => upstream.destroy(new TimeoutError(`no answer from ${target.id} in ${timeoutMs} ms`)));
    upstream.on('response', (reply) => {
      const headers = endToEnd(reply.headers);
      headers['x-decision-us'] = (decisionMs * 1000).toFixed(1);
      res.writeHead(reply.statusCode!, headers);
      reply.on('end', () => settle(reply.statusCode! < 500 ? 'ok' : 'failed'));
      reply.on('error', () => {
        settle('failed');
        res.destroy();
      });
      reply.pipe(res);
    });
    upstream.on('error', (err) => {
      const clientGone = !open;
      settle('failed');
      if (clientGone) return;
      if (res.headersSent) return void res.destroy();
      // body ที่ยังส่งมาไม่หมดต้องอ่านทิ้ง ไม่งั้นสายนี้ใช้ซ้ำไม่ได้
      req.unpipe(upstream).resume();
      sendJson(res, err instanceof TimeoutError ? 504 : 502, { error: err.message });
    });
    res.on('close', () => {
      if (!open) return;
      settle('cancelled');
      upstream.destroy();
    });

    if (req.headers['content-length'] || req.headers['transfer-encoding']) req.pipe(upstream);
    else upstream.end();
  });

  server.keepAliveTimeout = 75_000;
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(opts.port, opts.bind, resolve);
  });

  return {
    port: (server.address() as AddressInfo).port,
    metrics,
    close: async () => {
      server.closeAllConnections();
      agent.destroy();
      await new Promise((resolve) => server.close(resolve));
    },
  };
}

function describe(req: IncomingMessage): RequestInfo {
  const bodyBytes = Number(req.headers['content-length'] ?? 0);
  try {
    return { task: parseTask(req.url ?? '/'), bodyBytes };
  } catch {
    // request ผิดรูปแบบ ส่งต่อให้ backend เป็นคนตอบ 400
    return { task: null, bodyBytes };
  }
}

/** ตัด header ที่มีผลเฉพาะสายเดียว (LB กับ client และ LB กับ backend เป็นคนละสาย) */
function endToEnd(headers: IncomingHttpHeaders): IncomingHttpHeaders {
  const { connection: _c, 'keep-alive': _k, 'proxy-connection': _p, 'transfer-encoding': _t, ...rest } = headers;
  return rest;
}

function sendJson(res: ServerResponse, status: number, body: object): void {
  const text = JSON.stringify(body);
  res.writeHead(status, { 'content-type': 'application/json', 'content-length': Buffer.byteLength(text) });
  res.end(text);
}
