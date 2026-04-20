# network-monitor

A network connectivity monitor that captures detailed HTTP timing metrics and sends them to Honeycomb for observability.

## What It Does

Continuously monitors connectivity to a target URL, capturing timing breakdowns for each request:

| Metric | Description |
|--------|-------------|
| `dns_lookup_ms` | DNS resolution time |
| `tcp_connect_ms` | TCP connection establishment |
| `tls_handshake_ms` | TLS/SSL handshake time |
| `server_wait_ms` | Time waiting for server response (after TLS, before first byte) |
| `content_transfer_ms` | Time to download response body |
| `total_ms` | Total request time |

Each check creates an OpenTelemetry trace with nested spans for each phase, giving you a waterfall view in Honeycomb:

```
connectivity_check (parent span)
├── dns_lookup
│   ├── dns.hostname
│   ├── dns.resolved_ip
│   └── dns.family (IPv4/IPv6)
├── tcp_connect
│   ├── net.peer.name
│   ├── net.peer.ip
│   └── net.peer.port
├── tls_handshake (HTTPS only)
│   ├── tls.cipher
│   └── tls.version
├── server_wait
│   └── (time from request sent to first response byte)
└── http_response
    ├── http.status_code
    ├── http.status_text
    └── http.response_content_length
```

## Configuration

| Environment Variable | Description | Default |
|---------------------|-------------|---------|
| `TARGET_URLS` | Comma-separated URLs to monitor | |
| `TARGET_URL` | Single URL to monitor (fallback) | `https://api.daily.co/ctrl/version-info` |
| `CHECK_INTERVAL_MS` | Milliseconds between checks | `1000` |
| `REQUEST_TIMEOUT_MS` | Request timeout | `30000` |
| `LOG_LEVEL` | Log level (debug, info, warn, error) | `info` |
| `HONEYCOMB_API_KEY` | Honeycomb API key | (required for tracing) |
| `HONEYCOMB_DATASET` | Honeycomb dataset name | `network-monitor` |
| `ENVIRONMENT` | Environment tag for traces | `development` |
| `SERVICE_NAME` | Service name tag for traces | `network-monitor` |

## Running Locally

```bash
# Install dependencies
npm install

# Build
npm run build

# Run (without Honeycomb)
npm start

# Run with Honeycomb
HONEYCOMB_API_KEY=your-key npm start

# Monitor multiple URLs
TARGET_URLS="https://api1.example.com,https://api2.example.com" npm start
```

## Deploying to Kubernetes

### 1. Build and Push the Docker Image

```bash
docker build -t your-registry/network-monitor:latest .
docker push your-registry/network-monitor:latest
```

### 2. Configure Honeycomb Secret

**Option A: Using External Secrets (recommended)**

Store your API key in AWS Parameter Store:
```bash
aws ssm put-parameter \
  --name "/prod/network-monitor/honeycomb-api-key" \
  --value "your-honeycomb-api-key" \
  --type SecureString
```

Update `helm/network-monitor/values.yaml`:
```yaml
honeycomb:
  enabled: true
  externalSecret:
    enabled: true
    secretStoreRef:
      name: aws-parameter-store
      kind: ClusterSecretStore
    remoteRef:
      key: /prod/network-monitor/honeycomb-api-key
```

**Option B: Using a Kubernetes Secret**

```bash
kubectl create secret generic network-monitor-honeycomb \
  --from-literal=api-key=your-honeycomb-api-key
```

Add to `values.yaml`:
```yaml
env:
  - name: HONEYCOMB_API_KEY
    valueFrom:
      secretKeyRef:
        name: network-monitor-honeycomb
        key: api-key
```

### 3. Deploy with Helm

```bash
helm upgrade --install network-monitor ./helm/network-monitor \
  --namespace production \
  --set image.repository=your-registry/network-monitor \
  --set image.tag=latest \
  --set config.targetUrl=https://api.daily.co/ctrl/version-info
```

### 4. Verify Deployment

```bash
# Check pod status
kubectl get pods -l app.kubernetes.io/name=network-monitor

# View logs
kubectl logs -l app.kubernetes.io/name=network-monitor -f
```

## Querying in Honeycomb

Once deployed, your data will be in the `network-monitor` dataset (or whatever you configured).

### Parent Span Queries

Query the `connectivity_check` span for overall metrics:

- **Heatmap of response times**: `HEATMAP(timing.total_ms)`
- **P99 latency over time**: `P99(timing.total_ms)`
- **Failed checks**: `COUNT` where `check.success = false`
- **Failures by error**: `COUNT` where `check.success = false` group by `error.message`

### Child Span Queries

Query individual phases by filtering on span `name`:

- **Slow DNS lookups**: `WHERE name = "dns_lookup" AND duration_ms > 50`
- **DNS resolution by IP family**: `COUNT` where `name = "dns_lookup"` group by `dns.family`
- **TLS handshake times**: `HEATMAP(duration_ms)` where `name = "tls_handshake"`
- **TLS versions in use**: `COUNT` where `name = "tls_handshake"` group by `tls.version`
- **Slow TCP connects**: `P95(duration_ms)` where `name = "tcp_connect"`
- **Server response times**: `HEATMAP(duration_ms)` where `name = "server_wait"`
- **HTTP status codes**: `COUNT` where `name = "http_response"` group by `http.status_code`

### Trace View

Click on any trace to see the waterfall visualization showing how time was spent across DNS, TCP connect, TLS handshake, server wait, and HTTP response phases.

## Span Attributes Reference

### connectivity_check (parent)

| Attribute | Description |
|-----------|-------------|
| `target.url` | The monitored URL |
| `target.host` | Target hostname |
| `target.protocol` | `https:` or `http:` |
| `dns.resolved_ip` | Resolved IP address |
| `timing.dns_lookup_ms` | DNS resolution time |
| `timing.tcp_connect_ms` | TCP connect time |
| `timing.tls_handshake_ms` | TLS handshake time |
| `timing.server_wait_ms` | Time waiting for server response |
| `timing.content_transfer_ms` | Body download time |
| `timing.total_ms` | Total request time |
| `http.status_code` | HTTP response code |
| `check.success` | `true` if 2xx/3xx |
| `error.message` | Error details (on failure) |

### dns_lookup

| Attribute | Description |
|-----------|-------------|
| `dns.hostname` | Hostname being resolved |
| `dns.resolved_ip` | Resolved IP address |
| `dns.family` | `IPv4` or `IPv6` |

### tcp_connect

| Attribute | Description |
|-----------|-------------|
| `net.peer.name` | Remote hostname |
| `net.peer.ip` | Resolved IP address |
| `net.peer.port` | Remote port |

### tls_handshake

| Attribute | Description |
|-----------|-------------|
| `tls.cipher` | Negotiated cipher suite |
| `tls.version` | TLS version (e.g., `TLSv1.3`) |

### server_wait

Time from when the HTTP request is sent until the server starts responding. This includes:
- Request transmission time
- Server processing time
- Network latency for the response

No custom attributes - use the span's built-in duration.

### http_response

| Attribute | Description |
|-----------|-------------|
| `http.status_code` | HTTP status code |
| `http.status_text` | HTTP status message |
| `http.response_content_length` | Response body size in bytes |

## Helm Values Reference

Key values in `helm/network-monitor/values.yaml`:

```yaml
replicaCount: 1

image:
  repository: your-registry/network-monitor
  tag: "latest"

config:
  targetUrl: "https://api.daily.co/ctrl/version-info"
  checkIntervalMs: "1000"
  requestTimeoutMs: "30000"
  logLevel: "info"

honeycomb:
  enabled: true
  dataset: "network-monitor"

resources:
  limits:
    cpu: 100m
    memory: 128Mi
  requests:
    cpu: 50m
    memory: 64Mi
```
