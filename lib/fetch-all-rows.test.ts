import { describe, expect, it } from "vitest";
import { fetchAllRows } from "./fetch-all-rows";

function fakeQuery(total: number, { failAt }: { failAt?: number } = {}) {
  const calls: { ranges: [number, number][]; orders: string[] } = { ranges: [], orders: [] };
  let range: [number, number] = [0, 999];
  const q = {
    order(column: string) {
      calls.orders.push(column);
      return q;
    },
    range(from: number, to: number) {
      range = [from, to];
      calls.ranges.push(range);
      return q;
    },
    then<R>(resolve: (v: { data: number[] | null; error: { message: string } | null }) => R) {
      const [from, to] = range;
      if (failAt !== undefined && from >= failAt) return Promise.resolve(resolve({ data: null, error: { message: "boom" } }));
      const data = Array.from({ length: Math.max(0, Math.min(to, total - 1) - from + 1) }, (_, i) => from + i);
      return Promise.resolve(resolve({ data, error: null }));
    },
  };
  return { q, calls };
}

describe("fetchAllRows", () => {
  it("mengambil lebih dari 1.000 baris lewat beberapa halaman", async () => {
    const { q, calls } = fakeQuery(2009);
    const { data, error } = await fetchAllRows<number>(q);
    expect(error).toBeNull();
    expect(data).toHaveLength(2009);
    expect(data[2008]).toBe(2008);
    expect(calls.ranges).toEqual([[0, 999], [1000, 1999], [2000, 2999]]);
    expect(calls.orders).toEqual(["id"]);
  });

  it("tepat kelipatan ukuran halaman berhenti setelah halaman kosong", async () => {
    const { q, calls } = fakeQuery(4);
    const { data } = await fetchAllRows<number>(q, { pageSize: 2 });
    expect(data).toEqual([0, 1, 2, 3]);
    expect(calls.ranges).toHaveLength(3);
  });

  it("mengembalikan error dari halaman yang gagal", async () => {
    const { q } = fakeQuery(5000, { failAt: 1000 });
    const { data, error } = await fetchAllRows<number>(q);
    expect(error?.message).toBe("boom");
    expect(data).toHaveLength(1000);
  });

  it("tanpa penentu urutan bila tieBreaker null", async () => {
    const { q, calls } = fakeQuery(3);
    await fetchAllRows<number>(q, { tieBreaker: null });
    expect(calls.orders).toEqual([]);
  });
});
