# The Job that runs one visual regression run: Node driving Chromium through ui-baseline's engine. Built from the
# repository root (`docker build -f docker/visual-regression-runner/Dockerfile .`), because the runner and the two
# packages it reads are yarn workspaces and install from the root lockfile. Node runs them from their TypeScript, with
# types stripped, so there is no build step.

FROM hmctsprod.azurecr.io/base/node:24-alpine AS dependencies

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
# Its dependencies are plain JavaScript, so what is installed here runs unchanged on the runtime image. Install scripts
# are off: Playwright's would download browsers, and the runtime image carries the one this release drives.
RUN YARN_ENABLE_SCRIPTS=false yarn workspaces focus @hmcts-cft/visual-regression-runner --production

# The tag is the installed playwright's version (yarn.lock): the image carries the browser build that release drives,
# and nothing else will launch.
FROM mcr.microsoft.com/playwright:v1.64.1-noble AS runtime

ENV NODE_ENV=production
# A user of its own with a fixed uid, which the orchestrator's Job names in runAsUser: the kubelet cannot prove a named
# user is not root, and the uid of the base image's pwuser is the base image's to change.
RUN useradd --uid 10001 --user-group --create-home runner
WORKDIR /app
COPY --from=dependencies --chown=10001:10001 /app/node_modules ./node_modules
COPY --chown=10001:10001 package.json ./
COPY --chown=10001:10001 packages/scenario-runner/package.json ./packages/scenario-runner/
COPY --chown=10001:10001 packages/scenario-runner/src ./packages/scenario-runner/src
COPY --chown=10001:10001 packages/ui-baseline/package.json ./packages/ui-baseline/
COPY --chown=10001:10001 packages/ui-baseline/src ./packages/ui-baseline/src
COPY --chown=10001:10001 packages/visual-regression-runner/package.json ./packages/visual-regression-runner/
COPY --chown=10001:10001 packages/visual-regression-runner/src ./packages/visual-regression-runner/src
# The fixtures, route data and generated CaTH output both flows seed and capture from (the runner README says where from)
COPY --chown=10001:10001 packages/visual-regression-runner/data ./packages/visual-regression-runner/data

USER 10001
WORKDIR /app/packages/visual-regression-runner

CMD ["node", "src/main.ts"]
