# Build stage
FROM node:18-alpine AS builder

WORKDIR /app

# Copy package files
COPY package*.json ./

# Install dependencies
RUN npm ci

# Copy source code
COPY tsconfig.json ./
COPY src/ ./src/

# Build TypeScript
RUN npm run build

# Prune dev dependencies
RUN npm prune --production

# Production stage
FROM node:18-alpine AS production

WORKDIR /app

# Add labels
LABEL org.opencontainers.image.source="https://github.com/your-org/network-monitor"
LABEL org.opencontainers.image.description="Network connectivity monitor with Honeycomb integration"

# Create non-root user
RUN addgroup -g 1001 -S appgroup && \
    adduser -u 1001 -S appuser -G appgroup

# Copy built artifacts and production dependencies
COPY --from=builder /app/dist ./dist
COPY --from=builder /app/node_modules ./node_modules
COPY --from=builder /app/package.json ./

# Set ownership
RUN chown -R appuser:appgroup /app

USER appuser

# Environment defaults
ENV NODE_ENV=production
ENV LOG_LEVEL=info

# Health check endpoint would go here if we add an HTTP server
# For now, we rely on Kubernetes probes checking process health

CMD ["node", "dist/index.js"]
