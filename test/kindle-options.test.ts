import { beforeEach, expect, test } from "bun:test";

const target = process.env.POUCH_TARGET;
process.env.POUCH_TARGET = "chromium";
const { initializeKindle } = await import("../src/options/kindle");
if (target === undefined) delete process.env.POUCH_TARGET;
else process.env.POUCH_TARGET = target;

class Control {
  hidden = true;
  disabled = false;
  textContent = "";
  value = "";
  click = async () => {};
  focus() {}
  addEventListener(_type: string, handler: () => Promise<void>) {
    this.click = handler;
  }
}

const ids = [
  "kindle",
  "kindle-address",
  "kindle-status",
  "enable-helper",
  "reload-pouch",
  "connect-gmail",
  "disconnect-gmail",
];
let ui: Record<string, Control>;
let os: string;
let grant: boolean;
let allowed: boolean;
let helperReady: boolean;
let reloaded: boolean;
let connected: boolean;
let owner: string | undefined;
let changes: unknown[];

const id = "A".repeat(26);
const recipient = "test@kindle.com";
const permission = { permissions: ["nativeMessaging"] };

beforeEach(() => {
  ui = Object.fromEntries(ids.map((key) => [key, new Control()]));
  os = "win";
  grant = allowed = helperReady = reloaded = connected = false;
  changes = [];
  owner = "articles:local";
  Object.assign(globalThis, {
    document: {
      getElementById: (key: string) => ui[key],
      querySelector: (selector: string) => ui[selector.slice(1)],
    },
    browser: {
      storage: { sync: { get: async () => ({ backend: "bookmarks" }) } },
      runtime: {
        getPlatformInfo: async () => ({ os }),
        reload: () => {
          reloaded = true;
        },
        sendMessage: async (message: { type: string }) => {
          if (message.type === "getKindleStatus")
            return {
              success: true,
              owner,
              helperReady,
              connected,
              ...(connected ? { id, recipient, sender: "user@example.org" } : {}),
            };
          changes.push(message);
          connected = message.type === "connectKindle";
          return { success: true };
        },
      },
      permissions: {
        getAll: async () => ({ origins: ["https://images.test/*", "*://*/*"] }),
        contains: async () => allowed,
        request: async (options: unknown) => {
          changes.push(options);
          return (allowed = grant);
        },
        remove: async (options: unknown) => {
          changes.push(options);
          allowed = false;
          return true;
        },
      },
    },
  });
});

test("the helper remains hidden on other platforms and disabled for remote-only backends", async () => {
  os = "linux";
  expect(await initializeKindle()).toBeUndefined();
  expect(ui.kindle.hidden).toBe(true);
  os = "win";
  owner = undefined;
  await initializeKindle();
  expect(ui["enable-helper"].disabled).toBe(true);
  expect(ui["kindle-address"].disabled).toBe(true);
  expect(ui["kindle-status"].textContent).toContain("local article copies");
  expect(changes).toEqual([]);
});

test("request optional access on click and offer a reload only if the worker has stale bindings", async () => {
  const refresh = await initializeKindle();
  expect(changes).toEqual([]);
  await ui["enable-helper"].click();
  expect(ui["kindle-status"].textContent).toContain("Permission denied");
  expect(ui["connect-gmail"].hidden).toBe(true);
  grant = true;
  await ui["enable-helper"].click();
  expect(ui["reload-pouch"].hidden).toBe(false);
  expect(ui["kindle-address"].disabled).toBe(true);
  expect(reloaded).toBe(false);
  await ui["reload-pouch"].click();
  expect(reloaded).toBe(true);
  helperReady = true;
  await refresh?.();
  expect(ui["reload-pouch"].hidden).toBe(true);
  expect(ui["connect-gmail"].hidden).toBe(false);
  expect(changes).toEqual([permission, permission]);
});

test("check the address before sign-in and release the permission upon disconnect", async () => {
  grant = helperReady = true;
  await initializeKindle();
  await ui["enable-helper"].click();
  ui["kindle-address"].value = "test@example.org";
  await ui["connect-gmail"].click();
  expect(ui["kindle-status"].textContent).toContain("valid @kindle.com");
  expect(changes).toEqual([permission]);
  ui["kindle-address"].value = " test@Kindle.COM ";
  await ui["connect-gmail"].click();
  expect(ui["kindle-address"].disabled).toBe(true);
  expect(ui["kindle-status"].textContent).toContain("user@example.org");
  await ui["disconnect-gmail"].click();
  expect(ui["kindle-address"].value).toBe("");
  expect(allowed).toBe(false);
  expect(changes).toEqual([
    permission,
    { type: "connectKindle", payload: { owner, recipient } },
    { type: "disconnectKindle", payload: { id } },
    permission,
    { origins: ["https://images.test/*"] },
  ]);
});
