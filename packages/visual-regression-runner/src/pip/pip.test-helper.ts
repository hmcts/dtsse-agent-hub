import { API, type FakeApis, fakeApis, json, on, type Route, type SentRequest } from "../service.test-helper.ts";
import { type PipApi, pipApi } from "./api.ts";

/**
 * pip's data-management and account-management APIs as seeding uses them, in memory: what was created is listed back,
 * so a test can seed twice and see nothing duplicated. `routes` come first, to make one answer differently.
 */
export interface FakePip {
  api: PipApi;
  apis: FakeApis;
  state: FakePipState;
}

export interface FakePipState {
  accounts: { userId: string; email: string; roles: string; userProvenance: string; provenanceUserId?: string }[];
  subscriptions: { subscriptionId: string; userId: string; locationId: string }[];
  applications: { id: string; email: string; image: string }[];
  thirdParties: { userId: string; name: string }[];
  audits: { id: string; details: string; timestamp: string; userEmail: string }[];
  searchConfigs: Set<string>;
  published: SentRequest[];
}

export function fakePip(...routes: Route[]): FakePip {
  const state: FakePipState = { accounts: [], subscriptions: [], applications: [], thirdParties: [], audits: [], searchConfigs: new Set(), published: [] };
  let next = 1;
  const id = (prefix: string) => `${prefix}-${next++}`;
  const body = (request: SentRequest) => JSON.parse(request.body as string) as Record<string, unknown>;
  const apis = fakeApis(
    ...routes,
    on("POST", API.pipAccount, "/account/system-admin", () => json({ userId: "admin-1" })),
    on("POST", API.pipData, "/locations/upload", () => json({})),
    on("GET", API.pipData, /^\/publication\/search\/config\//, (request) =>
      state.searchConfigs.has(decodeURIComponent(request.url.pathname.split("/").at(-1) as string)) ? json({}) : json({}, 404)
    ),
    on("POST", API.pipData, "/publication/search/config", (request) => {
      state.searchConfigs.add(body(request).listType as string);
      return json({}, 201);
    }),
    on("POST", API.pipData, /^\/publication(\/non-strategic)?$/, (request) => {
      state.published.push(request);
      return json({ artefactId: id("artefact") }, 201);
    }),
    on("GET", API.pipAccount, "/account/all", (request) =>
      json({ content: state.accounts.filter((account) => account.email.toLowerCase() === request.url.searchParams.get("email")?.toLowerCase()) })
    ),
    on("GET", API.pipAccount, /^\/subscription\/user\//, (request) => {
      const userId = request.url.pathname.split("/").at(-1);
      return json({ locationSubscriptions: state.subscriptions.filter((subscription) => subscription.userId === userId) });
    }),
    on("GET", API.pipData, /^\/locations\/\d+$/, (request) => json({ name: `court ${request.url.pathname.split("/").at(-1)}` })),
    on("POST", API.pipAccount, "/subscription", (request) => {
      const sent = body(request);
      state.subscriptions.push({ subscriptionId: id("subscription"), userId: sent.userId as string, locationId: sent.searchValue as string });
      return json({}, 201);
    }),
    on("GET", API.pipAccount, "/application", () => json(state.applications)),
    on("POST", API.pipAccount, "/application", (request) => {
      const created = { id: id("applicant"), email: (request.body as FormData).get("email") as string, image: id("image") };
      state.applications.push(created);
      return json(created, 201);
    }),
    on("GET", API.pipAccount, /^\/account\/provenance\/THIRD_PARTY\//, (request) => {
      const found = state.accounts.find((account) => account.provenanceUserId === request.url.pathname.split("/").at(-1));
      return found ? json(found) : json({}, 404);
    }),
    on("POST", API.pipAccount, "/account/add/pi", (request) => {
      const [sent] = JSON.parse(request.body as string) as Record<string, string>[];
      state.accounts.push({
        userId: id("user"),
        email: sent?.email as string,
        roles: sent?.roles as string,
        userProvenance: "THIRD_PARTY",
        provenanceUserId: sent?.provenanceUserId as string
      });
      return json({ CREATED_ACCOUNTS: [] }, 201);
    }),
    on("GET", API.pipAccount, "/third-party", () => json(state.thirdParties)),
    on("POST", API.pipAccount, "/third-party", (request) => {
      state.thirdParties.push({ userId: id("subscriber"), name: body(request).name as string });
      return json({}, 201);
    }),
    on("GET", API.pipAccount, "/audit", () => json({ content: state.audits })),
    on("POST", API.pipAccount, "/audit", (request) => {
      const sent = body(request);
      const created = { id: id("audit"), details: sent.details as string, timestamp: "2026-12-11T10:15:30.123Z", userEmail: sent.userEmail as string };
      state.audits.push(created);
      return json(created, 201);
    })
  );
  return { api: pipApi({ data: API.pipData, account: API.pipAccount }, { data: "d", account: "a" }, apis.fetch), apis, state };
}
