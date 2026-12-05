const signupColumns = "id, email, country_key AS countryKey, country, comments, submitted_at AS submittedAt";
const signupSorts = {
  time: "submitted_at",
  email: "email COLLATE NOCASE",
  country: "country COLLATE NOCASE",
  comments: "comments COLLATE NOCASE",
};
const signupCountryCounts = "SELECT country_key AS key, MIN(country) AS country, COUNT(*) AS count FROM signups";
const signupTotals = "SELECT COUNT(*) AS total, COUNT(DISTINCT NULLIF(country_key, '')) AS uniqueCountries FROM signups";
const insertSignup = "INSERT INTO signups (message_key, fingerprint, email, country_key, country, comments, submitted_at, search_text) " +
  "VALUES (?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT DO NOTHING";

function parseSignupFilters(params) {
  const single = (key, fallback) => {
    const values = params.getAll(key);
    if (values.length > 1) throw new RangeError("Use one value per signup filter.");
    return values[0]?.trim() ?? fallback;
  };
  const date = (key) => {
    const value = single(key);
    if (value === undefined) return undefined;
    const iso = /^\d{4}-\d{2}-\d{2}$/.test(value) ? value + "T00:00:00.000Z" : value;
    const time = Date.parse(iso);
    if (!Number.isFinite(time) || new Date(time).toISOString() !== iso) {
      throw new RangeError("Choose valid start and end dates.");
    }
    return time;
  };

  const search = single("search", "");
  const country = single("country");
  const from = date("from");
  const before = date("before");
  const sort = single("sort", "time");
  const order = single("order", "desc");
  const page = Number(single("page", "1"));
  const pageSize = Number(single("pageSize", "50"));
  if (search.length > 256 || (country?.length ?? 0) > 512 || !Object.hasOwn(signupSorts, sort) ||
    !["asc", "desc"].includes(order) || !Number.isSafeInteger(page) || page < 1 ||
    !Number.isSafeInteger(pageSize) || pageSize < 1 || pageSize > 100) {
    throw new RangeError("Choose valid signup filters and sorting.");
  }
  if (from !== undefined && before !== undefined && from >= before) {
    throw new RangeError("Choose a date range that ends on or after its start date.");
  }

  const conditions = [];
  const bindings = [];
  if (search) {
    conditions.push("instr(search_text, ?) > 0");
    bindings.push(search.normalize("NFKC").toLowerCase());
  }
  if (country !== undefined) {
    conditions.push("country_key = ?");
    bindings.push(country);
  }
  if (from !== undefined) {
    conditions.push("submitted_at >= ?");
    bindings.push(from);
  }
  if (before !== undefined) {
    conditions.push("submitted_at < ?");
    bindings.push(before);
  }

  const where = conditions.length ? " WHERE " + conditions.join(" AND ") : "";
  const direction = order === "asc" ? " ASC" : " DESC";
  return { where, bindings, orderBy: " ORDER BY " + signupSorts[sort] + direction + ", id" + direction, page, pageSize };
}

function hostedInboxStatus(settings, run) {
  const phase = !settings ? "unconfigured" : run?.sourceError ? "error" : run?.lastSyncAt ? "connected" : "ready";
  const messages = {
    unconfigured: "Signups will appear after the inbox that receives Shopify’s notifications is connected.",
    error: "The inbox could not be synchronized. Saved submissions are still available.",
    ready: "Waiting for the first import from the authorized signup inbox.",
  };
  return { phase, lastSyncAt: run?.lastSyncAt ?? null, unparsed: run?.unparsed ?? 0, message: messages[phase] ?? null };
}

async function listHostedSignups(db, filters, settings) {
  const { where, bindings, orderBy, pageSize } = filters;
  const [totals, countries, distribution, sync] = await db.batch([
    db.prepare(signupTotals),
    db.prepare(signupCountryCounts + " GROUP BY country_key ORDER BY country IS NULL, country COLLATE NOCASE"),
    db.prepare(signupCountryCounts + where + " GROUP BY country_key ORDER BY count DESC, country COLLATE NOCASE").bind(...bindings),
    db.prepare("SELECT synced_at AS lastSyncAt, source_error AS sourceError, unparsed FROM signup_sync WHERE id = 1"),
  ]);
  const filteredCount = distribution.results.reduce((total, row) => total + row.count, 0);
  const page = Math.min(filters.page, Math.max(1, Math.ceil(filteredCount / pageSize)));
  const { results: signups } = await db.prepare("SELECT " + signupColumns + " FROM signups" + where + orderBy + " LIMIT ? OFFSET ?")
    .bind(...bindings, pageSize, (page - 1) * pageSize).all();
  return {
    signups, metrics: totals.results[0], countries: countries.results, distribution: distribution.results,
    filteredCount, page, pageSize, status: hostedInboxStatus(settings, sync.results[0]),
  };
}

function hostedSignupCsvCell(value) {
  let text = String(value ?? "");
  if (/^[\s\uFEFF]*[=+\-@\t\r\n]/.test(text)) text = "'" + text;
  return '"' + text.replaceAll('"', '""') + '"';
}

async function exportHostedSignups(db, filters) {
  const maxId = await db.prepare("SELECT COALESCE(MAX(id), 0) AS id FROM signups").first("id");
  const { where, bindings, orderBy } = filters;
  const sql = "SELECT " + signupColumns + " FROM signups" + where + (where ? " AND" : " WHERE") +
    " id <= ?" + orderBy + " LIMIT ? OFFSET ?";
  const encoder = new TextEncoder();
  const pageSize = 100;
  let offset = 0;
  const output = new ReadableStream({
    start(controller) {
      controller.enqueue(encoder.encode("\uFEFFEmail address,Selected country,Customer comments,Submitted at (UTC)\r\n"));
    },
    async pull(controller) {
      const { results } = await db.prepare(sql).bind(...bindings, maxId, pageSize, offset).all();
      const lines = results.map((row) =>
        [row.email, row.country, row.comments, new Date(row.submittedAt).toISOString()].map(hostedSignupCsvCell).join(",") + "\r\n");
      if (lines.length) controller.enqueue(encoder.encode(lines.join("")));
      offset += results.length;
      if (results.length < pageSize) controller.close();
    },
  });
  return new Response(output, {
    headers: {
      ...resourceHeaders,
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": 'attachment; filename="pre-launch-signups.csv"',
    },
  });
}

async function importSignupNotifications(request, url, db, settings) {
  // The owner-private Sites gateway authorizes the browser or the unattended Site caller.
  const origin = request.headers.get("origin");
  if ((origin && origin !== url.origin) || ["cross-site", "same-site"].includes(request.headers.get("sec-fetch-site"))) {
    return json({ error: "Use the private dashboard to update signup reports." }, 403);
  }
  if (!settings) return json({ error: "The Shopify notification inbox needs to be connected." }, 409);
  if (request.headers.get("content-type")?.split(";")[0].trim() !== "application/json") {
    return json({ error: "Submit notifications as JSON." }, 415);
  }
  const limit = 750_000;
  if (Number(request.headers.get("content-length")) > limit) return json({ error: "Use a smaller notification batch." }, 413);
  const raw = await request.text();
  if (raw.length > limit) return json({ error: "Use a smaller notification batch." }, 413);
  let body;
  try {
    body = JSON.parse(raw);
  } catch {
    return json({ error: "Use a valid notification batch." }, 400);
  }
  if (body?.inboxError === true && !Object.hasOwn(body, "messages")) {
    await db.prepare(
      "INSERT INTO signup_sync (id, source_error) VALUES (1, 1) ON CONFLICT(id) DO UPDATE SET source_error = 1"
    ).run();
    return json({ status: "connection_error" });
  }
  if (!Array.isArray(body?.messages) || body.messages.length > 50 ||
    body.messages.some((message) => !message || typeof message.from !== "string" || typeof message.subject !== "string")) {
    return json({ error: "Supply up to 50 messages with their original sender and subject." }, 400);
  }

  const parsed = await Promise.all(body.messages.map((message) => signupFromNotification(message, settings)));
  const signups = parsed.flatMap((message) => message.signup ? [message.signup] : []);
  const unparsed = parsed.filter((message) => message.unreadable).length;
  const saved = await db.batch([
    ...signups.map((values) => db.prepare(insertSignup).bind(...values)),
    db.prepare(
      "INSERT INTO signup_sync (id, synced_at, source_error, unparsed) VALUES (1, ?, 0, ?) " +
      "ON CONFLICT(id) DO UPDATE SET synced_at = excluded.synced_at, source_error = 0, unparsed = excluded.unparsed"
    ).bind(Date.now(), unparsed),
  ]);
  const inserted = saved.slice(0, -1).reduce((total, result) => total + result.meta.changes, 0);
  return json({ status: "success", imported: inserted, duplicates: signups.length - inserted, unparsed });
}

async function hostedSignups(request, url, env) {
  const path = url.pathname;
  if (path === "/api/signups/website") return saveWebsiteSignup(request, env);
  const importing = path === "/api/signups/import";
  if (importing ? request.method !== "POST" : request.method !== "GET") {
    return json({ error: "Method unavailable." }, 405);
  }
  if (!importing && !request.headers.get("oai-authenticated-user-id")) {
    return json({ error: "Sign in with ChatGPT to view your pre-launch signups." }, 401);
  }
  try {
    const settings = signupSourceSettings(env);
    if (importing) return await importSignupNotifications(request, url, env.DB, settings);
    const filters = parseSignupFilters(url.searchParams);
    if (path === "/api/signups/export.csv") return await exportHostedSignups(env.DB, filters);
    if (path === "/api/signups") return json(await listHostedSignups(env.DB, filters, settings));
    return json({ error: "Signup report unavailable." }, 404);
  } catch (error) {
    if (error instanceof RangeError) return json({ error: error.message }, 400);
    return json({ error: "Signup reports are temporarily unavailable." }, 503);
  }
}
