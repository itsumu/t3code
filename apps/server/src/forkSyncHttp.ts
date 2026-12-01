// @effect-diagnostics nodeBuiltinImport:off -- detached helper must outlive the server; Effect's ChildProcess watches and reaps children.
/** Local-only trigger for the fork one-click updater. A shared header blocks unaware remote callers. */
import { HttpRouter, HttpServerRequest, HttpServerResponse } from "effect/http";
import * as Effect from "effect/Effect";
import * as NodeChildProcess from "node:child_process";
import * as NodePath from "node:path";

// Token travels in the query, not a custom header, so the cross-origin POST stays a
// "simple request" and never triggers a CORS preflight (OPTIONS) the route does not handle.
const SYNC_TOKEN = "t3-fork-local-only";
const REPO = process.env.T3_FORK_REPO ?? "C:/Users/zimuyi/AppData/Local/Temp/opencode/t3code-src";

export const layer = HttpRouter.add(
  "POST",
  "/api/fork-sync",
  Effect.gen(function* () {
    const request = yield* HttpServerRequest.HttpServerRequest;
    const token = new URLSearchParams(request.url.split("?", 2)[1] ?? "").get("token");
    if (token !== SYNC_TOKEN) {
      return HttpServerResponse.empty({ status: 404 });
    }
    const helper = NodePath.join(REPO, "scripts/fork-one-click.mjs");
    yield* Effect.sync(() => {
      const child = NodeChildProcess.spawn(process.execPath, [helper], {
        cwd: REPO,
        detached: true,
        stdio: "ignore",
      });
      child.unref();
    });
    return HttpServerResponse.empty({ status: 202 });
  }),
);
