import { createVerify, generateKeyPairSync } from "node:crypto";
import { describe, expect, it } from "vitest";
import { createFixGitHub, FIX_APP_ID_SECRET, FIX_APP_KEY_SECRET, fixGitHub } from "./fix-github.ts";

const { privateKey, publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
const PRIVATE_KEY = privateKey.export({ type: "pkcs8", format: "pem" }).toString();
const NOW = Date.parse("2026-12-18T10:00:00Z");

interface Sent {
  method: string;
  path: string;
  authorization: string;
  body: unknown;
}

/** GitHub's API as the client uses it: the App's JWT must verify against the key, and the token it issues opens the repo. */
function fakeGitHub(routes: Record<string, (sent: Sent) => Response>) {
  const sent: Sent[] = [];
  let tokens = 0;
  const send: typeof fetch = async (input, init) => {
    const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
    const headers = new Headers(init?.headers);
    const entry: Sent = {
      method: init?.method ?? "GET",
      path: `${url.pathname}${url.search}`,
      authorization: headers.get("authorization") ?? "",
      body: typeof init?.body === "string" ? JSON.parse(init.body) : undefined
    };
    sent.push(entry);
    if (entry.path === "/repos/hmcts/cath-service/installation" || entry.path === "/app/installations/77/access_tokens") {
      const jwt = entry.authorization.replace(/^Bearer /, "");
      const [header, claims, signature] = jwt.split(".");
      const verified = createVerify("RSA-SHA256").update(`${header}.${claims}`).verify(publicKey, Buffer.from(signature ?? "", "base64url"));
      if (!verified) {
        return Response.json({ message: "bad JWT" }, { status: 401 });
      }
      if (entry.method === "POST") {
        tokens += 1;
        return Response.json({ token: `token-${tokens}`, expires_at: new Date(NOW + 60 * 60_000).toISOString() }, { status: 201 });
      }
      return Response.json({ id: 77 });
    }
    if (!entry.authorization.startsWith("Bearer token-")) {
      return Response.json({ message: "not the installation token" }, { status: 401 });
    }
    const route = routes[`${entry.method} ${entry.path}`];
    return route === undefined ? Response.json({ message: "Not Found" }, { status: 404 }) : route(entry);
  };
  return { sent, send, tokensIssued: () => tokens };
}

function client(fake: ReturnType<typeof fakeGitHub>, now = () => NOW) {
  return createFixGitHub({ appId: "1234", privateKey: PRIVATE_KEY, fetch: fake.send, now });
}

describe("createFixGitHub", () => {
  it("should start the workflow on master with the inputs as an installation of the App, and answer its run", async () => {
    // Arrange
    const fake = fakeGitHub({
      "POST /repos/hmcts/cath-service/actions/workflows/ui-baseline-fix.yml/dispatches": () =>
        Response.json({ workflow_run_id: 99, run_url: "https://api.github.com/x", html_url: "https://github.com/hmcts/cath-service/actions/runs/99" })
    });

    // Act
    const started = await client(fake).dispatch({ "run-id": "r1", target: "shared" });

    // Assert
    expect(started).toEqual({ workflowRunId: 99, url: "https://github.com/hmcts/cath-service/actions/runs/99" });
    const dispatch = fake.sent.find((s) => s.path.endsWith("/dispatches"));
    expect(dispatch?.body).toEqual({ ref: "master", inputs: { "run-id": "r1", target: "shared" }, return_run_details: true });
    const issue = fake.sent.find((s) => s.path.endsWith("/access_tokens"));
    expect(issue?.body).toEqual({ repositories: ["cath-service"], permissions: { actions: "write", pull_requests: "read", metadata: "read" } });
  });

  it("should put the App's id in the JWT, for no longer than GitHub takes", async () => {
    // Arrange
    const fake = fakeGitHub({});

    // Act
    await client(fake).workflowRun(1);

    // Assert
    const jwt = fake.sent[0]?.authorization.replace(/^Bearer /, "") ?? "";
    const claims = JSON.parse(Buffer.from(jwt.split(".")[1] ?? "", "base64url").toString()) as { iss: string; iat: number; exp: number };
    expect(claims.iss).toBe("1234");
    expect(claims.exp - claims.iat).toBeLessThanOrEqual(10 * 60);
    expect(claims.iat).toBeLessThan(NOW / 1000);
  });

  it("should keep using an installation token until it is close to expiring", async () => {
    // Arrange
    const fake = fakeGitHub({});
    let now = NOW;
    const github = client(fake, () => now);

    // Act
    await github.workflowRun(1);
    await github.workflowRun(2);
    now += 56 * 60_000;
    await github.workflowRun(3);

    // Assert
    expect(fake.tokensIssued()).toBe(2);
  });

  it("should fail with GitHub's own message when it refuses, and when it does not say which run it started", async () => {
    // Arrange
    const refused = fakeGitHub({
      "POST /repos/hmcts/cath-service/actions/workflows/ui-baseline-fix.yml/dispatches": () =>
        Response.json({ message: "Workflow does not have 'workflow_dispatch' trigger" }, { status: 422 })
    });
    const silent = fakeGitHub({
      "POST /repos/hmcts/cath-service/actions/workflows/ui-baseline-fix.yml/dispatches": () => new Response(null, { status: 204 })
    });

    // Act / Assert
    await expect(client(refused).dispatch({})).rejects.toThrow("GitHub refused to start the fix (422: Workflow does not have 'workflow_dispatch' trigger)");
    await expect(client(silent).dispatch({})).rejects.toThrow("did not say which workflow run it is");
  });

  it("should read a workflow run, and answer none for one GitHub does not have", async () => {
    // Arrange
    const fake = fakeGitHub({
      "GET /repos/hmcts/cath-service/actions/runs/5": () => Response.json({ status: "completed", conclusion: "success", html_url: "https://github.com/run/5" })
    });

    // Act / Assert
    expect(await client(fake).workflowRun(5)).toEqual({ status: "completed", conclusion: "success", url: "https://github.com/run/5" });
    expect(await client(fake).workflowRun(6)).toBeNull();
  });

  it("should find the pull request on a fix's branch by its head", async () => {
    // Arrange
    const branch = "ui-baseline-fix/shared/run-r1";
    const fake = fakeGitHub({
      [`GET /repos/hmcts/cath-service/pulls?state=all&per_page=1&head=${encodeURIComponent(`hmcts:${branch}`)}`]: () =>
        Response.json([{ number: 4, html_url: "https://github.com/pull/4" }]),
      [`GET /repos/hmcts/cath-service/pulls?state=all&per_page=1&head=${encodeURIComponent("hmcts:other")}`]: () => Response.json([])
    });

    // Act / Assert
    expect(await client(fake).pullOnBranch(branch)).toEqual({ number: 4, url: "https://github.com/pull/4" });
    expect(await client(fake).pullOnBranch("other")).toBeNull();
  });

  it("should list the open fix pull requests with the targets their bodies name, leaving out issues", async () => {
    // Arrange
    const fake = fakeGitHub({
      "GET /repos/hmcts/cath-service/issues?state=open&per_page=100&labels=claude%3Aui-baseline-fix": () =>
        Response.json([
          { number: 4, html_url: "https://github.com/pull/4", body: "<!-- ui-baseline-fix: run=r1 targets=shared -->", pull_request: {} },
          { number: 5, html_url: "https://github.com/issues/5", body: "<!-- ui-baseline-fix: run=r1 targets=/search -->" }
        ])
    });

    // Act / Assert
    expect(await client(fake).openFixPulls()).toEqual([{ number: 4, url: "https://github.com/pull/4", targets: ["shared"] }]);
  });
});

describe("fixGitHub", () => {
  it("should have no client when this deployment names no vault for the App", async () => {
    expect(await fixGitHub({})).toBeUndefined();
  });

  it("should read the App's id and key from the vault it names, and try again after a refusal", async () => {
    // Arrange
    const read: string[] = [];
    let refuse = true;
    const reader = async ({ vault, secret }: { vault: string; secret: string }) => {
      read.push(`${vault}/${secret}`);
      if (refuse) {
        throw new Error(`could not read ${vault}/${secret}: the hub may not read it`);
      }
      return secret === FIX_APP_ID_SECRET ? "1234" : PRIVATE_KEY;
    };
    const env = { VISUAL_REGRESSION_FIX_VAULT: "dtsse-test-vault" };

    // Act / Assert
    await expect(fixGitHub(env, reader)).rejects.toThrow("the hub may not read it");
    refuse = false;
    expect(await fixGitHub(env, reader)).toBeDefined();
    expect(read).toEqual([`dtsse-test-vault/${FIX_APP_ID_SECRET}`, `dtsse-test-vault/${FIX_APP_ID_SECRET}`, `dtsse-test-vault/${FIX_APP_KEY_SECRET}`]);
  });
});
