FROM node:22-alpine AS builder
WORKDIR /workspace

RUN corepack enable && corepack prepare pnpm@10 --activate

COPY package.json pnpm-lock.yaml pnpm-workspace.yaml tsconfig.base.json tsconfig.json ./
COPY packages ./packages
COPY apps ./apps
COPY seed ./seed

RUN pnpm install --frozen-lockfile
RUN pnpm --filter @new-novels/web build

FROM node:22-alpine AS runner
WORKDIR /workspace
ENV NODE_ENV=production
ENV APP_HOSTNAME=0.0.0.0
ENV APP_PORT=3000
ENV APP_STATIC_DIST_DIR=/workspace/apps/web/dist

COPY --from=builder /workspace/node_modules ./node_modules
COPY --from=builder /workspace/package.json ./
COPY --from=builder /workspace/packages ./packages
COPY --from=builder /workspace/apps/api-core ./apps/api-core
COPY --from=builder /workspace/apps/targets/cloud ./apps/targets/cloud
COPY --from=builder /workspace/apps/web/dist ./apps/web/dist
COPY --from=builder /workspace/seed ./seed

EXPOSE 3000
HEALTHCHECK --interval=15s --timeout=3s --start-period=10s --retries=3 \
  CMD wget -qO- "http://127.0.0.1:${APP_PORT}/health" >/dev/null || exit 1

CMD ["pnpm", "--filter", "@new-novels/target-cloud", "start"]
