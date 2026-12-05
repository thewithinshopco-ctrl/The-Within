import { createRequire } from "node:module";
import { ImapFlow } from "imapflow";
import { simpleParser } from "mailparser";
import countries from "i18n-iso-countries";

countries.registerLocale(createRequire(import.meta.url)("i18n-iso-countries/langs/en.json"));
const countryNames = new Intl.DisplayNames("en", { type: "region", fallback: "none" });
const defaultMarker = "Launch newsletter";
const hiddenBody = "Launch newsletter signup request";
const batchSize = 20;
const maxNotificationSize = 1_000_000;

export class InboxSyncError extends Error {}

function normalizeLabel(value) {
  return value.trim().replace(/\s+/g, " ").toLowerCase();
}

function countryDetails(input) {
  const country = input.trim().replace(/\s+/g, " ");
  if (!country) return { countryKey: "", country: null };
  const candidate = country.toUpperCase();
  const code = candidate === "UK" ? "GB" : countries.toAlpha2(candidate) || countries.getAlpha2Code(country, "en");
  if (code && countries.isValid(code)) return { countryKey: code, country: countryNames.of(code) ?? country };
  return { countryKey: "label:" + country.normalize("NFKC").toLowerCase(), country };
}

function emailAddress(value) {
  const match = String(value ?? "").match(/[^\s<>()[\]"\\,;:@]+@[^\s<>()[\]"\\,;:@]+\.[^\s<>()[\]"\\,;:@.]+/u);
  const email = match?.[0];
  return email && email.length <= 254 ? email : null;
}

function contactFields(text, settings) {
  const countryLabel = normalizeLabel(settings.countryField);
  const commentsLabel = normalizeLabel(settings.commentsField);
  const emailLabels = ["email", "e-mail", "email address"];
  const labels = new Set([...emailLabels, countryLabel, commentsLabel, "signup request", "body", "country code"]);
  const lines = text.replace(/\r\n?/g, "\n").split("\n");
  const fields = lines.flatMap((line, index) => {
    const match = line.match(/^\s*([^:]{1,100}):[ \t]*(.*)$/);
    const label = normalizeLabel(match?.[1] ?? line);
    return labels.has(label) ? [{ label, index, inline: match?.[2] ?? "" }] : [];
  });
  const value = (field, end = fields.find((next) => next.index > field.index)?.index) =>
    [field.inline, ...lines.slice(field.index + 1, end)].join("\n").trim();
  const firstLine = (field) => value(field).split("\n")[0].trim();

  const marker = fields.find((field) => field.label === "signup request");
  const bodyMarker = fields.find((field) => field.label === "body" &&
    normalizeLabel(firstLine(field)) === normalizeLabel(hiddenBody));
  if (marker
    ? normalizeLabel(firstLine(marker)) !== normalizeLabel(settings.marker)
    : !(bodyMarker && settings.marker === defaultMarker)) return null;

  const email = fields.find((field) => emailLabels.includes(field.label));
  const country = fields.find((field) => field.label === countryLabel);
  const comments = fields.find((field) => field.label === commentsLabel);
  if (comments) {
    const end = [email, country, marker, bodyMarker].filter((next) => next && next.index > comments.index)
      .reduce((first, next) => Math.min(first, next.index), lines.length);
    return {
      email: email && firstLine(email),
      country: country ? firstLine(country) : "",
      comments: value(comments, end),
    };
  }

  const body = fields.find((field) => field.label === "body" && field !== bodyMarker);
  return {
    email: email && firstLine(email),
    country: country ? firstLine(country) : "",
    comments: body ? value(body) : "",
  };
}

export async function parseSignupNotification(source, internalDate, settings) {
  let mail;
  try {
    mail = await simpleParser(source, {
      skipImageLinks: true,
      skipTextToHtml: true,
      htmlToTextOptions: { selectors: [{ selector: "a", options: { ignoreHref: true } }] },
    });
  } catch {
    return { unreadable: true };
  }
  const sender = mail.from?.value;
  if (sender?.length !== 1 || sender[0].address?.toLowerCase() !== settings.from ||
    !mail.subject?.toLowerCase().includes(settings.subject.toLowerCase())) return {};

  const fields = contactFields(mail.text ?? "", settings);
  if (!fields) return {};
  const email = emailAddress(fields.email) ?? emailAddress(mail.replyTo?.value?.[0]?.address);
  const sentAt = mail.headers.has("date") ? mail.date?.getTime() : NaN;
  const receivedAt = internalDate ? new Date(internalDate).getTime() : NaN;
  const submittedAt = Number.isFinite(sentAt) ? sentAt : receivedAt;
  if (!email || !Number.isFinite(submittedAt)) return { unreadable: true };

  return {
    signup: {
      messageId: mail.messageId?.trim() || null,
      email,
      ...countryDetails(fields.country),
      comments: fields.comments,
      submittedAt,
    },
  };
}

async function imapAuth(settings) {
  if (settings.auth.password) return { user: settings.user, pass: settings.auth.password };
  const { tokenUrl, clientId, clientSecret, refreshToken, scope } = settings.auth;
  try {
    const body = new URLSearchParams({ grant_type: "refresh_token", client_id: clientId, refresh_token: refreshToken });
    if (clientSecret) body.set("client_secret", clientSecret);
    if (scope) body.set("scope", scope);
    const response = await fetch(tokenUrl, {
      method: "POST", body, signal: AbortSignal.timeout(15_000), redirect: "error",
    });
    if (!response.ok) throw new Error();
    const { access_token: token } = await response.json();
    if (typeof token !== "string" || !token) throw new Error();
    return { user: settings.user, accessToken: token };
  } catch {
    throw new InboxSyncError("The inbox provider could not refresh the authorized OAuth session.");
  }
}

async function withSignupMailbox(settings, callback, createClient = (options) => new ImapFlow(options)) {
  const client = createClient({
    host: settings.host, port: settings.port, secure: true,
    auth: await imapAuth(settings),
    tls: { minVersion: "TLSv1.2", rejectUnauthorized: true },
    logger: false, disableAutoIdle: true, connectionTimeout: 15_000, greetingTimeout: 15_000, socketTimeout: 30_000,
  });
  client.on("error", () => {});
  let lock;
  try {
    try {
      await client.connect();
    } catch (error) {
      if (error.authenticationFailed || /authenticat|invalid credentials/i.test(error.serverResponseCode ?? error.message)) {
        throw new InboxSyncError("The inbox rejected the saved credentials. Check the authorized inbox access.");
      }
      throw new InboxSyncError("Could not establish a secure connection to the signup inbox.");
    }
    try {
      lock = await client.getMailboxLock(settings.mailbox, { readOnly: true });
    } catch {
      throw new InboxSyncError("The signup inbox folder could not be opened.");
    }
    return await callback(client);
  } finally {
    lock?.release();
    if (client.usable) await client.logout().catch(() => client.close());
    else client.close();
  }
}

export async function checkSignupMailbox(settings) {
  await withSignupMailbox(settings, () => {});
}

export async function syncSignupMailbox(settings, store, createClient) {
  return withSignupMailbox(settings, async (client) => {
    const validity = client.mailbox?.uidValidity?.toString();
    if (!validity) throw new InboxSyncError("The inbox could not provide a stable synchronization cursor.");
    const after = store.checkpoint(settings.sourceKey, validity);
    const matches = await client.search({ uid: String(after + 1) + ":*", from: settings.from, subject: settings.subject }, { uid: true });
    if (!Array.isArray(matches)) throw new InboxSyncError("The signup inbox could not search for notifications.");
    const uids = [...new Set(matches.filter((uid) => Number.isSafeInteger(uid) && uid > after))].sort((a, b) => a - b);
    for (let index = 0; index < uids.length; index += batchSize) {
      const batch = uids.slice(index, index + batchSize);
      const envelopes = await client.fetchAll(batch, { uid: true, size: true }, { uid: true });
      const results = [];
      const eligible = envelopes.filter((envelope) => {
        if (envelope.size <= maxNotificationSize) return true;
        results.push({ uid: envelope.uid, unreadable: true });
        return false;
      }).map((envelope) => envelope.uid);
      if (eligible.length) {
        const messages = await client.fetchAll(eligible, { uid: true, internalDate: true, source: true }, { uid: true });
        for (const message of messages) {
          const parsed = message.source
            ? await parseSignupNotification(message.source, message.internalDate, settings)
            : { unreadable: true };
          results.push({ uid: message.uid, ...parsed });
        }
      }
      store.saveBatch(settings.sourceKey, validity, batch.at(-1), results);
    }
    return validity;
  }, createClient);
}
