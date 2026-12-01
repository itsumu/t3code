/** Detached one-click fork update: run the sync pipeline, then swap server.asar and relaunch the app. */
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeOS from "node:os";
import * as NodeURL from "node:url";

const ROOT = NodePath.resolve(NodePath.dirname(NodeURL.fileURLToPath(import.meta.url)), "..");
const INSTALL = process.env.T3_INSTALL_DIR ?? "C:/Users/zimuyi/AppData/Local/Programs/t3code";
// PowerShell's Get-Process.Path is backslash-separated; -like does not normalize slashes.
const INSTALL_PS = INSTALL.replace(/\//g, "\\");
const RESOURCES = NodePath.join(INSTALL, "resources");
const EXE = NodePath.join(INSTALL, "T3 Code (Nightly).exe");
const ASAR = NodePath.join(RESOURCES, "server.asar");
const ARTIFACT =
  process.env.T3_PATCHED_ASAR ??
  NodePath.join(NodeOS.tmpdir(), "opencode", "server.asar.web-dist-patched");
const SYNC = NodePath.join(ROOT, "scripts/sync-upstream.mjs");
const LOG = NodePath.join(NodeOS.tmpdir(), "opencode", "fork-one-click.log");
const DRY_RUN = process.argv.includes("--dry-run");
const APPLY_ONLY = process.argv.includes("--apply-only");

function log(line) {
  const text = `[${new Date().toISOString()}] ${line}\n`;
  NodeFS.appendFileSync(LOG, text);
  process.stdout.write(text);
}

function run(cmd, args, opts = {}) {
  const r = NodeChildProcess.spawnSync(cmd, args, {
    encoding: "utf8",
    maxBuffer: 20_000_000,
    ...opts,
  });
  if (r.status !== 0) {
    throw new Error(
      `${cmd} ${args.join(" ")} failed (${r.status})\n${(r.stdout ?? "").slice(-3000)}\n${(r.stderr ?? "").slice(-2000)}`,
    );
  }
  return (r.stdout ?? "").trim();
}

/** PowerShell is used for process listing/killing and window-title checks on Windows. */
function ps(script) {
  return run("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", script]);
}

function validate() {
  const required = [SYNC, ASAR, EXE, ARTIFACT];
  for (const p of required) {
    if (!NodeFS.existsSync(p)) throw new Error(`missing required path: ${p}`);
  }
  log(`repo=${ROOT}`);
  log(`artifact=${ARTIFACT} (${NodeFS.statSync(ARTIFACT).size} bytes)`);
  log(`installed asar=${ASAR}`);
  log(`exe=${EXE}`);
}

function syncPipeline() {
  log("running sync-upstream.mjs (fetch / rebase / verify / build / pack)");
  const out = run(process.execPath, [SYNC], { cwd: ROOT });
  log(out.split("\n").slice(-12).join("\n"));
  if (!NodeFS.existsSync(ARTIFACT)) throw new Error("sync finished but patched asar is missing");
  log(`artifact ready (${NodeFS.statSync(ARTIFACT).size} bytes)`);
}

function killApp() {
  const escaped = INSTALL_PS.replace(/'/g, "''");
  ps(
    `Get-Process | Where-Object { try { $_.Path -like '${escaped}*' } catch { $false } } | ` +
      `ForEach-Object { Stop-Process -Id $_.Id -Force -ErrorAction SilentlyContinue }`,
  );
  log("stopped app processes");
}

function swapAsar() {
  NodeFS.copyFileSync(ARTIFACT, ASAR);
  log(`replaced ${ASAR}`);
}

function relaunch() {
  // explorer.exe gives ShellExecute semantics; launching the exe directly is swallowed by the
  // single-instance lock (ExitCode 0, no window).
  const escaped = EXE.replace(/'/g, "''");
  ps(`Start-Process explorer.exe -ArgumentList '"${escaped}"'`);
  log("relaunch requested via explorer.exe");
}

function verifyWindow() {
  for (let i = 0; i < 20; i += 1) {
    const title = ps(
      `Get-Process | Where-Object { try { $_.Path -like '${INSTALL_PS.replace(/'/g, "''")}*' -and $_.MainWindowTitle } catch { $false } } | ` +
        `Select-Object -First 1 -ExpandProperty MainWindowTitle`,
    );
    if (title) {
      log(`window verified: ${title}`);
      return;
    }
    run("powershell.exe", ["-NoProfile", "-Command", "Start-Sleep -Seconds 2"]);
  }
  throw new Error("app window did not appear after relaunch");
}

function main() {
  NodeFS.mkdirSync(NodePath.dirname(LOG), { recursive: true });
  validate();
  if (DRY_RUN) {
    log(
      "DRY RUN: would run sync -> kill app -> copy artifact -> explorer relaunch -> verify window",
    );
    return;
  }
  if (APPLY_ONLY) {
    log("APPLY ONLY: using existing artifact, skipping sync pipeline");
  } else {
    syncPipeline();
  }
  killApp();
  run("powershell.exe", ["-NoProfile", "-Command", "Start-Sleep -Seconds 12"]);
  swapAsar();
  relaunch();
  run("powershell.exe", ["-NoProfile", "-Command", "Start-Sleep -Seconds 3"]);
  verifyWindow();
  log("one-click fork update complete");
}

if (import.meta.main) {
  try {
    main();
  } catch (e) {
    log(`FAILED: ${e.message}`);
    process.exit(1);
  }
}
