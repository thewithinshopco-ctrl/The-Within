import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { gzipSync } from "node:zlib";
import worker from "../dist/server/index.js";

const reportFile = process.env.DASHBOARD_TEST_SNAPSHOT;
const snapshot = reportFile ? JSON.parse(await readFile(reportFile, "utf8")) : {
  shop: { name: "Isolated test store", domain: "isolated-test.myshopify.com", currency: "USD", timezone: "UTC" },
  capturedAt: "2025-01-08T21:00:00Z",
  periods: {
    last_30: {
      range: { from: "2024-12-10", to: "2025-01-08", today: "2025-01-08", grain: "day", period: "last_30" },
      reports: { sales: { revenue: 127.04 } },
      issues: {},
    },
  },
};
const env = { SHOPIFY_REPORTS_GZIP: gzipSync(JSON.stringify(snapshot)).toString("base64") };
const request = (path, headers) => new Request("https://dashboard.example.test" + path, { headers });
const owner = { "oai-authenticated-user-id": "synthetic-owner" };

test("serves the dashboard without blocking the Codex frame and serves its assets", async () => {
  const page = await worker.fetch(request("/"), env);
  assert.equal(page.status, 200);
  assert.doesNotMatch(page.headers.get("content-security-policy"), /frame-ancestors\s+'self'(?:;|$)/);
  assert.notEqual(page.headers.get("cross-origin-resource-policy"), "same-origin");
  assert.match(await page.text(), /The Within · Shopify Analytics/);
  for (const asset of ["/dashboard.css", "/dashboard.js", "/assets/chart.js", "/assets/body.woff2", "/assets/display.woff2", "/assets/icons.woff2"]) {
    assert.equal((await worker.fetch(request(asset), env)).status, 200);
  }
});

test("requires visitor identity for saved Shopify reports", async () => {
  assert.equal((await worker.fetch(request("/api/dashboard"), env)).status, 401);
  assert.equal((await worker.fetch(request("/.shopify-reports.json"), env)).status, 404);
});

test("loads each available snapshot range and keeps reports out of shared caches", async () => {
  for (const [period, { range, reports }] of Object.entries(snapshot.periods)) {
    const response = await worker.fetch(request("/api/dashboard?period=" + period, owner), env);
    assert.equal(response.status, 200);
    assert.equal(response.headers.get("cache-control"), "private, no-store");
    assert.equal(response.headers.get("cross-origin-resource-policy"), "same-origin");
    const data = await response.json();
    assert.equal(data.connection.state, "snapshot");
    assert.equal(data.updatedAt, snapshot.capturedAt);
    assert.ok(JSON.stringify(data.range) === JSON.stringify(range), "Saved date range matches");
    assert.ok(JSON.stringify(data.reports) === JSON.stringify(reports), "Saved report payload matches");
  }
  assert.equal((await worker.fetch(request("/api/dashboard?period=unknown", owner), env)).status, 400);
  assert.equal((await worker.fetch(request("/api/dashboard", owner), {})).status, 503);
  assert.equal((await worker.fetch(request("/api/health"), env)).status, 200);
});

const schemas = await Promise.all(["0000_pre_launch_signups.sql", "0001_website_signup_rate.sql"].map((file) =>
  readFile(new URL("../drizzle/" + file, import.meta.url), "utf8")));

function createSignupDatabase(t) {
  const db = new DatabaseSync(":memory:");
  for (const schema of schemas) db.exec(schema);
  t.after(() => db.close());
  const prepare = (sql) => {
    const statement = db.prepare(sql);
    const bind = (...values) => {
      const read = /^\s*SELECT\b/i.test(sql) || /\bRETURNING\b/i.test(sql);
      const run = () => read
        ? { results: statement.all(...values) }
        : { meta: { changes: Number(statement.run(...values).changes) } };
      return {
        bind, run, all: run,
        first: (column) => {
          const row = statement.get(...values);
          return row ? (column ? row[column] : row) : null;
        },
      };
    };
    return bind();
  };
  return {
    prepare,
    batch(statements) {
      db.exec("BEGIN");
      try {
        const results = statements.map((statement) => statement.run());
        db.exec("COMMIT");
        return results;
      } catch (error) {
        db.exec("ROLLBACK");
        throw error;
      }
    },
  };
}

const notification = {
  from: "Shopify <shop-notifications@example.test>",
  subject: "New customer message on January 8",
  messageId: "<isolated-submission-1@example.test>",
  date: "2025-01-08T21:00:00.000Z",
  text: "Country Code: US\nEmail: ada@example.test\nCountry: Canada\nSignup request: Launch newsletter\n" +
    "Comments: =Test comment\nSecond line\nBody: Launch newsletter signup request",
};
const signupSettings = {
  SIGNUPS_NOTIFICATION_FROM: "shop-notifications@example.test",
  SIGNUPS_NOTIFICATION_SUBJECT: "New customer message on",
};
const importRequest = (body, headers = {}) => new Request("https://dashboard.example.test/api/signups/import", {
  method: "POST",
  headers: { "Content-Type": "application/json", ...headers },
  body: JSON.stringify(body),
});

test("serves the signup page and reports a disconnected inbox with an empty database", async (t) => {
  const signupEnv = { ...env, DB: createSignupDatabase(t) };
  const page = await worker.fetch(request("/pre-launch-signups"), signupEnv);
  assert.equal(page.status, 200);
  assert.match(await page.text(), /Pre-launch Signups · The Within/);
  const home = await worker.fetch(request("/"), signupEnv);
  assert.match(await home.text(), /href="\/pre-launch-signups"/);
  assert.equal((await worker.fetch(request("/signups.js"), signupEnv)).status, 200);
  assert.equal((await worker.fetch(request("/signups.css"), signupEnv)).status, 200);
  assert.equal((await worker.fetch(request("/api/signups"), signupEnv)).status, 401);
  assert.equal((await worker.fetch(request("/api/signups/export.csv"), signupEnv)).status, 401);
  const response = await worker.fetch(request("/api/signups", owner), signupEnv);
  assert.equal(response.headers.get("cache-control"), "private, no-store");
  const data = await response.json();
  assert.equal(data.status.phase, "unconfigured");
  assert.deepEqual(data.metrics, { total: 0, uniqueCountries: 0 });
  assert.deepEqual(data.signups, []);
  assert.equal((await worker.fetch(importRequest({ messages: [] }), signupEnv)).status, 409);
});

test("imports the authorized form, deduplicates and exports actual filtered rows", async (t) => {
  const signupEnv = { DB: createSignupDatabase(t), ...signupSettings };
  const messages = [
    notification,
    { ...notification, messageId: "<forwarded-copy@example.test>" },
    { ...notification, messageId: "<isolated-submission-2@example.test>", date: "2025-01-09T21:00:00.000Z" },
    { ...notification, messageId: "<isolated-submission-3@example.test>",
      text: "Email: cam@example.test\nCountry Code: DE\nSignup request: Launch newsletter" },
    { ...notification, messageId: "<other-form@example.test>", text: "Email: other@example.test\nBody: Unrelated form" },
    { ...notification, from: "other-notification@example.test" },
  ];
  assert.equal((await worker.fetch(importRequest({ messages }, { Origin: "https://elsewhere.example.test" }), signupEnv)).status, 403);
  const imported = await worker.fetch(importRequest({ messages }), signupEnv);
  assert.deepEqual(await imported.json(), { status: "success", imported: 3, duplicates: 1, unparsed: 0 });
  assert.equal((await (await worker.fetch(importRequest({ messages }), signupEnv)).json()).imported, 0);

  const base = await (await worker.fetch(request("/api/signups?pageSize=1&sort=email&order=asc", owner), signupEnv)).json();
  assert.equal(base.status.phase, "connected");
  assert.deepEqual(base.metrics, { total: 3, uniqueCountries: 1 });
  assert.equal(base.signups.length, 1);
  assert.equal(base.signups[0].email, "ada@example.test");
  assert.deepEqual(base.distribution.map(({ key, count }) => [key, count]), [["CA", 2], ["", 1]]);

  const query = "?search=second&country=CA&from=2025-01-08&before=2025-01-09";
  const filtered = await (await worker.fetch(request("/api/signups" + query, owner), signupEnv)).json();
  assert.equal(filtered.filteredCount, 1);
  assert.equal(filtered.signups[0].country, "Canada");
  assert.equal(filtered.metrics.uniqueCountries, 1);
  const csv = await worker.fetch(request("/api/signups/export.csv" + query, owner), signupEnv);
  assert.equal(csv.headers.get("content-disposition"), 'attachment; filename="pre-launch-signups.csv"');
  assert.match(await csv.text(), /"ada@example\.test","Canada","'=Test comment\nSecond line","2025-01-08T21:00:00\.000Z"/);

  await worker.fetch(importRequest({ inboxError: true }), signupEnv);
  const retained = await (await worker.fetch(request("/api/signups", owner), signupEnv)).json();
  assert.equal(retained.status.phase, "error");
  assert.equal(retained.status.lastSyncAt, base.status.lastSyncAt);
  assert.equal(retained.metrics.total, 3);
  assert.equal((await worker.fetch(request("/api/signups?country=CA&country=US", owner), signupEnv)).status, 400);
  assert.equal((await worker.fetch(request("/api/signups?sort=__proto__", owner), signupEnv)).status, 400);
});

test("saves verified website submissions into the existing reports and deduplicates a retry", async (t) => {
  const key = "f".repeat(64);
  const db = createSignupDatabase(t);
  const signupEnv = { DB: db, ...signupSettings, SIGNUP_INTAKE_KEY: key };
  const original = {
    email: "newsletter@example.test",
    country: "Canada",
    requestId: crypto.randomUUID(),
    clientKey: "e".repeat(64),
  };
  const submit = (body, headers) => worker.fetch(new Request("https://dashboard.example.test/api/signups/website", {
    method: "POST", headers: { "Content-Type": "application/json", ...headers }, body: JSON.stringify(body),
  }), signupEnv);
  const service = { "x-within-signup-key": key };

  assert.equal((await submit(original, owner)).status, 403);
  assert.equal((await submit(original, { "x-within-signup-key": "d".repeat(64) })).status, 403);
  assert.equal((await worker.fetch(request("/api/signups/website", service), signupEnv)).status, 405);
  assert.equal((await submit({ ...original, country: "" }, service)).status, 400);
  assert.equal((await submit({ ...original, country: "Unknown" }, service)).status, 400);
  assert.equal((await submit({ ...original, comments: "a".repeat(2001) }, service)).status, 400);
  assert.equal((await submit({ ...original, email: "invalid" }, service)).status, 400);

  const [first, retry] = await Promise.all([submit(original, service), submit(original, service)]);
  assert.deepEqual([first.status, retry.status].sort(), [200, 201]);
  assert.deepEqual(await first.json(), { status: "saved" });
  assert.deepEqual(await retry.json(), { status: "saved" });
  assert.equal((await worker.fetch(request("/api/signups", service), signupEnv)).status, 401);
  const report = await (await worker.fetch(request("/api/signups", owner), signupEnv)).json();
  assert.deepEqual(report.metrics, { total: 1, uniqueCountries: 1 });
  assert.deepEqual(report.distribution, [{ key: "CA", country: "Canada", count: 1 }]);
  assert.equal(report.signups[0].email, original.email);
  assert.equal(report.signups[0].comments, "");
  assert.ok(report.signups[0].submittedAt > 0);

  await db.prepare("UPDATE website_signup_rate SET attempts = 60 WHERE client_key = ?").bind(original.clientKey).run();
  assert.equal((await submit({ ...original, requestId: crypto.randomUUID() }, service)).status, 429);
  assert.equal((await submit(original, service)).status, 200);

  const imported = await worker.fetch(importRequest({ messages: [notification] }), signupEnv);
  assert.equal((await imported.json()).imported, 1);
  const csv = await worker.fetch(request("/api/signups/export.csv", owner), signupEnv);
  const rows = await csv.text();
  assert.match(rows, /"newsletter@example\.test","Canada","",/);
  assert.match(rows, /"ada@example\.test","Canada",/);
});
