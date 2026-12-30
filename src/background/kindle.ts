import * as v from "valibot";
import { checkContentOwner } from "../utils/content-store";
import {
  FatalStorageError,
  getStorageDiagnostic,
  removeLocal,
  reportRemoteOutcome,
  setLocal,
} from "../utils/fatal-storage";
import {
  KINDLE_KEY,
  KINDLE_PERMISSION,
  KINDLE_SIZE_ERROR,
  KINDLE_UNKNOWN,
  kindleAddress,
  kindleId,
  type KindleReply,
} from "../utils/kindle";
import type { parseRuntimeMessage } from "./runtime-message";

const HOST = "com.mbiniek.pouch.kindle";
const CHANGED = "Account or Kindle connection changed. Reopen Pouch and check Settings.";
const UNAVAILABLE =
  "Cannot reach Pouch Kindle. Check the Windows helper installation and permissions in Settings.";
const problems = new Map([
  ["invalid", "Invalid Kindle address or EPUB. Check Settings or try downloading the EPUB."],
  ["unpaired", "Kindle connection lost. Disconnect and reconnect Gmail in Settings."],
  [
    "paired",
    "Pouch Kindle is already connected. Disconnect in the original browser profile first.",
  ],
  ["cancelled", "Google sign-in cancelled or timed out."],
  ["auth", "Gmail access was denied or expired. Check the OAuth client and reconnect in Settings."],
  ["network", "Could not reach Google. Check your connection."],
  ["storage", "Cannot read or save Windows credentials. Check the Pouch Kindle installation."],
  ["quota", "Gmail rate limit reached. Try again later."],
  ["rejected", "Gmail rejected the message. Check the Gmail API and account restrictions."],
  ["size", KINDLE_SIZE_ERROR],
  ["unknown", KINDLE_UNKNOWN],
  ["busy", "Another Kindle operation is in progress."],
]);
const connectionSchema = v.object({
  id: kindleId,
  owner: v.string(),
  sender: v.pipe(v.string(), v.email()),
  recipient: kindleAddress,
});
const replySchema = v.object({
  status: v.string(),
  id: v.optional(kindleId),
  sender: v.optional(v.pipe(v.string(), v.email())),
});

type KindleMessage = Extract<
  ReturnType<typeof parseRuntimeMessage>,
  { type: "getKindleStatus" | "connectKindle" | "disconnectKindle" | "sendToKindle" }
>;

export function isKindlePage(sender: browser.runtime.MessageSender, page: "popup" | "options") {
  return (
    sender.id === browser.runtime.id &&
    sender.url === browser.runtime.getURL(`${page}/${page}.html`)
  );
}

async function readConnection() {
  const data = await browser.storage.local.get(KINDLE_KEY);
  const parsed = v.safeParse(connectionSchema, data[KINDLE_KEY]);
  return parsed.success ? parsed.output : undefined;
}

export async function popupKindleId(owner: string): Promise<string | undefined> {
  // Avoid a storage read on the normal popup path without Native Messaging.
  if (typeof browser.runtime.connectNative !== "function") return;
  try {
    const connection = await readConnection();
    if (connection?.owner === owner && (await browser.permissions.contains(KINDLE_PERMISSION)))
      return connection.id;
  } catch {
    // Missing access must not prevent the popup from displaying saved articles.
  }
  return undefined;
}

function exchange(port: browser.runtime.Port, message: object) {
  return new Promise<v.InferOutput<typeof replySchema>>((resolve, reject) => {
    const timer = setTimeout(failed, 250_000);
    function cleanup() {
      clearTimeout(timer);
      port.onMessage.removeListener(receive);
      port.onDisconnect.removeListener(failed);
    }
    function failed() {
      void browser.runtime.lastError;
      cleanup();
      reject(new Error("Native host unavailable"));
    }
    function receive(raw: unknown) {
      const parsed = v.safeParse(replySchema, raw);
      if (!parsed.success) return failed();
      cleanup();
      resolve(parsed.output);
    }
    port.onMessage.addListener(receive);
    port.onDisconnect.addListener(failed);
    try {
      port.postMessage(message);
    } catch {
      failed();
    }
  });
}

let busy = false;

/** A native port keeps the MV3 worker alive even if the user closes the popup. */
export async function handleKindle(
  message: KindleMessage,
  currentOwner: () => string | undefined,
): Promise<KindleReply> {
  const changing = message.type !== "getKindleStatus";
  if (changing && busy) return { error: problems.get("busy") };
  if (changing) busy = true;
  let port: browser.runtime.Port | undefined;
  let submitted = false;
  try {
    const connection = await readConnection();
    if (message.type === "getKindleStatus") {
      const owner = currentOwner();
      return {
        success: true,
        owner,
        connected: !!connection,
        helperReady: typeof browser.runtime.connectNative === "function",
        id: connection?.id,
        ...(connection?.owner === owner && connection
          ? { sender: connection.sender, recipient: connection.recipient }
          : {}),
      };
    }
    if (getStorageDiagnostic()) return { error: CHANGED };
    if (!(await browser.permissions.contains(KINDLE_PERMISSION))) return { error: UNAVAILABLE };
    if (message.type === "disconnectKindle") {
      if (!connection || message.payload.id !== connection.id) return { error: CHANGED };
      port = browser.runtime.connectNative(HOST);
      const { status } = await exchange(port, { type: "disconnect", id: connection.id });
      if (!["disconnected", "localOnly", "unpaired"].includes(status))
        return { error: problems.get(status) ?? UNAVAILABLE };
      await removeLocal("remove Kindle connection", KINDLE_KEY);
      return {
        success: true,
        warning:
          status === "disconnected"
            ? undefined
            : "Disconnected locally. Check Pouch access in your Google Account and revoke it if needed.",
      };
    }
    const owner = currentOwner();
    if (!owner || owner !== message.payload.owner) return { error: CHANGED };
    if (message.type === "connectKindle") {
      if (connection) return { error: CHANGED };
      const { recipient } = message.payload;
      port = browser.runtime.connectNative(HOST);
      const { status, id, sender } = await exchange(port, { type: "connect", recipient });
      if (status !== "connected" || !id || !sender)
        return { error: problems.get(status) ?? UNAVAILABLE };
      // Discard the new grant if the user switched accounts during sign-in or
      // we cannot persist its identifier. Only that exact grant can be revoked.
      let saved = false;
      try {
        if (owner !== currentOwner() || getStorageDiagnostic()) return { error: CHANGED };
        await setLocal("save Kindle connection", {
          [KINDLE_KEY]: { id, owner, recipient, sender },
        });
        saved = true;
        return { success: true };
      } finally {
        if (!saved) {
          await browser.runtime.sendNativeMessage(HOST, { type: "disconnect", id }).catch(() => {});
        }
      }
    }
    const { id, fileName, epub } = message.payload;
    if (!connection || connection.owner !== owner || connection.id !== id)
      return { error: CHANGED };
    port = browser.runtime.connectNative(HOST);
    const ready = await exchange(port, { type: "prepare", id, recipient: connection.recipient });
    if (ready.status !== "ready") return { error: problems.get(ready.status) ?? UNAVAILABLE };
    const active = await readConnection();
    const owned = await checkContentOwner(owner).then(
      () => true,
      () => false,
    );
    if (
      active?.id !== id ||
      active.owner !== owner ||
      active.recipient !== connection.recipient ||
      active.sender !== connection.sender ||
      !owned ||
      !(await browser.permissions.contains(KINDLE_PERMISSION)) ||
      owner !== currentOwner() ||
      getStorageDiagnostic()
    )
      return { error: CHANGED };
    submitted = true;
    const { status } = await exchange(port, { type: "send", fileName, epub });
    if (status !== "sent") return { error: problems.get(status) ?? KINDLE_UNKNOWN };
    reportRemoteOutcome("Gmail send", "succeeded");
    return { success: true };
  } catch (error) {
    if (error instanceof FatalStorageError) throw error;
    return { error: submitted ? KINDLE_UNKNOWN : UNAVAILABLE };
  } finally {
    if (changing) busy = false;
    port?.disconnect();
  }
}
