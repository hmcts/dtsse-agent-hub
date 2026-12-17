import { describe, expect, it } from "vitest";
import { API, entraTokens, fakeApis, json, on, SECRETS, specFor } from "../service.test-helper.ts";
import { cathApi, cathToken, publish } from "./api.ts";

const METADATA = {
  contentDate: "2026-01-01T00:00:00",
  displayFrom: "2026-01-01T00:00:00",
  displayTo: "2026-02-01T00:00:00",
  type: "LIST",
  language: "ENGLISH",
  sensitivity: "PUBLIC",
  provenance: "MANUAL_UPLOAD"
};

describe("cathApi", () => {
  it("should send JSON to CaTH's API and give back its JSON, or null for a 204", async () => {
    // Arrange
    const apis = fakeApis(
      on("POST", API.cath, "/test-support/locations", () => json({ locationId: 7 })),
      on("DELETE", API.cath, "/test-support/locations", () => new Response(null, { status: 204 }))
    );
    const api = cathApi(`${API.cath}/`, apis.fetch);

    // Act
    const created = await api("POST", "/test-support/locations", { name: "court" });
    const removed = await api("DELETE", "/test-support/locations");

    // Assert
    expect(created).toEqual({ locationId: 7 });
    expect(removed).toBeNull();
    expect(apis.sent[0]?.body).toBe('{"name":"court"}');
    expect(apis.sent[1]?.body).toBeNull();
  });

  it("should say which call failed, with its status and the start of the answer", async () => {
    // Arrange
    const api = cathApi(API.cath, fakeApis().fetch);

    // Act
    const work = api("GET", "/test-support/list-types");

    // Assert
    await expect(work).rejects.toThrow("GET /test-support/list-types failed: 404 not found");
  });
});

describe("cathToken", () => {
  it("should ask Entra ID for a token for CaTH's own API client, scoped to itself", async () => {
    // Arrange
    const apis = fakeApis(entraTokens);

    // Act
    const token = await cathToken(specFor(), apis.fetch);

    // Assert
    expect(token).toBe(`token-${SECRETS.cath_api_client_id}`);
    expect(apis.sent[0]?.url.pathname).toBe(`/${SECRETS.cath_tenant}/oauth2/v2.0/token`);
    expect(new URLSearchParams(apis.sent[0]?.body as string).get("scope")).toBe(`${SECRETS.cath_api_client_id}/.default`);
  });
});

describe("publish", () => {
  it("should publish a list with its metadata as headers, as a source system does", async () => {
    // Arrange
    const apis = fakeApis(on("POST", API.cath, "/publication", () => json({ artefactId: "a1" }, 201)));

    // Act
    const published = await publish(apis.fetch, API.cath, "tok", {
      locationId: 91,
      listTypeName: "SJP_PUBLIC_LIST",
      metadata: METADATA,
      payload: Buffer.from("{}")
    });

    // Assert
    expect(published).toEqual({ artefactId: "a1" });
    const headers = apis.sent[0]?.headers;
    expect(headers?.get("authorization")).toBe("Bearer tok");
    expect(headers?.get("x-court-id")).toBe("91");
    expect(headers?.get("x-list-type")).toBe("SJP_PUBLIC_LIST");
    expect(headers?.get("x-display-to")).toBe("2026-02-01T00:00:00");
  });

  it("should fail with the API's status and answer when it refuses the list", async () => {
    // Arrange
    const apis = fakeApis(on("POST", API.cath, "/publication", () => new Response("invalid list", { status: 400 })));

    // Act
    const work = publish(apis.fetch, API.cath, "tok", { locationId: 91, listTypeName: "X", metadata: METADATA, payload: Buffer.from("{}") });

    // Assert
    await expect(work).rejects.toThrow("publication API 400: invalid list");
  });
});
