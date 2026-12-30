import * as v from "valibot";

export const KINDLE_KEY = "kindleConnection";
export const KINDLE_PERMISSION: browser.permissions.Permissions = {
  permissions: ["nativeMessaging"],
};
export const KINDLE_LIMIT = 25_000_000;
export const KINDLE_SIZE_ERROR =
  "EPUB exceeds 25 MB. Select fewer articles or download it instead.";
export const KINDLE_UNKNOWN = "Delivery status unknown. Check Gmail Sent before sending again.";
export function kindleSentMessage(omittedImages = false) {
  const status = "Gmail accepted the EPUB. Kindle delivery may take a few minutes.";
  return omittedImages ? `${status} Some images were omitted.` : status;
}

export const kindleAddress = v.pipe(
  v.string(),
  v.maxLength(75),
  v.regex(/^[a-zA-Z0-9_+-]+(\.[a-zA-Z0-9_+-]+)*@kindle\.com$/),
);
export const kindleId = v.pipe(v.string(), v.regex(/^[A-Z2-7]{26,64}$/));

export interface KindleReply {
  success?: boolean;
  error?: string;
  warning?: string;
  owner?: string;
  id?: string;
  connected?: boolean;
  helperReady?: boolean;
  sender?: string;
  recipient?: string;
}
