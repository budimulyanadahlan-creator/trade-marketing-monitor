import { describe, it, expect, vi, beforeEach } from "vitest";

vi.mock("@/lib/supabase/server", () => ({ createClient: vi.fn() }));

import {
  getMyNotificationsAction,
  markNotificationReadAction,
  markAllNotificationsReadAction,
} from "./notifications";
import { createClient } from "@/lib/supabase/server";

type Call = { method: string; args: unknown[] };

/** Rantai query yang mencatat semua panggilan dan selesai dengan `result`. */
function makeChain(result: unknown, calls: Call[]) {
  const chain: Record<string, unknown> = {};
  for (const m of ["select", "eq", "is", "order", "limit", "update"]) {
    chain[m] = vi.fn((...args: unknown[]) => {
      calls.push({ method: m, args });
      return chain;
    });
  }
  chain.then = (resolve: (v: unknown) => void) => resolve(result);
  return chain;
}

function setup(userId: string | null, results: unknown[]) {
  const calls: Call[][] = [];
  let i = 0;
  const client = {
    auth: { getUser: vi.fn().mockResolvedValue({ data: { user: userId ? { id: userId } : null } }) },
    from: vi.fn(() => {
      const c: Call[] = [];
      calls.push(c);
      return makeChain(results[i++] ?? { error: null }, c);
    }),
  };
  vi.mocked(createClient).mockResolvedValue(client as never);
  return { client, calls };
}

beforeEach(() => vi.clearAllMocks());

describe("getMyNotificationsAction", () => {
  it("tanpa sesi: daftar kosong", async () => {
    setup(null, []);
    expect(await getMyNotificationsAction()).toEqual({ items: [], unreadCount: 0 });
  });

  it("mengembalikan daftar terbaru di atas dan jumlah belum dibaca", async () => {
    const items = [{ id: "n1" }, { id: "n2" }];
    const { calls } = setup("u1", [{ data: items }, { count: 3 }]);
    const res = await getMyNotificationsAction();
    expect(res).toEqual({ items, unreadCount: 3 });
    expect(calls[0]).toContainEqual({ method: "order", args: ["created_at", { ascending: false }] });
    expect(calls[1]).toContainEqual({ method: "is", args: ["read_at", null] });
  });
});

describe("markNotificationReadAction", () => {
  it("hanya mengubah read_at notifikasi itu milik pengguna", async () => {
    const { calls } = setup("u1", [{ error: null }]);
    expect(await markNotificationReadAction("n1")).toEqual({});
    const update = calls[0].find((c) => c.method === "update");
    expect(Object.keys(update!.args[0] as object)).toEqual(["read_at"]);
    expect(calls[0]).toContainEqual({ method: "eq", args: ["id", "n1"] });
    expect(calls[0]).toContainEqual({ method: "eq", args: ["user_id", "u1"] });
  });

  it("meneruskan error database", async () => {
    setup("u1", [{ error: { message: "boom" } }]);
    expect(await markNotificationReadAction("n1")).toEqual({ error: "boom" });
  });
});

describe("markAllNotificationsReadAction", () => {
  it("menandai semua yang belum dibaca milik pengguna", async () => {
    const { calls } = setup("u1", [{ error: null }]);
    expect(await markAllNotificationsReadAction()).toEqual({});
    expect(calls[0]).toContainEqual({ method: "eq", args: ["user_id", "u1"] });
    expect(calls[0]).toContainEqual({ method: "is", args: ["read_at", null] });
  });

  it("tanpa sesi ditolak", async () => {
    setup(null, []);
    expect(await markAllNotificationsReadAction()).toEqual({ error: "Unauthorized" });
  });
});
