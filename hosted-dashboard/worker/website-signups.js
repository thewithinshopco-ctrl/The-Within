async function authorizedWebsiteSignup(request, expected) {
  const received = request.headers.get("x-within-signup-key");
  if (!/^[0-9a-f]{64}$/.test(expected ?? "") || !/^[0-9a-f]{64}$/.test(received ?? "")) return false;

  const [key, attempt] = await Promise.all([signupDigest([expected]), signupDigest([received])]);
  let difference = 0;
  for (let index = 0; index < key.length; index++) {
    difference |= key.charCodeAt(index) ^ attempt.charCodeAt(index);
  }
  return difference === 0;
}

async function saveWebsiteSignup(request, env) {
  if (request.method !== "POST") return json({ status: "unavailable" }, 405);
  if (!await authorizedWebsiteSignup(request, env.SIGNUP_INTAKE_KEY)) {
    return json({ status: "unavailable" }, 403);
  }
  if (request.headers.get("content-type")?.split(";")[0].trim() !== "application/json") {
    return json({ status: "unavailable" }, 415);
  }

  let signup;
  try {
    const raw = await readSignupBody(request);
    if (raw === null) return json({ status: "invalid" }, 413);
    signup = JSON.parse(raw);
  } catch {
    return json({ status: "invalid" }, 400);
  }

  const email = signupText(signup?.email).trim();
  const countryValue = signupText(signup?.country);
  const comments = signup?.comments ?? "";
  const requestId = signupText(signup?.requestId).toLowerCase();
  const clientKey = signupText(signup?.clientKey);
  if (signupEmail(email) !== email || /[\u0000-\u001f\u007f]/.test(email) || !websiteSignupCountries.has(countryValue) ||
    typeof comments !== "string" || comments.length > 2000 ||
    !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(requestId) ||
    !/^[0-9a-f]{64}$/.test(clientKey)) {
    return json({ status: "invalid" }, 400);
  }

  const { countryKey, country } = signupCountry(countryValue);
  const emailKey = email.normalize("NFKC").toLowerCase();
  const messageKey = await signupDigest(["github", requestId, emailKey, countryKey, comments]);
  try {
    const db = env.DB;
    if (await db.prepare("SELECT 1 FROM signups WHERE message_key = ?").bind(messageKey).first()) {
      return json({ status: "saved" });
    }

    const submittedAt = Date.now();
    const windowLength = 10 * 60 * 1000;
    const windowStart = Math.floor(submittedAt / windowLength) * windowLength;
    const maxAttempts = 60;
    const [limit] = await db.batch([
      db.prepare("INSERT INTO website_signup_rate (client_key, window_start, attempts) VALUES (?, ?, 1) " +
        "ON CONFLICT(client_key, window_start) DO UPDATE SET attempts = MIN(attempts + 1, ?) RETURNING attempts")
        .bind(clientKey, windowStart, maxAttempts + 1),
      db.prepare("DELETE FROM website_signup_rate WHERE window_start < ?").bind(windowStart - windowLength),
    ]);
    if (limit.results[0].attempts > maxAttempts) return json({ status: "limited" }, 429);

    const fingerprint = await signupDigest([emailKey, countryKey, comments, submittedAt]);
    const searchText = [email, countryKey, country, comments].join("\n").normalize("NFKC").toLowerCase();
    const write = await db.prepare(insertSignup)
      .bind(messageKey, fingerprint, email, countryKey, country, comments, submittedAt, searchText).run();
    return json({ status: "saved" }, write.meta.changes ? 201 : 200);
  } catch {
    return json({ status: "unavailable" }, 503);
  }
}
