import * as v from "valibot";
import { IS_CHROMIUM } from "../utils/chromium";
import { pruneBackendPermissions } from "../utils/backend-permissions";
import { getSettings } from "../utils/settings";
import { KINDLE_PERMISSION, kindleAddress, type KindleReply } from "../utils/kindle";
import { isStorageStopped, showStorageDiagnostic } from "../utils/storage-diagnostics-ui";

export async function initializeKindle(): Promise<(() => Promise<void>) | undefined> {
  if (!IS_CHROMIUM || (await browser.runtime.getPlatformInfo()).os !== "win") return;
  const section = document.getElementById("kindle");
  const address = document.querySelector<HTMLInputElement>("#kindle-address");
  const enable = document.querySelector<HTMLButtonElement>("#enable-helper");
  const reload = document.querySelector<HTMLButtonElement>("#reload-pouch");
  const connect = document.querySelector<HTMLButtonElement>("#connect-gmail");
  const disconnect = document.querySelector<HTMLButtonElement>("#disconnect-gmail");
  const status = document.getElementById("kindle-status");
  if (!section || !address || !enable || !reload || !connect || !disconnect) return;
  section.hidden = false;
  let state: KindleReply = {};
  let allowed = false;
  let busy = false;

  function show(text: string, error = false) {
    if (!status || isStorageStopped()) return;
    status.textContent = text;
    status.className = error ? "error" : "";
  }

  const render = () => {
    if (isStorageStopped()) return;
    const ready = allowed && state.helperReady;
    enable.hidden = allowed;
    enable.disabled = busy || (!state.owner && !state.connected);
    reload.hidden = !allowed || !!state.helperReady;
    address.disabled = busy || !!state.connected || !state.owner || !ready;
    connect.hidden = !!state.connected || !ready;
    connect.disabled = address.disabled;
    disconnect.hidden = !state.connected || !ready;
    disconnect.disabled = busy;
    if (state.connected) address.value = state.recipient ?? "";
    if (!reload.hidden)
      show(
        "Save any changes, then reload Pouch to activate the permission. Reopen Settings to continue.",
      );
    else if (!allowed && (state.owner || state.connected))
      show("Allow Pouch to communicate with the Windows helper to manage Gmail access.");
    else if (state.sender)
      show(`Connected as ${state.sender}. Disconnect to change accounts or recipients.`);
    else if (state.connected)
      show("Connected for another Pouch account. Disconnect before switching.");
    else if (!state.owner)
      show("Save a service that keeps local article copies to enable Kindle delivery.");
    else show("This connection applies to the saved Pouch account on this computer.");
  };

  const refresh = async () => {
    if (busy || isStorageStopped()) return;
    const [reply, granted] = await Promise.all([
      browser.runtime.sendMessage({ type: "getKindleStatus" }) as Promise<KindleReply>,
      browser.permissions.contains(KINDLE_PERMISSION),
    ]);
    if (showStorageDiagnostic(reply) || isStorageStopped()) return;
    if (!reply?.success) {
      show(reply?.error ?? "Cannot read Kindle settings. Reopen Settings.", true);
      return;
    }
    state = reply;
    allowed = granted;
    render();
  };

  const change = async (link: boolean) => {
    if (busy || isStorageStopped()) return;
    const recipient = address.value.trim().replace(/@kindle\.com$/i, "@kindle.com");
    if (link && !v.is(kindleAddress, recipient)) {
      show("Enter one valid @kindle.com address.", true);
      address.focus();
      return;
    }
    busy = true;
    render();
    show(link ? "Complete sign-in in your browser…" : "Disconnecting…");
    let reply: KindleReply = {};
    try {
      reply = (await browser.runtime.sendMessage(
        link
          ? { type: "connectKindle", payload: { owner: state.owner, recipient } }
          : { type: "disconnectKindle", payload: { id: state.id } },
      )) as KindleReply;
      if (showStorageDiagnostic(reply) || isStorageStopped()) return;
      if (!link && reply.success) {
        await browser.permissions.remove(KINDLE_PERMISSION).catch(() => false);
        // Release image sites, preserving the saved backend and any all-sites grant.
        await getSettings()
          .then(pruneBackendPermissions)
          .catch(() => {});
      }
    } catch {
      reply = {
        error: "Could not update Gmail access. Check the Windows helper and reopen Settings.",
      };
    } finally {
      busy = false;
      render();
    }
    if (reply.success) {
      if (!link) address.value = "";
      await refresh().catch(() => show("Reopen Settings to check the connection.", true));
    }
    if (reply.warning) show(reply.warning);
    if (reply.error) show(reply.error, true);
  };
  enable.addEventListener("click", async () => {
    try {
      if (await browser.permissions.request(KINDLE_PERMISSION)) await refresh();
      else show("Permission denied. Kindle delivery is disabled.", true);
    } catch {
      show("Could not enable the Windows helper. Reopen Settings and try again.", true);
    }
  });
  // A running MV3 worker may keep its original API bindings after an optional grant.
  reload.addEventListener("click", () => browser.runtime.reload());
  connect.addEventListener("click", () => change(true));
  disconnect.addEventListener("click", () => change(false));
  await refresh();
  return refresh;
}
