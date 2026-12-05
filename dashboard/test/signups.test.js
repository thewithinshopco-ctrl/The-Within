import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdtemp, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createApp } from "../server/index.js";
import { inboxSettings } from "../server/signups/config.js";
import { parseSignupNotification, syncSignupMailbox } from "../server/signups/mail.js";
import { signupFilters } from "../server/signups/routes.js";
import { createSignupService } from "../server/signups/service.js";
import { openSignupStore } from "../server/signups/store.js";

const settings = inboxSettings({
  host: "inbox.example.test", user: "fixture@example.test", password: "test-only-app-password",
  mailbox: "Shopify notifications", from: "notifications@example.test", subject: "New customer message",
});
const firstDate = "Thu, 26 Nov 2026 18:30:00 +0000";
const firstTime = Date.parse(firstDate);
const secondDate = "Fri, 27 Nov 2026 09:15:00 +0000";

function notification({
  from = "notifications@example.test", email = "one@example.test", country = "United States",
  comment = "New collection please", date = firstDate, id = "first@example.test",
  marker = "Launch newsletter", html,
} = {}) {
  const headers = [
    "From: Shopify <" + from + ">",
    "Subject: [SPAM] New customer message on Nov 26",
    "MIME-Version: 1.0",
    "Content-Type: " + (html ? "text/html" : "text/plain") + "; charset=utf-8",
  ];
  if (id) headers.push("Message-ID: <" + id + ">");
  if (date) headers.push("Date: " + date);
  const text = [
    "You received a new message from your online store's contact form.",
    "Country Code: CA",
    "Signup request: " + marker,
    "Email: " + email,
    "Country: " + country,
    "Comments: " + comment,
    "Body: Launch newsletter signup request",
  ].join("\r\n");
  return Buffer.from(headers.join("\r\n") + "\r\n\r\n" + (html ?? text));
}

async function signup(options) {
  return (await parseSignupNotification(notification(options), null, settings)).signup;
}

async function withDatabase(callback) {
  const directory = await mkdtemp(join(tmpdir(), "the-within-signups-"));
  try {
    await callback(join(directory, "signups.sqlite"));
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

test("extracts the verified signup form fields and ignores other notifications", async () => {
  const comment = "Hello\nCountry: that is part of the comment\nThanks!";
  const entry = await signup({ comment });
  assert.equal(entry.email, "one@example.test");
  assert.equal(entry.country, "United States");
  assert.equal(entry.countryKey, "US");
  assert.equal(entry.comments, comment);
  assert.equal(entry.submittedAt, firstTime);
  assert.equal(await signup({ from: "other@example.test" }), undefined);
  assert.equal(await signup({ marker: "Another form" }), undefined);

  const unrelated = [
    "From: notifications@example.test",
    "Subject: New customer message",
    "Date: " + firstDate,
    "", "Email: other@example.test", "Country: Canada", "Comments: Interested", "Body: General store inquiry.",
  ].join("\r\n");
  assert.deepEqual(await parseSignupNotification(Buffer.from(unrelated), null, settings), {});

  const emptyCountry = await signup({ country: "", comment: "" });
  assert.equal(emptyCountry.country, null);
  assert.equal(emptyCountry.comments, "");
});

test("supports HTML-only notifications and falls back to the inbox receipt time", async () => {
  const html = "<p><strong>Signup Request</strong><br>Launch newsletter</p>" +
    "<p><strong>Email:</strong><br><a href='mailto:one@example.test'>one@example.test</a></p>" +
    "<p><strong>Country:</strong><br>CA</p><p><strong>Comments:</strong><br>Hello<br>New line</p>" +
    "<p><strong>Body:</strong><br>Launch newsletter signup request</p>";
  const received = new Date(firstTime);
  const result = await parseSignupNotification(notification({ html, date: null, id: null }), received, settings);
  assert.equal(result.signup.country, "Canada");
  assert.equal(result.signup.email, "one@example.test");
  assert.equal(result.signup.submittedAt, firstTime);
  assert.match(result.signup.comments, /Hello\s+New line/);
  assert.equal(result.signup.messageId, null);
  assert.deepEqual(await parseSignupNotification(notification({ date: null }), null, settings), { unreadable: true });
});

test("persists unique submissions and cursors across restarts and concurrent export", async () => {
  await withDatabase(async (path) => {
    const original = await signup();
    const copy = await signup({ id: "copy@example.test" });
    const repeat = await signup({ id: "repeat@example.test", date: secondDate, country: "CA", comment: "Second signup" });
    const db = openSignupStore(path);
    try {
      db.saveBatch(settings.sourceKey, "9", 3, [
        { uid: 1, signup: original }, { uid: 2, signup: copy }, { uid: 3, signup: repeat },
      ]);
      db.markSynced(settings.sourceKey, "9", firstTime);
      assert.deepEqual(db.list(signupFilters({})).metrics, { total: 2, uniqueCountries: 2 });
      assert.equal(db.checkpoint(settings.sourceKey, "9"), 3);
      const rows = db.exportRows(signupFilters({}));
      assert.equal(rows.next().value.countryKey, "CA");
      db.saveBatch(settings.sourceKey, "9", 4, [{ uid: 4, signup: original }]);
      rows.return();
      assert.equal(db.checkpoint(settings.sourceKey, "9"), 4);
    } finally {
      db.close();
    }
    if (process.platform !== "win32") assert.equal((await stat(path)).mode & 0o777, 0o600);

    const reopened = openSignupStore(path);
    try {
      assert.equal(reopened.checkpoint(settings.sourceKey, "9"), 4);
      assert.equal(reopened.lastRun(settings.sourceKey).syncedAt, firstTime);
      const data = reopened.list(signupFilters({ country: "CA", search: "SECOND", from: "2026-11-27" }));
      assert.equal(data.filteredCount, 1);
      assert.deepEqual(data.distribution, [{ key: "CA", country: "Canada", count: 1 }]);
      assert.equal(data.signups[0].submittedAt, Date.parse(secondDate));
    } finally {
      reopened.close();
    }
  });
});

test("sync uses TLS, resumes after a partial failure, and never marks email as read", async () => {
  const store = openSignupStore(":memory:");
  const raw = Array.from({ length: 21 }, (_, index) =>
    notification({ id: "test-" + index + "@example.test", email: "test-" + index + "@example.test" }));
  let fail = true;
  let searches = [];
  let closed = 0;
  const makeClient = (options) => {
    assert.equal(options.secure, true);
    assert.equal(options.tls.rejectUnauthorized, true);
    return {
      usable: true,
      mailbox: { uidValidity: 7n },
      on() {},
      async connect() {},
      async getMailboxLock(path, flags) {
        assert.equal(path, settings.mailbox);
        assert.deepEqual(flags, { readOnly: true });
        return { release() {} };
      },
      async search(criteria, flags) {
        assert.equal(flags.uid, true);
        assert.equal(criteria.from, settings.from);
        searches.push(criteria.uid);
        return raw.map((_, index) => index + 1);
      },
      async fetchAll(uids, query) {
        if (query.source && uids[0] === 21 && fail) throw new Error("Isolated inbox interruption");
        return uids.map((uid) => query.source
          ? { uid, source: raw[uid - 1] } : { uid, size: raw[uid - 1].length });
      },
      async logout() { closed++; },
    };
  };
  try {
    await assert.rejects(syncSignupMailbox(settings, store, makeClient), /Isolated inbox interruption/);
    assert.equal(store.checkpoint(settings.sourceKey, "7"), 20);
    fail = false;
    assert.equal(await syncSignupMailbox(settings, store, makeClient), "7");
    assert.equal(store.list(signupFilters({})).metrics.total, 21);
    assert.deepEqual(searches, ["1:*", "21:*"]);
    assert.equal(store.checkpoint(settings.sourceKey, "7"), 21);
    assert.equal(closed, 2);
  } finally {
    store.close();
  }
});

test("runs the signup sync at startup and serves local filtered reports and safe CSV", async () => {
  const store = openSignupStore(":memory:");
  const original = await signup({ comment: '=SUM(1,2)\nWith "quotes"' });
  const another = await signup({ id: "canada@example.test", country: "Canada", email: "two@example.test", date: secondDate });
  let synced = 0;
  const signups = createSignupService({
    loadSettings: async () => settings,
    openStore: () => store,
    syncMailbox: async () => {
      synced++;
      store.saveBatch(settings.sourceKey, "1", 2, [{ uid: 1, signup: original }, { uid: 2, signup: another }]);
      return "1";
    },
  });
  const server = createApp({ signups }).listen(0, "127.0.0.1");
  await once(server, "listening");
  try {
    signups.start();
    await signups.sync();
    assert.equal(synced, 1);
    const base = "http://127.0.0.1:" + server.address().port;
    const page = await fetch(base + "/pre-launch-signups");
    assert.match(await page.text(), /Pre-launch Signups/);
    const response = await fetch(base + "/api/signups?country=US&search=quotes&sort=email&order=asc");
    assert.equal(response.headers.get("cache-control"), "private, no-store");
    const data = await response.json();
    assert.equal(data.status.phase, "connected");
    assert.equal(data.metrics.total, 2);
    assert.equal(data.metrics.uniqueCountries, 2);
    assert.equal(data.filteredCount, 1);
    assert.equal(data.signups[0].email, "one@example.test");
    const csv = await fetch(base + "/api/signups/export.csv?country=US");
    assert.match(csv.headers.get("content-disposition"), /attachment/);
    const body = await csv.text();
    assert.ok(body.includes("\"'=SUM(1,2)\nWith \"\"quotes\"\"\""));
    assert.doesNotMatch(body, /two@example.test/);
    assert.equal((await fetch(base + "/api/signups?from=2026-02-30")).status, 400);
    assert.equal((await fetch(base + "/api/signups/sync", {
      method: "POST", headers: { "Sec-Fetch-Site": "cross-site" },
    })).status, 403);
    assert.equal((await fetch(base + "/.data/pre-launch-signups.sqlite")).status, 404);
    assert.equal((await fetch(base + "/api/signups/sync", { method: "POST" })).status, 202);
  } finally {
    await new Promise((resolve) => server.close(resolve));
    await signups.stop();
  }
});
