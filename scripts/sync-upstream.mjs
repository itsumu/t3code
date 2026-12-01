/** Keep the fork branch rebased on upstream main, resolving GT catalogs, verifying, and repacking the client. */
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeOS from "node:os";
import * as NodeURL from "node:url";

const ROOT = NodePath.resolve(NodePath.dirname(NodeURL.fileURLToPath(import.meta.url)), "..");
const APP = NodePath.join(ROOT, "apps/web");
const CATALOG_PREFIX = "apps/web/src/i18n/translations/";
const BRANCH = process.env.T3_SYNC_BRANCH ?? "feat/per-turn-token-tps";
const DIST = NodePath.join(APP, "dist");
const SERVER_DIST = NodePath.join(ROOT, "apps/server/dist");
const PACKER = NodePath.join(ROOT, "scripts/pack-web-dist.mjs");
const ASAR_BAK =
  process.env.T3_ASAR_BACKUP ??
  "C:/Users/zimuyi/AppData/Local/Programs/t3code/resources/server.asar.bak";
const ARTIFACT =
  process.env.T3_PATCHED_ASAR ??
  NodePath.join(NodeOS.tmpdir(), "opencode", "server.asar.web-dist-patched");

const argv = new Set(process.argv.slice(2));
const CHECK = argv.has("--check");
const SELFTEST = argv.has("--selftest");

function git(args, opts = {}) {
  const r = NodeChildProcess.spawnSync("git", args, {
    cwd: ROOT,
    encoding: "utf8",
    maxBuffer: 20_000_000,
    env: { ...process.env, GIT_EDITOR: "true" },
    ...opts,
  });
  if (r.status !== 0) {
    const err = new Error(
      `git ${args.join(" ")} failed (${r.status})\n${r.stdout ?? ""}${r.stderr ?? ""}`,
    );
    err.result = r;
    throw err;
  }
  return (r.stdout ?? "").trim();
}

function pnpm(args) {
  // Windows: pnpm is a .cmd shim; run through cmd.exe /c (no shell:true, so no deprecation warning).
  const r = NodeChildProcess.spawnSync(
    process.env.ComSpec ?? "cmd.exe",
    ["/d", "/c", "pnpm", ...args],
    {
      cwd: ROOT,
      encoding: "utf8",
      maxBuffer: 20_000_000,
    },
  );
  if (r.status !== 0) {
    throw new Error(
      `pnpm ${args.join(" ")} failed\n${(r.stdout ?? "").slice(-4000)}\n${(r.stderr ?? "").slice(-2000)}`,
    );
  }
  return (r.stdout ?? "").trim();
}

function node(script, args = []) {
  const r = NodeChildProcess.spawnSync(process.execPath, [script, ...args], {
    cwd: ROOT,
    encoding: "utf8",
    maxBuffer: 20_000_000,
  });
  if (r.status !== 0)
    throw new Error(`node ${script} failed\n${r.stdout ?? ""}\n${r.stderr ?? ""}`);
  return (r.stdout ?? "").trim();
}

/** 3-way merge: upstream wins shared keys, our additions/translations are kept, upstream deletions stand. */
export function mergeCatalog(base, ours, theirs) {
  const b = base ?? {};
  const out = { ...ours };
  for (const [key, value] of Object.entries(theirs ?? {})) {
    const inBase = key in b;
    const inOurs = key in (ours ?? {});
    if (!inBase && !inOurs) {
      out[key] = value;
      continue;
    }
    if (inBase && !inOurs) continue;
    const sameAsBase = JSON.stringify(value) === JSON.stringify(b[key]);
    const upstreamUntouched = JSON.stringify(ours?.[key]) === JSON.stringify(b[key]);
    if (!sameAsBase && upstreamUntouched) out[key] = value;
  }
  return out;
}

function selftest() {
  const base = { k1: "A", k2: "B" };
  const upstream = { k1: "A2", k2: "B", k3: "C" };
  const ours = { k1: "A", k2: "B", mine: "输入" };
  const merged = mergeCatalog(base, upstream, ours);
  const expected = { k1: "A2", k2: "B", k3: "C", mine: "输入" };
  if (JSON.stringify(merged) !== JSON.stringify(expected)) {
    throw new Error(
      `selftest failed:\n got ${JSON.stringify(merged)}\nwant ${JSON.stringify(expected)}`,
    );
  }
  console.log("selftest OK:", JSON.stringify(merged));
}

function readStage(stage, file) {
  const text = git(["show", `:${stage}:${file}`]);
  try {
    return JSON.parse(text);
  } catch (e) {
    throw new Error(`stage ${stage} of ${file} is not valid JSON (${text.length} chars)`, {
      cause: e,
    });
  }
}

function resolveCatalogConflicts() {
  const unmerged = git(["diff", "--name-only", "--diff-filter=U"]).split("\n").filter(Boolean);
  const nonCatalog = unmerged.filter((f) => !f.startsWith(CATALOG_PREFIX) || !f.endsWith(".json"));
  if (nonCatalog.length > 0) {
    throw new Error(`non-catalog conflicts need manual resolution: ${nonCatalog.join(", ")}`);
  }
  for (const file of unmerged) {
    const base = readStage(1, file);
    const ours = readStage(2, file);
    const theirs = readStage(3, file);
    const merged = mergeCatalog(base, ours, theirs);
    NodeFS.writeFileSync(NodePath.join(ROOT, file), JSON.stringify(merged, null, 2) + "\n");
    git(["add", "--", file]);
    console.log(`  merged catalog ${file} (${Object.keys(merged).length} keys)`);
  }
  return unmerged.length;
}

function finishRebase() {
  for (let i = 0; i < 20; i += 1) {
    try {
      git(["rebase", "--continue"]);
      return;
    } catch (e) {
      const out = `${e.result?.stdout ?? ""}${e.result?.stderr ?? ""}`;
      if (!/CONFLICT|could not apply|Resolve all conflicts/i.test(out)) throw e;
      const n = resolveCatalogConflicts();
      if (n === 0) throw new Error("rebase still in conflict but no unmerged files", { cause: e });
    }
  }
  throw new Error("rebase did not finish after 20 conflict rounds");
}

function verify() {
  console.log("verifying: i18n:check");
  console.log(pnpm(["i18n:check"]).split("\n").slice(-2).join("\n"));
  console.log("verifying: typecheck");
  const tc = pnpm(["typecheck"]);
  console.log(
    tc
      .split("\n")
      .filter((l) => /successful|Command failed/.test(l))
      .slice(-2)
      .join("\n"),
  );
  console.log("verifying: unit test");
  const t = pnpm([
    "--filter",
    "@t3tools/web",
    "exec",
    "vp",
    "test",
    "run",
    "src/lib/turnTokenStats.test.ts",
  ]);
  console.log(
    t
      .split("\n")
      .filter((l) => /Test Files|Tests /.test(l))
      .join("\n"),
  );
  console.log("verifying: lint");
  const l = pnpm(["exec", "vp", "lint", "--no-error-on-unmatched-pattern"]);
  const lintErrors = l.split("\n").filter((x) => /\berror\b/.test(x));
  if (lintErrors.length) throw new Error(`lint errors:\n${lintErrors.join("\n")}`);
  console.log("  lint clean");
  console.log("verifying: knip");
  console.log(pnpm(["exec", "vp", "run", "knip:check"]).split("\n").slice(-2).join("\n"));
  console.log("building web client");
  const b = pnpm(["--filter", "@t3tools/web", "build"]);
  console.log(
    b
      .split("\n")
      .filter((x) => /built in/.test(x))
      .join("\n"),
  );
  console.log("building server bundle");
  pnpm(["--filter", "t3", "build:bundle"]);
  console.log("repacking server.asar (client + full server dist)");
  console.log(node(PACKER, [ASAR_BAK, DIST, ARTIFACT, SERVER_DIST]));
}

function main() {
  if (SELFTEST) return selftest();

  const dirty = git(["status", "--porcelain"]);
  if (dirty) throw new Error(`working tree dirty, commit or stash first:\n${dirty}`);
  const current = git(["branch", "--show-current"]);
  if (current !== BRANCH) throw new Error(`expected branch ${BRANCH}, on ${current}`);

  console.log("fetching upstream...");
  git(["fetch", "origin", "main"]);
  const behind = Number(git(["rev-list", "--count", "HEAD..origin/main"]));
  const ahead = Number(git(["rev-list", "--count", "origin/main..HEAD"]));
  console.log(`behind=${behind} ahead=${ahead}`);
  console.log(`HEAD=${git(["rev-parse", "HEAD"])}`);

  if (CHECK) {
    const r = NodeChildProcess.spawnSync(
      "git",
      ["merge-tree", "--write-tree", "origin/main", "HEAD"],
      {
        cwd: ROOT,
        encoding: "utf8",
      },
    );
    const tree = `${r.stdout ?? ""}${r.stderr ?? ""}`;
    const conflicts = tree
      .split("\n")
      .filter((l) => /^\S+\s+\S+\s+[123]\s+/.test(l))
      .map((l) => l.split(/\s+/).at(-1))
      .filter((f, i, a) => a.indexOf(f) === i);
    console.log(`expected conflict files (${conflicts.length}):`);
    for (const f of conflicts) console.log(`  ${f}`);
    return;
  }

  if (behind === 0) {
    console.log("already up to date, running verification + repack only");
    verify();
    return;
  }

  console.log(`rebasing ${BRANCH} onto latest origin/main...`);
  try {
    git(["rebase", "origin/main"]);
  } catch (e) {
    const out = `${e.result?.stdout ?? ""}${e.result?.stderr ?? ""}`;
    if (!/CONFLICT|could not apply|Resolve all conflicts/i.test(out)) throw e;
    console.log("  resolving catalog conflicts...");
    resolveCatalogConflicts();
    finishRebase();
  }
  console.log(`rebase done, HEAD=${git(["rev-parse", "HEAD"])}`);
  verify();
  console.log(`\nSync complete. Artifact: ${ARTIFACT}`);
  console.log(
    "To apply: Copy-Item <artifact> <installed server.asar> -Force, then restart via explorer.exe",
  );
  console.log("Push with: git push --force-with-lease myfork " + BRANCH);
  console.log(
    `(PR is closed; force-push is safe. Remote head was ${git(["ls-remote", "myfork", `refs/heads/${BRANCH}`]).split("\t")[0]})`,
  );
}

if (import.meta.main) {
  try {
    main();
  } catch (e) {
    console.error(`FAILED: ${e.message}`);
    console.error("If a rebase is in progress: git rebase --abort to restore.");
    process.exit(1);
  }
}
