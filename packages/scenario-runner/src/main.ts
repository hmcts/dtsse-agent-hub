import { chromium } from "playwright-core";
import { createBrowserHost } from "./browser-host.ts";
import { createRunnerServer } from "./server.ts";

const token = process.env.SCENARIO_RUNNER_TOKEN?.trim();
if (!token) {
  console.error("SCENARIO_RUNNER_TOKEN is not set");
  process.exit(1);
}

const concurrency = Number.parseInt(process.env.SCENARIO_RUNNER_CONCURRENCY ?? "", 10) || 4;
const port = Number.parseInt(process.env.PORT ?? "", 10) || 3000;

// A pod's /dev/shm is 64 MiB, which Chromium exhausts on any real page.
const host = createBrowserHost(() => chromium.launch({ args: ["--disable-dev-shm-usage"] }));
await host.warm();

const server = createRunnerServer({ token, concurrency, newContext: () => host.newContext(), ready: () => host.connected });
server.listen(port, () => console.log(`scenario runner listening on ${port}, up to ${concurrency} runs at once`));

for (const signal of ["SIGTERM", "SIGINT"] as const) {
  process.on(signal, () => {
    server.close();
    void host.close().then(() => process.exit(0));
  });
}
