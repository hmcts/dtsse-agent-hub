FROM hmctsprod.azurecr.io/base/node:24-alpine AS base

USER root
RUN corepack enable
USER hmcts

FROM base AS dependencies

WORKDIR /app
USER root
RUN chown -R hmcts:hmcts /app
USER hmcts

COPY --chown=hmcts:hmcts package.json yarn.lock .yarnrc.yml ./
COPY --chown=hmcts:hmcts .yarn ./.yarn
# Yarn builds the project graph from the lockfile and needs every workspace manifest present, so the published
# client's package.json comes in even though the server does not consume it: manifest only, never its src/, bin/ or dist/.
COPY --chown=hmcts:hmcts packages/agent-hub/package.json ./packages/agent-hub/
COPY --chown=hmcts:hmcts packages/bulk-scan-spec/package.json ./packages/bulk-scan-spec/
COPY --chown=hmcts:hmcts packages/scenario-runner/package.json ./packages/scenario-runner/
COPY --chown=hmcts:hmcts packages/ui-baseline/package.json ./packages/ui-baseline/
COPY --chown=hmcts:hmcts packages/visual-regression-runner/package.json ./packages/visual-regression-runner/

RUN yarn install --immutable

FROM dependencies AS build

WORKDIR /app

COPY --chown=hmcts:hmcts tsconfig.json tsconfig.cli.json next.config.mjs biome.json prisma.config.ts postcss.config.mjs ./
COPY --chown=hmcts:hmcts src ./src
# The Bulk Scan page imports the spec package's source, which `next build` compiles into the server bundle: the runtime
# stage needs only its dependencies, which the standalone output carries.
COPY --chown=hmcts:hmcts packages/bulk-scan-spec/src ./packages/bulk-scan-spec/src
COPY --chown=hmcts:hmcts public ./public
COPY --chown=hmcts:hmcts prisma ./prisma

RUN yarn db:generate
# The widget goes into public/ before `next build`, which the runtime stage then copies public/ from.
RUN yarn build:widget
RUN yarn build:app
RUN yarn build:cli

FROM base AS runtime

WORKDIR /app
USER root
RUN chown -R hmcts:hmcts /app
USER hmcts

ENV NODE_ENV=production

COPY --chown=hmcts:hmcts package.json yarn.lock .yarnrc.yml ./
COPY --chown=hmcts:hmcts .yarn ./.yarn
COPY --chown=hmcts:hmcts packages/agent-hub/package.json ./packages/agent-hub/
COPY --chown=hmcts:hmcts packages/bulk-scan-spec/package.json ./packages/bulk-scan-spec/
COPY --chown=hmcts:hmcts packages/scenario-runner/package.json ./packages/scenario-runner/
COPY --chown=hmcts:hmcts packages/ui-baseline/package.json ./packages/ui-baseline/
COPY --chown=hmcts:hmcts packages/visual-regression-runner/package.json ./packages/visual-regression-runner/
RUN yarn workspaces focus --production 2>/dev/null || yarn install --immutable

COPY --from=build --chown=hmcts:hmcts /app/.next/standalone ./
COPY --from=build --chown=hmcts:hmcts /app/.next/static ./.next/static
# The standalone server serves public/ only from beside itself.
COPY --from=build --chown=hmcts:hmcts /app/public ./public
COPY --from=build --chown=hmcts:hmcts /app/dist ./dist
COPY --from=build --chown=hmcts:hmcts /app/prisma ./prisma
COPY --from=build --chown=hmcts:hmcts /app/src/store/generated ./src/store/generated
COPY --chown=hmcts:hmcts charts ./charts

EXPOSE 3000

# Migrations first, under an advisory lock so pods booting together apply each one once; the server starts only
# if they succeed.
CMD ["sh", "-c", "node dist/cli/migrate.js && exec node server.js"]
