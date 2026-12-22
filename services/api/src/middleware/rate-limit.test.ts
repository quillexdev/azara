import { describe, expect, it } from "vitest";
import { clientKey, createLimiter } from "./rate-limit.ts";

function limiterAt(limit: number, mostClients?: number) {
  const clock = { time: 1_000 };
  return { clock, ask: createLimiter(limit, () => clock.time, mostClients) };
}

describe("a limiter", () => {
  it("lets each client through as often as it may, and says how long to wait then", () => {
    const { clock, ask } = limiterAt(3);
    expect([ask("a"), ask("a"), ask("a")]).toEqual([0, 0, 0]);
    expect(ask("a")).toBe(60);
    expect(ask("b")).toBe(0);
    clock.time += 59_001;
    expect(ask("a")).toBe(1);
    clock.time += 998;
    expect(ask("a")).toBe(1);
    clock.time += 1;
    expect([ask("a"), ask("a"), ask("a"), ask("a")]).toEqual([0, 0, 0, 60]);
  });

  it("does not wait longer for somebody who keeps trying", () => {
    const { clock, ask } = limiterAt(1);
    ask("a");
    for (let i = 0; i < 59; i++) {
      clock.time += 1_000;
      expect(ask("a")).toBe(59 - i);
    }
    clock.time += 1_000;
    expect(ask("a")).toBe(0);
  });

  it("forgets the oldest client when there are too many, and nobody else", () => {
    const { ask } = limiterAt(1, 2);
    expect([ask("a"), ask("b"), ask("b")]).toEqual([0, 0, 60]);
    expect(ask("c")).toBe(0);
    expect(ask("c")).toBe(60);
    expect(ask("a")).toBe(0);
  });
});

describe("the key of a client", () => {
  it("is the address itself for IPv4", () => {
    expect(clientKey("203.0.113.7")).toBe("203.0.113.7");
    expect(clientKey("::ffff:203.0.113.7")).toBe("203.0.113.7");
    expect(clientKey("")).toBe("");
  });

  it("is the network for IPv6, however it is written", () => {
    const same = [
      "2001:db8:1:2::1", "2001:db8:1:2:ffff:ffff:ffff:ffff", "2001:0DB8:0001:0002:0:0:0:9", "2001:db8:1:2:3::", "2001:db8:1:2:0:0:192.0.2.1",
    ];
    for (const address of same) expect(clientKey(address)).toBe("2001:db8:1:2");
    expect(clientKey("2001:db8:1:3::1")).toBe("2001:db8:1:3");
    expect(clientKey("2001:db8::1")).toBe("2001:db8:0:0");
    expect(clientKey("::1")).toBe("0:0:0:0");
    expect(clientKey("fe80::1:2:3:4")).toBe("fe80:0:0:0");
  });
});
