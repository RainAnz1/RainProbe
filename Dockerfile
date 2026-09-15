# ---------- 依赖安装 ----------
FROM node:22-bookworm-slim AS deps
WORKDIR /app
# better-sqlite3 无预编译包时需要本地编译
RUN apt-get update \
  && apt-get install -y --no-install-recommends python3 make g++ ca-certificates \
  && rm -rf /var/lib/apt/lists/*
COPY package.json package-lock.json ./
RUN npm ci

# ---------- 构建 ----------
FROM node:22-bookworm-slim AS build
WORKDIR /app
ENV NEXT_TELEMETRY_DISABLED=1
COPY --from=deps /app/node_modules ./node_modules
COPY . .
RUN npm run build

# ---------- 质量验证 ----------
# 生产镜像构建必须同时通过类型、Lint 和测试，避免部署与 CI 验证路径分叉。
FROM build AS verify
RUN npm run typecheck
RUN npm run lint
RUN npm test

# ---------- 运行 ----------
FROM node:22-bookworm-slim AS runner
WORKDIR /app
ENV NODE_ENV=production \
    NEXT_TELEMETRY_DISABLED=1 \
    DATA_DIR=/app/data
# iputils-ping: ICMP 探测；tzdata: cron 本地时区
RUN apt-get update \
  && apt-get install -y --no-install-recommends iputils-ping tzdata ca-certificates \
  && rm -rf /var/lib/apt/lists/*
COPY --from=deps /app/node_modules ./node_modules
# npm prune 依赖 package.json 判定哪些是 devDependencies，必须先于 prune 复制
COPY package.json package-lock.json ./
# 运行镜像裁剪：移除 devDependencies（tsx 在 dependencies 中，保留）
RUN npm prune --omit=dev
COPY --from=verify /app/.next ./.next
COPY --from=verify /app/public ./public
COPY next.config.ts tsconfig.json next-env.d.ts ./
COPY src ./src
COPY worker ./worker
RUN mkdir -p /app/data
EXPOSE 3000
CMD ["npm", "run", "start"]
