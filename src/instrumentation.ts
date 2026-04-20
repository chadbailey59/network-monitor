import { NodeSDK } from '@opentelemetry/sdk-node';
import { OTLPTraceExporter } from '@opentelemetry/exporter-trace-otlp-proto';
import { Resource } from '@opentelemetry/resources';
import {
  SEMRESATTRS_SERVICE_NAME,
  SEMRESATTRS_SERVICE_VERSION,
  SEMRESATTRS_DEPLOYMENT_ENVIRONMENT,
} from '@opentelemetry/semantic-conventions';

const HONEYCOMB_API_ENDPOINT = 'https://api.honeycomb.io/v1/traces';

export function initTelemetry(): NodeSDK | null {
  const honeycombApiKey = process.env.HONEYCOMB_API_KEY;
  const honeycombDataset = process.env.HONEYCOMB_DATASET || 'network-monitor';
  const serviceName = process.env.SERVICE_NAME || 'network-monitor';
  const environment = process.env.ENVIRONMENT || 'development';

  if (!honeycombApiKey) {
    console.warn('HONEYCOMB_API_KEY not set, telemetry disabled');
    return null;
  }

  const traceExporter = new OTLPTraceExporter({
    url: HONEYCOMB_API_ENDPOINT,
    headers: {
      'x-honeycomb-team': honeycombApiKey,
      'x-honeycomb-dataset': honeycombDataset,
    },
  });

  const sdk = new NodeSDK({
    resource: new Resource({
      [SEMRESATTRS_SERVICE_NAME]: serviceName,
      [SEMRESATTRS_SERVICE_VERSION]: process.env.npm_package_version || '1.0.0',
      [SEMRESATTRS_DEPLOYMENT_ENVIRONMENT]: environment,
    }),
    traceExporter,
  });

  sdk.start();

  return sdk;
}
