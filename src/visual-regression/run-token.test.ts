import { describe, expect, it } from "vitest";
import { mintLaunchToken } from "../virtual-agents/launch-token.ts";
import { bearerToken, mintRunToken, runTokenMatches } from "./run-token.ts";

describe("mintRunToken and runTokenMatches", () => {
  it("should match a run token against the hash it was minted with", () => {
    // Arrange
    const { token, hash } = mintRunToken();

    // Act
    const matches = runTokenMatches(token, hash);

    // Assert
    expect(token).toMatch(/^ahr_[A-Za-z0-9_-]{43}$/);
    expect(matches).toBe(true);
  });

  it("should not match another run's token", () => {
    // Act
    const matches = runTokenMatches(mintRunToken().token, mintRunToken().hash);

    // Assert
    expect(matches).toBe(false);
  });

  it("should not match a launch token, even one with the stored hash", () => {
    // Arrange
    const launch = mintLaunchToken();

    // Act
    const matches = runTokenMatches(launch.token, launch.hash);

    // Assert
    expect(matches).toBe(false);
  });

  it("should not match once the run has ended and its hash is cleared", () => {
    // Act
    const matches = runTokenMatches(mintRunToken().token, null);

    // Assert
    expect(matches).toBe(false);
  });
});

describe("bearerToken", () => {
  it("should read the token of a bearer header", () => {
    expect(bearerToken(new Headers({ authorization: "Bearer ahr_abc" }))).toBe("ahr_abc");
  });

  it("should give null with no header, or a header of another scheme", () => {
    expect(bearerToken(new Headers())).toBeNull();
    expect(bearerToken(new Headers({ authorization: "Basic dXNlcjpwYXNz" }))).toBeNull();
  });
});
