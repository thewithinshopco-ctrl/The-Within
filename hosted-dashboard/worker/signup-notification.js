const countryNames = new Intl.DisplayNames("en", { type: "region", fallback: "none" });
const countryCodes = new Map([["united states of america", "US"], ["uk", "GB"]]);

for (let first = 65; first <= 90; first++) {
  for (let second = 65; second <= 90; second++) {
    const code = String.fromCharCode(first, second);
    const name = countryNames.of(code);
    if (name) countryCodes.set(name.toLowerCase(), code);
  }
}

function signupText(value) {
  return typeof value === "string" ? value : "";
}

function cleanSignupLabel(value) {
  return value.trim().replace(/\s+/g, " ").normalize("NFKC").toLowerCase();
}

function signupEmail(value) {
  const text = signupText(value).trim();
  const email = text.match(/<([^<>]+)>\s*$/)?.[1] ?? text;
  return email.length <= 254 && /^[^\s<>()[\]"\\,;:@]+@[^\s<>()[\]"\\,;:@]+\.[^\s<>()[\]"\\,;:@.]+$/u.test(email)
    ? email : null;
}

function signupCountry(input) {
  const country = input.trim().replace(/\s+/g, " ").slice(0, 160);
  if (!country) return { countryKey: "", country: null };
  const label = cleanSignupLabel(country);
  const code = countryCodes.get(label) ?? (/^[a-z]{2}$/.test(label) ? label.toUpperCase() : null);
  const name = code && countryNames.of(code);
  return name ? { countryKey: code, country: name } : { countryKey: "label:" + label, country };
}

function signupContactFields(text) {
  const emailLabels = ["email", "e-mail", "email address"];
  const labels = new Set([...emailLabels, "country", "comments", "signup request", "body", "country code"]);
  const lines = text.replace(/\r\n?/g, "\n").split("\n");
  const fields = lines.flatMap((line, index) => {
    const match = line.match(/^\s*([^:]{1,100}):[ \t]*(.*)$/);
    const label = cleanSignupLabel(match?.[1] ?? line);
    return labels.has(label) ? [{ label, index, inline: match?.[2] ?? "" }] : [];
  });
  const value = (field, end = fields.find((next) => next.index > field.index)?.index) =>
    [field.inline, ...lines.slice(field.index + 1, end)].join("\n").trim();
  const firstLine = (field) => field ? value(field).split("\n")[0].trim() : "";

  const marker = fields.find((field) => field.label === "signup request");
  const bodyMarker = fields.find((field) => field.label === "body" &&
    cleanSignupLabel(firstLine(field)) === "launch newsletter signup request");
  if (marker ? cleanSignupLabel(firstLine(marker)) !== "launch newsletter" : !bodyMarker) return null;

  const email = fields.find((field) => emailLabels.includes(field.label));
  const country = fields.find((field) => field.label === "country");
  const comments = fields.find((field) => field.label === "comments");
  if (comments) {
    const end = [email, country, marker, bodyMarker].filter((field) => field && field.index > comments.index)
      .reduce((first, field) => Math.min(first, field.index), lines.length);
    return { email: firstLine(email), country: firstLine(country), comments: value(comments, end) };
  }

  const body = fields.find((field) => field.label === "body" && field !== bodyMarker);
  return { email: firstLine(email), country: firstLine(country), comments: body ? value(body) : "" };
}

function signupSourceSettings(env) {
  const from = signupEmail(env.SIGNUPS_NOTIFICATION_FROM)?.toLowerCase();
  const subject = signupText(env.SIGNUPS_NOTIFICATION_SUBJECT).trim().toLowerCase();
  return from && subject ? { from, subject } : null;
}

function signupTimestamp(value) {
  const text = signupText(value).trim();
  return text ? Date.parse(text) : NaN;
}

async function signupDigest(parts) {
  const bytes = new TextEncoder().encode(JSON.stringify(parts));
  const hash = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(hash), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

async function signupFromNotification(message, settings) {
  const from = signupEmail(message?.from)?.toLowerCase();
  const subject = signupText(message?.subject).toLowerCase();
  if (from !== settings.from || !subject.includes(settings.subject)) return {};

  const text = signupText(message.text);
  if (!text || text.length > 60_000) return { unreadable: true };
  const fields = signupContactFields(text);
  if (!fields) return {};

  const email = signupEmail(fields.email) ?? signupEmail(message.replyTo);
  const sentAt = signupTimestamp(message.date);
  const submittedAt = Number.isFinite(sentAt) ? sentAt : signupTimestamp(message.receivedAt);
  if (!email || !Number.isFinite(submittedAt)) return { unreadable: true };

  const { countryKey, country } = signupCountry(fields.country);
  const comments = fields.comments;
  const internetId = signupText(message.messageId).trim();
  const providerId = signupText(message.id).trim();
  const fingerprint = await signupDigest([email.normalize("NFKC").toLowerCase(), countryKey, comments, submittedAt]);
  const messageKey = internetId ? await signupDigest(["email", internetId])
    : providerId ? await signupDigest(["inbox", providerId]) : fingerprint;
  const searchText = [email, countryKey, country, comments].join("\n").normalize("NFKC").toLowerCase();
  return { signup: [messageKey, fingerprint, email, countryKey, country, comments, submittedAt, searchText] };
}
