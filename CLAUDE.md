# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Project Overview

Network connectivity monitor ("network-monitor") that captures detailed HTTP timing metrics (DNS, TCP, TLS, server wait, content transfer) and sends them to Honeycomb as OpenTelemetry traces. Runs continuously, checking one or more target URLs on an interval.

## Commands

```bash
npm install        # Install dependencies
npm run build      # Compile TypeScript (tsc)
npm run dev        # Run with ts-node (no build needed)
npm start          # Run compiled output (dist/index.js)
npm run typecheck  # Type-check without emitting
npm run lint       # ESLint
```

## Architecture

Three source files in `src/`:

- **index.ts** — Entry point. Initializes telemetry first (must be before other imports), parses `TARGET_URLS`/`TARGET_URL` env vars, starts one `runMonitor` loop per URL, handles graceful shutdown (SIGTERM/SIGINT flushes OTel SDK).
- **instrumentation.ts** — Sets up OpenTelemetry NodeSDK with OTLP exporter pointed at Honeycomb. Returns null (telemetry disabled) if `HONEYCOMB_API_KEY` is missing.
- **monitor.ts** — Core logic. `checkConnectivity()` makes a raw http/https request using socket events (`lookup`, `connect`, `secureConnect`) to measure each phase. Creates a parent `connectivity_check` span with child spans for each phase (dns_lookup, tcp_connect, tls_handshake, server_wait, http_response). `runMonitor()` runs checks in a non-overlapping loop with `setTimeout`.

## Deployment

Deployed to Kubernetes via Helm chart in `helm/network-monitor/`. Uses ExternalSecrets for the Honeycomb API key. Docker image is built from the root `Dockerfile`.

## Key Environment Variables

| Variable | Purpose | Default |
|----------|---------|---------|
| `TARGET_URLS` | Comma-separated URLs to monitor | — |
| `TARGET_URL` | Single URL fallback | `https://api.daily.co/ctrl/version-info` |
| `CHECK_INTERVAL_MS` | Ms between checks | `1000` |
| `REQUEST_TIMEOUT_MS` | Request timeout | `30000` |
| `HONEYCOMB_API_KEY` | Enables telemetry export | — |
| `HONEYCOMB_DATASET` | Dataset name | `network-monitor` |
| `LOG_LEVEL` | pino log level | `info` |
