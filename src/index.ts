// Initialize telemetry before any other imports
import { initTelemetry } from './instrumentation';
const sdk = initTelemetry();

import { runMonitor } from './monitor';
import pino from 'pino';

const logger = pino({
  level: process.env.LOG_LEVEL || 'info',
});

function parseUrls(): string[] {
  // Support comma-separated TARGET_URLS or single TARGET_URL
  const urlsEnv = process.env.TARGET_URLS;
  if (urlsEnv) {
    return urlsEnv.split(',').map((url) => url.trim()).filter(Boolean);
  }

  const singleUrl = process.env.TARGET_URL;
  if (singleUrl) {
    return [singleUrl];
  }

  return ['https://api.daily.co/ctrl/version-info'];
}

const TARGET_URLS = parseUrls();
const CHECK_INTERVAL_MS = parseInt(process.env.CHECK_INTERVAL_MS || '1000', 10);

async function main() {
  if (TARGET_URLS.length === 0) {
    logger.fatal('No target URLs configured');
    process.exit(1);
  }

  logger.info(
    {
      targetUrls: TARGET_URLS,
      intervalMs: CHECK_INTERVAL_MS,
      honeycombEnabled: !!process.env.HONEYCOMB_API_KEY,
      environment: process.env.ENVIRONMENT || 'development',
    },
    'Network Monitor starting'
  );

  // Start a monitor for each URL
  const monitors = TARGET_URLS.map((url) => runMonitor(url, CHECK_INTERVAL_MS));

  // Graceful shutdown
  const shutdown = async (signal: string) => {
    logger.info({ signal }, 'Received shutdown signal');

    // Stop all monitors
    monitors.forEach((monitor) => monitor.stop());

    // Flush telemetry
    if (sdk) {
      await sdk.shutdown();
    }

    process.exit(0);
  };

  process.on('SIGTERM', () => shutdown('SIGTERM'));
  process.on('SIGINT', () => shutdown('SIGINT'));
}

main().catch((err) => {
  logger.fatal({ err }, 'Fatal error');
  process.exit(1);
});
