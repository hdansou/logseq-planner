import { describe, expect, it } from "vitest";
import { bridgeClient, serveBridge } from "./frame-bridge";
import { memoryChannel } from "./ui/test-fakes";

const channel = memoryChannel;

describe("frame bridge", () => {
  it("answers a call with the handler's value", async () => {
    const open = channel();
    serveBridge(open(), "tok", { dq: async (q: unknown, n: unknown) => [[q, n]] });
    const c = bridgeClient(open(), "tok");
    expect(await c.call("dq", "[:find ?x]", 3)).toEqual([["[:find ?x]", 3]]);
  });

  it("rejects with the handler's error message", async () => {
    const open = channel();
    serveBridge(open(), "tok", { write: async () => { throw new Error("Read back failed"); } });
    await expect(bridgeClient(open(), "tok").call("write")).rejects.toThrow("Read back failed");
  });

  it("rejects an op the host does not serve", async () => {
    const open = channel();
    serveBridge(open(), "tok", {});
    await expect(bridgeClient(open(), "tok").call("eval", "x")).rejects.toThrow("Planner frame: unknown request eval");
  });

  it("ignores messages of another token (a frame left from an earlier Planner load)", async () => {
    const open = channel();
    serveBridge(open(), "new", { ping: () => "pong" });
    const old = bridgeClient(open(), "old", 50);
    await expect(old.call("ping")).rejects.toThrow("Planner is not answering");
  });

  it("two frames get their own answers", async () => {
    const open = channel();
    serveBridge(open(), "tok", { echo: async (x: unknown) => x });
    const [a, b] = [bridgeClient(open(), "tok"), bridgeClient(open(), "tok")];
    expect(await Promise.all([a.call("echo", 1), b.call("echo", 2), a.call("echo", 3)])).toEqual([1, 2, 3]);
  });

  it("broadcasts events to every client listening", async () => {
    const open = channel();
    const host = serveBridge(open(), "tok", {});
    const [a, b] = [bridgeClient(open(), "tok"), bridgeClient(open(), "tok")];
    const got: unknown[] = [];
    a.on("changed", (p) => got.push(["a", p]));
    const off = b.on("changed", (p) => got.push(["b", p]));
    host.broadcast("changed", 1);
    await new Promise((r) => setTimeout(r, 0));
    off();
    host.broadcast("changed", 2);
    await new Promise((r) => setTimeout(r, 0));
    expect(got).toEqual([["a", 1], ["b", 1], ["a", 2]]);
  });

  it("stop() ends serving", async () => {
    const open = channel();
    const host = serveBridge(open(), "tok", { ping: () => "pong" });
    host.stop();
    await expect(bridgeClient(open(), "tok", 50).call("ping")).rejects.toThrow("Planner is not answering");
  });
});
