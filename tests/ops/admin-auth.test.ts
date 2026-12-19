import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Admin data is locked at the data layer (lib/admin/guard.ts assertAdmin), and every console page checks for itself:
 * Next can skip a layout on an RSC request whose router-state header claims the client already has that segment, so
 * the (panel) layout's check alone is not enough.
 */

const h = vi.hoisted(() => ({
  db: vi.fn(),
  sessionUser: vi.fn(),
  cookie: { value: undefined as string | undefined },
}));

vi.mock("next/headers", () => ({ cookies: async () => ({ get: () => (h.cookie.value ? { value: h.cookie.value } : undefined) }) }));
vi.mock("next/navigation", () => ({
  redirect: (url: string) => {
    throw new Error(`REDIRECT ${url}`);
  },
}));
vi.mock("@/lib/auth", () => ({
  sessionUser: h.sessionUser,
  isAdminEmail: (email: string | null | undefined) => Boolean(email) && (process.env.ADMIN_EMAILS ?? "").split(",").includes(String(email)),
}));
vi.mock("@/lib/db", async () => ({ db: h.db, hasDatabase: () => true, schema: await vi.importActual("@/lib/db/schema") }));
vi.mock("@/lib/entitlements", () => ({ LIVE_STATUSES: ["active", "trialing", "past_due"] }));

/** A drizzle-shaped stand-in: every builder method chains, awaiting it resolves `result`; calls are logged. */
function fakeDb(result: unknown, log: { method: string; args: unknown[] }[]) {
  const p: unknown = new Proxy(function () {}, {
    get(_t, prop) {
      if (prop === "then") return (ok: (v: unknown) => unknown, bad: (e: unknown) => unknown) => Promise.resolve(result).then(ok, bad);
      return (...args: unknown[]) => {
        log.push({ method: String(prop), args });
        return p;
      };
    },
  });
  return p;
}

const PANEL = join(process.cwd(), "src/app/admin/(panel)");

function pages(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) return pages(p);
    return name === "page.tsx" ? [p] : [];
  });
}

describe("every admin page checks the admin itself", () => {
  const files = pages(PANEL);

  it("finds the console pages", () => {
    expect(files.length).toBeGreaterThanOrEqual(9);
  });

  it.each(files.map((f) => [f.slice(PANEL.length) || "/page.tsx", f]))("%s calls requireAdmin before anything else", (_name, file) => {
    const src = readFileSync(file, "utf8");
    expect(src).toMatch(/import \{[^}]*\brequireAdmin\b[^}]*\} from "@\/lib\/admin\/guard"/);
    const body = src.slice(src.search(/export default async function \w+\([^)]*\)[^{]*\{/));
    const firstAwait = body.match(/await\s+([\w.]+)\(/);
    expect(firstAwait?.[1]).toBe("requireAdmin");
  });

  it("the panel layout checks too", () => {
    expect(readFileSync(join(PANEL, "layout.tsx"), "utf8")).toMatch(/await requireAdmin\(/);
  });
});

describe("lib/admin queries and actions refuse without an admin", () => {
  beforeEach(() => {
    h.cookie.value = undefined;
    h.sessionUser.mockReset();
    h.db.mockReset();
    h.db.mockImplementation(() => {
      throw new Error("database touched");
    });
    vi.stubEnv("ADMIN_EMAILS", "owner@example.com");
    vi.stubEnv("ADMIN_SESSION_SECRET", "test-secret");
  });
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("every exported query throws AdminAuthError for a signed-in member who is not an admin, before any database call", async () => {
    h.sessionUser.mockResolvedValue({ id: "user_1", email: "member@example.com" });
    const { AdminAuthError } = await import("@/lib/admin/guard");
    const queries = await import("@/lib/admin/queries");
    const fns = Object.entries(queries).filter(([, v]) => typeof v === "function") as [string, (...a: unknown[]) => Promise<unknown>][];
    expect(fns.length).toBeGreaterThanOrEqual(20);
    for (const [name, fn] of fns) {
      await expect(fn(), name).rejects.toBeInstanceOf(AdminAuthError);
    }
    expect(h.db).not.toHaveBeenCalled();
  });

  it("every exported action throws AdminAuthError for a signed-out visitor, before any database call", async () => {
    h.sessionUser.mockResolvedValue(null);
    const { AdminAuthError } = await import("@/lib/admin/guard");
    const actions = await import("@/lib/admin/actions");
    const fns = Object.entries(actions).filter(([k, v]) => typeof v === "function" && /^[a-z]/.test(k)) as [string, (...a: unknown[]) => Promise<unknown>][];
    expect(fns.length).toBeGreaterThanOrEqual(7);
    for (const [name, fn] of fns) {
      await expect(fn({}, { via: "password", email: null }), name).rejects.toBeInstanceOf(AdminAuthError);
    }
    expect(h.db).not.toHaveBeenCalled();
  });

  it("a forged password cookie is not a session", async () => {
    h.cookie.value = "9999999999.forged";
    h.sessionUser.mockResolvedValue(null);
    const { assertAdmin, requireAdmin } = await import("@/lib/admin/guard");
    await expect(assertAdmin()).rejects.toThrow("admin session required");
    await expect(requireAdmin("/admin/users")).rejects.toThrow("REDIRECT /admin/login?next=%2Fadmin%2Fusers");
  });

  it("lets the password session and an ADMIN_EMAILS account through", async () => {
    const { signAdminToken } = await import("@/lib/admin/session");
    const { assertAdmin } = await import("@/lib/admin/guard");
    h.cookie.value = await signAdminToken("test-secret");
    await expect(assertAdmin()).resolves.toEqual({ via: "password", email: null });
    h.cookie.value = undefined;
    h.sessionUser.mockResolvedValue({ id: "user_2", email: "owner@example.com" });
    await expect(assertAdmin()).resolves.toEqual({ via: "clerk", email: "owner@example.com" });
  });
});

describe("comp resets the trial notice", () => {
  beforeEach(() => {
    vi.stubEnv("ADMIN_EMAILS", "owner@example.com");
    h.cookie.value = undefined;
    h.sessionUser.mockReset();
    h.sessionUser.mockResolvedValue({ id: "user_2", email: "owner@example.com" });
  });
  afterEach(() => vi.unstubAllEnvs());

  it("comp clears trialNoticeAt so the comp gets its own 'Pro ends tomorrow' email; end_comp leaves it", async () => {
    const log: { method: string; args: unknown[] }[] = [];
    h.db.mockReset();
    h.db.mockImplementation(() => fakeDb([{ id: "user_9", email: "m@example.com", trialEndsAt: null }], log));
    const { userAction } = await import("@/lib/admin/actions");
    const who = { via: "clerk" as const, email: "owner@example.com" };

    await userAction({ action: "comp", userId: "user_9", days: 30 }, who);
    const compSet = log.find((c) => c.method === "set")?.args[0] as Record<string, unknown>;
    expect(compSet).toHaveProperty("trialNoticeAt", null);
    expect(compSet.trialEndsAt).toBeInstanceOf(Date);

    log.length = 0;
    await userAction({ action: "end_comp", userId: "user_9" }, who);
    const endSet = log.find((c) => c.method === "set")?.args[0] as Record<string, unknown>;
    expect(endSet).not.toHaveProperty("trialNoticeAt");
  });
});
