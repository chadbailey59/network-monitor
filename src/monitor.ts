import * as https from 'https';
import * as http from 'http';
import { URL } from 'url';
import { trace, SpanStatusCode, Span, context } from '@opentelemetry/api';
import pino from 'pino';

const logger = pino({
  level: process.env.LOG_LEVEL || 'info',
});

const tracer = trace.getTracer('network-monitor');

export interface TimingMetrics {
  dnsLookup: number;
  tcpConnect: number;
  tlsHandshake: number;
  serverWait: number;
  contentTransfer: number;
  total: number;
  statusCode: number;
  contentLength: number;
}

export interface MonitorResult {
  success: boolean;
  url: string;
  timestamp: string;
  metrics?: TimingMetrics;
  error?: string;
}

export async function checkConnectivity(targetUrl: string): Promise<MonitorResult> {
  const timestamp = new Date().toISOString();
  const url = new URL(targetUrl);
  const isHttps = url.protocol === 'https:';

  return tracer.startActiveSpan('connectivity_check', async (parentSpan: Span) => {
    const parentContext = trace.setSpan(context.active(), parentSpan);
    const startTime = performance.now();

    parentSpan.setAttribute('target.url', targetUrl);
    parentSpan.setAttribute('target.host', url.hostname);
    parentSpan.setAttribute('target.protocol', url.protocol);

    let dnsEnd = 0;
    let connectEnd = 0;
    let tlsEnd = 0;
    let serverWaitStart = 0;
    let firstByteTime = 0;

    try {
      const result = await new Promise<MonitorResult>((resolve, reject) => {
        const agent = isHttps
          ? new https.Agent({ keepAlive: false })
          : new http.Agent({ keepAlive: false });

        const options: https.RequestOptions = {
          hostname: url.hostname,
          port: url.port || (isHttps ? 443 : 80),
          path: url.pathname + url.search,
          method: 'GET',
          timeout: parseInt(process.env.REQUEST_TIMEOUT_MS || '30000', 10),
          agent,
          headers: {
            'User-Agent': 'network-monitor/1.0',
            'Connection': 'close',
          },
        };

        let dnsSpan: Span | null = null;
        let connectSpan: Span | null = null;
        let tlsSpan: Span | null = null;
        let serverWaitSpan: Span | null = null;
        let responseSpan: Span | null = null;

        const requestModule = isHttps ? https : http;
        const req = requestModule.request(options, (res) => {
          firstByteTime = performance.now();

          // End server wait span
          if (serverWaitSpan) {
            serverWaitSpan.end();
            serverWaitSpan = null;
          }

          // Start response span
          responseSpan = tracer.startSpan('http_response', {}, parentContext);
          responseSpan.setAttribute('http.status_code', res.statusCode || 0);
          responseSpan.setAttribute('http.status_text', res.statusMessage || '');

          let bytesReceived = 0;
          res.on('data', (chunk: Buffer) => {
            bytesReceived += chunk.length;
          });

          res.on('end', () => {
            const endTime = performance.now();

            if (responseSpan) {
              responseSpan.setAttribute('http.response_content_length', bytesReceived);
              responseSpan.end();
            }

            const metrics: TimingMetrics = {
              dnsLookup: dnsEnd - startTime,
              tcpConnect: connectEnd - dnsEnd,
              tlsHandshake: isHttps ? tlsEnd - connectEnd : 0,
              serverWait: firstByteTime - serverWaitStart,
              contentTransfer: endTime - firstByteTime,
              total: endTime - startTime,
              statusCode: res.statusCode || 0,
              contentLength: bytesReceived,
            };

            parentSpan.setAttribute('timing.dns_lookup_ms', metrics.dnsLookup);
            parentSpan.setAttribute('timing.tcp_connect_ms', metrics.tcpConnect);
            parentSpan.setAttribute('timing.tls_handshake_ms', metrics.tlsHandshake);
            parentSpan.setAttribute('timing.server_wait_ms', metrics.serverWait);
            parentSpan.setAttribute('timing.content_transfer_ms', metrics.contentTransfer);
            parentSpan.setAttribute('timing.total_ms', metrics.total);
            parentSpan.setAttribute('http.status_code', metrics.statusCode);
            parentSpan.setAttribute('http.response_content_length', metrics.contentLength);

            const success = res.statusCode !== undefined && res.statusCode >= 200 && res.statusCode < 400;
            parentSpan.setAttribute('check.success', success);

            if (!success) {
              parentSpan.setStatus({ code: SpanStatusCode.ERROR, message: `HTTP ${res.statusCode}` });
            }

            resolve({ success, url: targetUrl, timestamp, metrics });
          });
        });

        req.on('socket', (socket) => {
          // Start DNS span when socket is assigned (before lookup begins)
          dnsSpan = tracer.startSpan('dns_lookup', {}, parentContext);
          dnsSpan.setAttribute('dns.hostname', url.hostname);

          // DNS lookup complete
          socket.on('lookup', (err: Error | null, address: string, family: string | number) => {
            dnsEnd = performance.now();
            if (dnsSpan) {
              if (err) {
                dnsSpan.setStatus({ code: SpanStatusCode.ERROR, message: err.message });
              } else {
                dnsSpan.setAttribute('dns.resolved_ip', address);
                dnsSpan.setAttribute('dns.family', family === 4 || family === '4' ? 'IPv4' : 'IPv6');
                parentSpan.setAttribute('dns.resolved_ip', address);
              }
              dnsSpan.end();
              dnsSpan = null;
            }

            // Start TCP connect span
            connectSpan = tracer.startSpan('tcp_connect', {}, parentContext);
            connectSpan.setAttribute('net.peer.name', url.hostname);
            connectSpan.setAttribute('net.peer.ip', address);
            connectSpan.setAttribute('net.peer.port', url.port || (isHttps ? 443 : 80));
          });

          socket.on('connect', () => {
            connectEnd = performance.now();

            if (connectSpan) {
              connectSpan.end();
              connectSpan = null;
            }

            if (isHttps) {
              // Start TLS span
              tlsSpan = tracer.startSpan('tls_handshake', {}, parentContext);
            } else {
              // HTTP: no TLS, start server wait span immediately
              serverWaitStart = performance.now();
              serverWaitSpan = tracer.startSpan('server_wait', {}, parentContext);
            }
          });

          socket.on('secureConnect', () => {
            tlsEnd = performance.now();
            const tlsSocket = socket as import('tls').TLSSocket;

            // End TLS span
            if (tlsSpan) {
              tlsSpan.setAttribute('tls.cipher', tlsSocket.getCipher()?.name || 'unknown');
              tlsSpan.setAttribute('tls.version', tlsSocket.getProtocol() || 'unknown');
              tlsSpan.end();
              tlsSpan = null;
            }

            // Start server wait span (request sent, waiting for response)
            serverWaitStart = performance.now();
            serverWaitSpan = tracer.startSpan('server_wait', {}, parentContext);
          });
        });

        req.on('timeout', () => {
          dnsSpan?.setStatus({ code: SpanStatusCode.ERROR, message: 'timeout' });
          dnsSpan?.end();
          connectSpan?.setStatus({ code: SpanStatusCode.ERROR, message: 'timeout' });
          connectSpan?.end();
          tlsSpan?.setStatus({ code: SpanStatusCode.ERROR, message: 'timeout' });
          tlsSpan?.end();
          serverWaitSpan?.setStatus({ code: SpanStatusCode.ERROR, message: 'timeout' });
          serverWaitSpan?.end();
          responseSpan?.setStatus({ code: SpanStatusCode.ERROR, message: 'timeout' });
          responseSpan?.end();
          req.destroy();
          reject(new Error('Request timeout'));
        });

        req.on('error', (err) => {
          dnsSpan?.setStatus({ code: SpanStatusCode.ERROR, message: err.message });
          dnsSpan?.end();
          connectSpan?.setStatus({ code: SpanStatusCode.ERROR, message: err.message });
          connectSpan?.end();
          tlsSpan?.setStatus({ code: SpanStatusCode.ERROR, message: err.message });
          tlsSpan?.end();
          serverWaitSpan?.setStatus({ code: SpanStatusCode.ERROR, message: err.message });
          serverWaitSpan?.end();
          responseSpan?.setStatus({ code: SpanStatusCode.ERROR, message: err.message });
          responseSpan?.end();
          reject(err);
        });

        req.end();
      });

      parentSpan.end();
      return result;
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : String(error);
      parentSpan.setAttribute('check.success', false);
      parentSpan.setAttribute('error.message', errorMessage);
      parentSpan.setStatus({ code: SpanStatusCode.ERROR, message: errorMessage });
      parentSpan.end();
      return { success: false, url: targetUrl, timestamp, error: errorMessage };
    }
  });
}

export function runMonitor(
  targetUrl: string,
  intervalMs: number,
  onResult?: (result: MonitorResult) => void
): { stop: () => void } {
  logger.info({ targetUrl, intervalMs }, 'Starting connectivity monitor');

  let stopped = false;
  let timeoutId: NodeJS.Timeout | null = null;

  const check = async () => {
    if (stopped) return;

    const result = await checkConnectivity(targetUrl);

    if (result.success && result.metrics) {
      logger.info(
        {
          url: result.url,
          status: result.metrics.statusCode,
          dns_ms: result.metrics.dnsLookup.toFixed(2),
          connect_ms: result.metrics.tcpConnect.toFixed(2),
          tls_ms: result.metrics.tlsHandshake.toFixed(2),
          wait_ms: result.metrics.serverWait.toFixed(2),
          download_ms: result.metrics.contentTransfer.toFixed(2),
          total_ms: result.metrics.total.toFixed(2),
        },
        'Connectivity check completed'
      );
    } else {
      logger.error({ url: result.url, error: result.error }, 'Connectivity check failed');
    }

    onResult?.(result);

    // Schedule next check only after current one completes
    if (!stopped) {
      timeoutId = setTimeout(check, intervalMs);
    }
  };

  // Start first check immediately
  check();

  return {
    stop: () => {
      stopped = true;
      if (timeoutId) {
        clearTimeout(timeoutId);
      }
    },
  };
}
