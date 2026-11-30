# Single-container image of the whole platform, for free hosting on a
# Hugging Face Docker Space (or any host that runs one container).
#
# Build from the repository root:
#   docker build -f deploy/huggingface/Dockerfile -t campuscrave .
#
# Secrets come from the environment at run time, never from the image:
#   MONGO_URI, JWT_SECRET, INTERNAL_SERVICE_TOKEN, OPENROUTER_API_KEY
#   (optional) STRIPE_SECRET_KEY, STRIPE_PUBLISHABLE_KEY

FROM node:20-bookworm-slim

# Python for the AI agent. Debian's 3.11 satisfies requirements.txt.
RUN apt-get update \
    && apt-get install -y --no-install-recommends python3 python3-venv ca-certificates \
    && rm -rf /var/lib/apt/lists/*

# Hugging Face runs Spaces as uid 1000, which is the image's "node" user. Owning
# the directories up front (and copying with --chown) avoids a final recursive
# chown, which would duplicate every file into a new layer.
RUN mkdir -p /app /opt/venv && chown node:node /app /opt/venv
USER node
WORKDIR /app

# ---- Dependencies first, so code changes don't reinstall everything ----
COPY --chown=node:node api-gateway/package*.json api-gateway/
COPY --chown=node:node services/user-service/package*.json services/user-service/
COPY --chown=node:node services/restaurant-service/package*.json services/restaurant-service/
COPY --chown=node:node services/order-service/package*.json services/order-service/
COPY --chown=node:node services/payment-service/package*.json services/payment-service/
COPY --chown=node:node services/notification-service/package*.json services/notification-service/
COPY --chown=node:node services/ai-agent/package*.json services/ai-agent/
RUN for dir in api-gateway services/user-service services/restaurant-service services/order-service \
        services/payment-service services/notification-service services/ai-agent; do \
      (cd "$dir" && npm ci --omit=dev --no-audit --no-fund) || exit 1; \
    done \
    && npm cache clean --force

COPY --chown=node:node services/ai-agent/requirements.txt services/ai-agent/
RUN python3 -m venv /opt/venv \
    && /opt/venv/bin/pip install --no-cache-dir -r services/ai-agent/requirements.txt

# ---- Frontend, built to call the API on its own origin ----
COPY --chown=node:node frontend/package*.json frontend/
RUN cd frontend && npm ci --no-audit --no-fund
COPY --chown=node:node frontend/ frontend/
RUN cd frontend && VITE_API_URL=same-origin npm run build && rm -rf node_modules

# ---- Application code ----
COPY --chown=node:node api-gateway/ api-gateway/
COPY --chown=node:node services/ services/
COPY --chown=node:node deploy/start.js deploy/start.js

# Settings that are not secret.
ENV NODE_ENV=production \
    PORT=7860 \
    TRUST_PROXY=1 \
    OPENAI_API_BASE=https://openrouter.ai/api/v1 \
    OPENROUTER_MODEL=openai/gpt-4o-mini \
    FRAME_ANCESTORS="'self' https://huggingface.co https://*.hf.space" \
    HOME=/home/node

EXPOSE 7860
CMD ["node", "deploy/start.js"]
