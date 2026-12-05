import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";

const sorts = new Set(["time", "email", "country", "comments"]);
const orders = new Set(["asc", "desc"]);

function dateQuery(value) {
  if (value === undefined) return undefined;
  const date = /^\d{4}-\d{2}-\d{2}$/.test(value) ? value + "T00:00:00.000Z" : value;
  const timestamp = Date.parse(date);
  if (!Number.isFinite(timestamp) || new Date(timestamp).toISOString() !== date) {
    throw new RangeError("Choose valid start and end dates.");
  }
  return timestamp;
}

export function signupFilters(query) {
  const single = (name) => {
    const value = query[name];
    if (value === undefined) return value;
    if (typeof value !== "string") throw new RangeError("Use one value per signup filter.");
    return value.trim();
  };
  const search = single("search") ?? "";
  const country = single("country");
  const from = dateQuery(single("from"));
  const before = dateQuery(single("before"));
  const sort = single("sort") ?? "time";
  const order = single("order") ?? "desc";
  const page = Number(single("page") ?? 1);
  const pageSize = Number(single("pageSize") ?? 50);

  if (search.length > 256 || (country?.length ?? 0) > 512 || !sorts.has(sort) || !orders.has(order)) {
    throw new RangeError("Choose a valid signup search, country, and sort order.");
  }
  if (from !== undefined && before !== undefined && from >= before) {
    throw new RangeError("Choose a date range that ends on or after its start date.");
  }
  if (!Number.isSafeInteger(page) || page < 1 || !Number.isSafeInteger(pageSize) || pageSize < 1 || pageSize > 100) {
    throw new RangeError("Choose a valid page and page size.");
  }
  return { search, country, from, before, sort, order, page, pageSize };
}

function csvCell(value) {
  let text = String(value ?? "");
  if (/^[\s\uFEFF]*[=+\-@\t\r\n]/.test(text)) text = "'" + text;
  return "\"" + text.replaceAll("\"", "\"\"") + "\"";
}

export function* signupCsv(rows) {
  yield "\uFEFFEmail address,Selected country,Customer comments,Submitted at (UTC)\r\n";
  for (const row of rows) {
    yield [row.email, row.country, row.comments, new Date(row.submittedAt).toISOString()].map(csvCell).join(",") + "\r\n";
  }
}

export function registerSignupRoutes(app, signups) {
  app.use("/api/signups", (req, res, next) => {
    res.set("Cache-Control", "private, no-store");
    const origin = req.get("origin");
    if (["cross-site", "same-site"].includes(req.get("sec-fetch-site")) ||
      (origin && origin !== "http://" + req.get("host"))) {
      return res.status(403).json({ error: "Open signup reports from the local dashboard." });
    }
    next();
  });

  app.get("/api/signups", async (req, res) => {
    const filters = signupFilters(req.query);
    const status = await signups.status();
    res.json({ ...signups.list(filters), status });
  });

  app.post("/api/signups/sync", async (_req, res) => {
    const status = await signups.status();
    if (!status.configured) return res.status(409).json({ error: status.message });
    void signups.sync();
    res.status(202).json({ status: await signups.status() });
  });

  app.get("/api/signups/export.csv", async (req, res) => {
    const rows = signups.exportRows(signupFilters(req.query));
    res.set({
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": 'attachment; filename="pre-launch-signups.csv"',
    });
    await pipeline(Readable.from(signupCsv(rows)), res);
  });
}
