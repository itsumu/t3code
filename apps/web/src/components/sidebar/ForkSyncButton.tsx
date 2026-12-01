/** Fork-only maintenance control: trigger the local one-click updater from the update button group. */
import { useState } from "react";
import { msg, useGT } from "gt-react";
import { RotateCwIcon } from "lucide-react";

import { m } from "../../i18n/messages";
import { ensureLocalApi } from "../../localApi";
import { toastManager } from "../ui/toast";

const SYNC_TOKEN = "t3-fork-local-only";

async function localHttpBaseUrl(): Promise<string | null> {
  const bootstraps = window.desktopBridge?.getLocalEnvironmentBootstraps() ?? [];
  return bootstraps.find((entry) => entry.httpBaseUrl !== null)?.httpBaseUrl ?? null;
}

export function ForkSyncButton() {
  const gt = useGT();
  const [pending, setPending] = useState(false);

  const run = async () => {
    if (pending) return;
    const confirmed = await ensureLocalApi().dialogs.confirm(
      gt(
        "Sync this fork with upstream, rebuild, then restart the app? The window will close and reopen automatically.",
      ),
      { initialFocus: "confirm" },
    );
    if (!confirmed) return;
    setPending(true);
    try {
      const base = await localHttpBaseUrl();
      if (base === null) throw new Error(m(msg("Local server URL is not available.")));
      const response = await fetch(new URL(`/api/fork-sync?token=${SYNC_TOKEN}`, base), {
        method: "POST",
      });
      if (!response.ok) throw new Error(m(msg("Fork sync request failed.")));
      toastManager.add({
        type: "info",
        title: m(msg("Fork sync started")),
        description: m(msg("The app will restart automatically when the update is ready.")),
      });
    } catch (error) {
      toastManager.add({
        type: "error",
        title: m(msg("Could not start fork sync")),
        description: error instanceof Error ? error.message : String(error),
      });
    } finally {
      setPending(false);
    }
  };

  return (
    <button
      type="button"
      aria-label={gt("Sync fork and restart")}
      disabled={pending}
      onClick={() => void run()}
      className="ml-1 inline-flex size-8 shrink-0 items-center justify-center rounded-full text-(--sidebar-icon-color) outline-hidden ring-ring transition-colors hover:bg-sidebar-row-hover hover:text-sidebar-foreground focus-visible:ring-2 focus-visible:ring-inset disabled:opacity-60"
    >
      <RotateCwIcon aria-hidden className="size-4" />
    </button>
  );
}
