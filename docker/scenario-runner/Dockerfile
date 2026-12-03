# The warm service that runs feedback scenario recipes: a small Node server driving Chromium. Built from the
# repository root (`docker build -f docker/scenario-runner/Dockerfile .`), because the package is a yarn workspace
# and installs from the root lockfile.

FROM hmctsprod.azurecr.io/base/node:24-alpine AS build

USER root
RUN corepack enable && mkdir -p /app && chown hmcts:hmcts /app
USER hmcts
WORKDIR /app

COPY --chown=hmcts:hmcts package.json yarn.lock .yarnrc.yml ./
# Yarn builds the project graph from the lockfile and needs every workspace manifest present.
COPY --chown=hmcts:hmcts packages/agent-hub/package.json ./packages/agent-hub/
COPY --chown=hmcts:hmcts packages/bulk-scan-spec/package.json ./packages/bulk-scan-spec/
COPY --chown=hmcts:hmcts packages/scenario-runner/package.json ./packages/scenario-runner/
COPY --chown=hmcts:hmcts packages/ui-baseline/package.json ./packages/ui-baseline/
COPY --chown=hmcts:hmcts packages/visual-regression-runner/package.json ./packages/visual-regression-runner/
RUN yarn install --immutable --mode=skip-build

COPY --chown=hmcts:hmcts tsconfig.json ./
COPY --chown=hmcts:hmcts packages/scenario-runner/tsconfig.json packages/scenario-runner/tsconfig.build.json ./packages/scenario-runner/
COPY --chown=hmcts:hmcts packages/scenario-runner/src ./packages/scenario-runner/src
RUN yarn workspace @hmcts-cft/scenario-runner run build
# Its dependencies are plain JavaScript, so what is installed here runs unchanged on the runtime image.
RUN YARN_ENABLE_SCRIPTS=false yarn workspaces focus @hmcts-cft/scenario-runner --production

# The tag is the installed playwright-core's version (yarn.lock): the image carries the browser build that release
# drives, and nothing else will launch.
FROM mcr.microsoft.com/playwright:v1.64.1-noble AS runtime

ENV NODE_ENV=production
WORKDIR /app
COPY --from=build --chown=pwuser:pwuser /app/node_modules ./node_modules
COPY --from=build --chown=pwuser:pwuser /app/packages/scenario-runner/package.json ./package.json
COPY --from=build --chown=pwuser:pwuser /app/packages/scenario-runner/dist ./dist

USER pwuser
EXPOSE 3000

CMD ["node", "dist/main.js"]
