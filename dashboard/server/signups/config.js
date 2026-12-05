import { createHash } from "node:crypto";
import { mkdir, readFile } from "node:fs/promises";
import { isIP } from "node:net";
import { join } from "node:path";
import { parseEnv } from "node:util";
import { projectRoot } from "../config.js";

export const dataDirectory = join(projectRoot, ".data");
export const inboxSettingsFile = join(dataDirectory, "signup-inbox.json");
export const signupsDatabaseFile = join(dataDirectory, "pre-launch-signups.sqlite");
export const defaultSyncSeconds = 300;

const keys = {
  host: "SIGNUPS_IMAP_HOST",
  port: "SIGNUPS_IMAP_PORT",
  user: "SIGNUPS_IMAP_USER",
  password: "SIGNUPS_IMAP_PASSWORD",
  mailbox: "SIGNUPS_IMAP_MAILBOX",
  from: "SIGNUPS_MAIL_FROM",
  subject: "SIGNUPS_MAIL_SUBJECT",
  marker: "SIGNUPS_MAIL_FORM_MARKER",
  countryField: "SIGNUPS_MAIL_COUNTRY_FIELD",
  commentsField: "SIGNUPS_MAIL_COMMENTS_FIELD",
  seconds: "SIGNUPS_SYNC_SECONDS",
  tokenUrl: "SIGNUPS_OAUTH_TOKEN_URL",
  clientId: "SIGNUPS_OAUTH_CLIENT_ID",
  clientSecret: "SIGNUPS_OAUTH_CLIENT_SECRET",
  refreshToken: "SIGNUPS_OAUTH_REFRESH_TOKEN",
  scope: "SIGNUPS_OAUTH_SCOPE",
};

export class InboxSettingsError extends Error {}

function numberSetting(value, fallback, max, label) {
  const number = Number(value || fallback);
  if (!Number.isSafeInteger(number) || number < 1 || number > max) {
    throw new InboxSettingsError("Enter a valid " + label + " in the local inbox settings.");
  }
  return number;
}

export function inboxSettings(values) {
  const get = (key) => String(values[key] ?? "").trim();
  if (!["host", "user", "password", "refreshToken"].some(get)) return null;

  const host = get("host").toLowerCase();
  const user = get("user");
  const from = get("from").toLowerCase();
  const subject = get("subject");
  if (!host || (!isIP(host) && !/^[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?$/.test(host)) || !user) {
    throw new InboxSettingsError("Enter the IMAP server hostname and mailbox username in the local inbox settings.");
  }
  if (!/^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/.test(from) || !subject) {
    throw new InboxSettingsError("Set the sender address and subject text from a Shopify signup notification.");
  }

  let auth;
  if (get("password")) {
    auth = { password: String(values.password) };
  } else {
    let tokenUrl;
    try {
      tokenUrl = new URL(get("tokenUrl"));
    } catch {
      throw new InboxSettingsError("Set an inbox app password or an HTTPS OAuth token URL and refresh token.");
    }
    if (tokenUrl.protocol !== "https:" || tokenUrl.username || tokenUrl.password || !get("refreshToken") || !get("clientId")) {
      throw new InboxSettingsError("Set the inbox OAuth client ID, refresh token, and HTTPS token URL.");
    }
    auth = {
      tokenUrl: tokenUrl.href,
      clientId: get("clientId"),
      clientSecret: get("clientSecret"),
      refreshToken: get("refreshToken"),
      scope: get("scope"),
    };
  }

  const settings = {
    host,
    port: numberSetting(get("port"), 993, 65535, "IMAP port"),
    user,
    mailbox: get("mailbox") || "INBOX",
    from,
    subject,
    marker: get("marker") || "Launch newsletter",
    countryField: get("countryField") || "Country",
    commentsField: get("commentsField") || "Comments",
  };
  const sourceKey = createHash("sha256").update(JSON.stringify(settings)).digest("hex");
  return { ...settings, sourceKey, auth, seconds: numberSetting(get("seconds"), defaultSyncSeconds, 2_147_483, "sync interval") };
}

async function readOptional(file, parse) {
  try {
    return parse(await readFile(file, "utf8"));
  } catch (error) {
    if (error.code === "ENOENT") return {};
    throw new InboxSettingsError("The local inbox settings file could not be read.");
  }
}

export async function readInboxSettings() {
  const [saved, base, local] = await Promise.all([
    readOptional(inboxSettingsFile, JSON.parse),
    readOptional(join(projectRoot, ".env"), parseEnv),
    readOptional(join(projectRoot, ".env.local"), parseEnv),
  ]);
  return inboxSettings(Object.fromEntries(Object.entries(keys).map(([field, key]) => [
    field, process.env[key] ?? local[key] ?? base[key] ?? saved?.[field],
  ])));
}

export async function ensureDataDirectory() {
  await mkdir(dataDirectory, { recursive: true, mode: 0o700 });
}
