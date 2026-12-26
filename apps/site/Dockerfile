# The emet Website: built with bun, served by nginx.
# Build context is the repo root: docker build -f apps/site/Dockerfile .
# .dockerignore keeps the context to the workspace manifests, apps/site and the
# allowlisted docs; a new workspace needs its package.json copied below.
FROM oven/bun:1.5.0-alpine@sha256:7e147893b5d516a55e86dddb9e2613c9ff255533f43d88ae870f5fc86e897645 AS build
WORKDIR /repo

COPY package.json bun.lock tsconfig.base.json ./
COPY apps/site/package.json apps/site/package.json
RUN bun install --frozen-lockfile --filter @emet/site --ignore-scripts

COPY apps/site apps/site
COPY docs docs
COPY CHANGELOG.md CHANGELOG.md
COPY emet/schema emet/schema
# JSON map from docker/last-modified.sh: the sitemap's lastmod dates, since the
# build context has no git history. Empty omits lastmod.
ARG LAST_MODIFIED_DATES=""
ENV LAST_MODIFIED_DATES=${LAST_MODIFIED_DATES}
RUN bun run --cwd apps/site build
# Hashes every inline script in dist into the Content-Security-Policy header.
RUN bun apps/site/src/security/render-security-headers.ts apps/site/dist \
  apps/site/docker/security-headers.conf /repo/security-headers.conf

FROM nginx:1.31-alpine@sha256:7fc0fb4af7bf006aeb31aea88069976060f8f0a0a86b667126742cc17f4e31ae
RUN rm -f /etc/nginx/conf.d/default.conf
COPY apps/site/docker/nginx.conf /etc/nginx/nginx.conf
COPY --from=build /repo/security-headers.conf /etc/nginx/snippets/security-headers.conf
COPY apps/site/docker/site.conf /etc/nginx/conf.d/site.conf
COPY --from=build /repo/apps/site/dist /usr/share/nginx/html
EXPOSE 80
HEALTHCHECK --interval=30s --timeout=3s CMD wget -qO /dev/null http://127.0.0.1/ || exit 1
