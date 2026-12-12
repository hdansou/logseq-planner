import "@logseq/libs";
import "./ui/theme.css";
import "./ui/workspace.css";
import "./ui/timeline.css";
import "./ui/calendar.css";
import "./ui/agenda.css";
import "./ui/kanban.css";
import "./ui/matrix.css";
import { registerApp } from "./app";
import { frameParams, startFrame } from "./frame";
import type { Port } from "./frame-bridge";
import { appDeps } from "./sdk";

// N87: a Planner frame on a page has no SDK connection: it talks to the main frame over a BroadcastChannel.
const frame = frameParams(location.search);
if (frame) {
  void startFrame({ port: new BroadcastChannel(frame.channel) as unknown as Port, search: location.search, root: document.getElementById("app")!, doc: document }).catch(console.error);
}

// Keep main() minimal: registerApp defers every host registration (gotcha §18).
if (!frame) logseq
  .ready(async () => {
    // Dev-only load / refresh timings (src/dev-timings.ts, `window.__plannerTimings`). Dropped from builds.
    const timing = import.meta.env.DEV ? (await import("./dev-timings")).installTimings() : undefined;
    registerApp(appDeps(), document.getElementById("app")!, timing);
  })
  .catch(console.error);

// Dev-only: scripts/probe.mjs drives the SDK through this hook (docs/probes.md). Dropped from builds.
if (import.meta.env.DEV) void import("./dev-probe").then((m) => m.installProbeHook());
