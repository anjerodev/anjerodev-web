FROM oven/bun:1-alpine AS base
WORKDIR /app

FROM base AS install
COPY package.json bun.lock ./
RUN bun install --frozen-lockfile

FROM base AS prerelease
COPY --from=install /app/node_modules node_modules
COPY . .
ENV NODE_ENV=production
RUN bun run build

FROM base AS prod-deps
COPY package.json bun.lock ./
RUN bun install --frozen-lockfile --production

FROM node:alpine AS release
WORKDIR /app
ENV NODE_ENV=production HOST=0.0.0.0 PORT=80
COPY --from=prod-deps /app/node_modules node_modules
COPY --from=prerelease /app/dist dist
EXPOSE 80
CMD ["node", "dist/server/entry.mjs"]
