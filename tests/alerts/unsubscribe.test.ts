import { describe, expect, it } from "vitest";
import { readUnsubscribeToken, unsubscribeToken } from "@/lib/alerts/unsubscribe";

const SECRET = "test-secret-not-a-real-one";

describe("unsubscribe tokens", () => {
  it("round-trips a user id", () => {
    const t = unsubscribeToken("user_2abcDEF", SECRET)!;
    expect(t).toMatch(/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]{32}$/);
    expect(readUnsubscribeToken(t, SECRET)).toBe("user_2abcDEF");
  });

  it("rejects tampering, another secret and junk", () => {
    const t = unsubscribeToken("user_a", SECRET)!;
    const other = unsubscribeToken("user_b", SECRET)!;
    const forged = `${other.split(".")[0]}.${t.split(".")[1]}`;
    expect(readUnsubscribeToken(forged, SECRET)).toBeNull();
    expect(readUnsubscribeToken(t, "another-secret")).toBeNull();
    expect(readUnsubscribeToken("nope", SECRET)).toBeNull();
    expect(readUnsubscribeToken(undefined, SECRET)).toBeNull();
    expect(readUnsubscribeToken("x".repeat(400), SECRET)).toBeNull();
  });

  it("cannot sign without a secret", () => {
    expect(unsubscribeToken("user_a", "")).toBeNull();
    expect(readUnsubscribeToken(unsubscribeToken("user_a", SECRET), "")).toBeNull();
  });
});
