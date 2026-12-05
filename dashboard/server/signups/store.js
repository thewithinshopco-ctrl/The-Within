import { createHash } from "node:crypto";
import { closeSync, mkdirSync, openSync } from "node:fs";
import { dirname } from "node:path";
import Database from "better-sqlite3";
import { signupsDatabaseFile } from "./config.js";

const SORT_COLUMNS = {
  time: "submitted_at",
  email: "email COLLATE NOCASE",
  country: "country COLLATE NOCASE",
  comments: "comments COLLATE NOCASE",
};
const columns = "id, email, country_key AS countryKey, country, comments, submitted_at AS submittedAt";
const countryCounts = "SELECT country_key AS key, MIN(country) AS country, COUNT(*) AS count FROM signups";

function queryPart({ search, from, before, country }) {
  const clauses = [];
  const values = [];
  if (search) {
    clauses.push("instr(search_text, ?) > 0");
    values.push(search.normalize("NFKC").toLowerCase());
  }
  if (country !== undefined) {
    clauses.push("country_key = ?");
    values.push(country);
  }
  if (from !== undefined) {
    clauses.push("submitted_at >= ?");
    values.push(from);
  }
  if (before !== undefined) {
    clauses.push("submitted_at < ?");
    values.push(before);
  }
  return { where: clauses.length ? " WHERE " + clauses.join(" AND ") : "", values };
}

function orderBy({ sort, order }) {
  const field = Object.hasOwn(SORT_COLUMNS, sort) ? SORT_COLUMNS[sort] : SORT_COLUMNS.time;
  const direction = order === "asc" ? " ASC" : " DESC";
  return " ORDER BY " + field + direction + ", id" + direction;
}

export function openSignupStore(file = signupsDatabaseFile) {
  if (file !== ":memory:") {
    mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
    closeSync(openSync(file, "a", 0o600));
  }
  const db = new Database(file, { timeout: 5000 });
  db.pragma("journal_mode = WAL");
  db.exec([
    "CREATE TABLE IF NOT EXISTS signups (",
    "  id INTEGER PRIMARY KEY, message_id TEXT UNIQUE, fingerprint TEXT NOT NULL UNIQUE,",
    "  email TEXT NOT NULL, country_key TEXT NOT NULL, country TEXT, comments TEXT NOT NULL,",
    "  submitted_at INTEGER NOT NULL, search_text TEXT NOT NULL",
    ");",
    "CREATE INDEX IF NOT EXISTS signups_date ON signups(submitted_at);",
    "CREATE INDEX IF NOT EXISTS signups_country ON signups(country_key);",
    "CREATE TABLE IF NOT EXISTS signup_inbox_checkpoints (",
    "  source_key TEXT NOT NULL, uid_validity TEXT NOT NULL,",
    "  last_uid INTEGER NOT NULL DEFAULT 0, unparsed INTEGER NOT NULL DEFAULT 0,",
    "  PRIMARY KEY (source_key, uid_validity)",
    ");",
    "CREATE TABLE IF NOT EXISTS signup_inbox_runs (",
    "  source_key TEXT PRIMARY KEY, uid_validity TEXT NOT NULL, synced_at INTEGER NOT NULL",
    ");",
  ].join("\n"));
  const getCheckpoint = db.prepare("SELECT last_uid AS uid, unparsed FROM signup_inbox_checkpoints WHERE source_key = ? AND uid_validity = ?");
  const advanceCheckpoint = db.prepare([
    "INSERT INTO signup_inbox_checkpoints (source_key, uid_validity, last_uid, unparsed) VALUES (?, ?, ?, ?)",
    "ON CONFLICT(source_key, uid_validity) DO UPDATE SET last_uid = excluded.last_uid, unparsed = excluded.unparsed",
  ].join(" "));
  const insertSignup = db.prepare([
    "INSERT INTO signups (message_id, fingerprint, email, country_key, country, comments, submitted_at, search_text)",
    "VALUES (@messageId, @fingerprint, @email, @countryKey, @country, @comments, @submittedAt, @searchText)",
    "ON CONFLICT DO NOTHING",
  ].join(" "));
  const getLastRun = db.prepare([
    "SELECT runs.synced_at AS syncedAt, COALESCE(checkpoints.unparsed, 0) AS unparsed",
    "FROM signup_inbox_runs runs LEFT JOIN signup_inbox_checkpoints checkpoints",
    "ON runs.source_key = checkpoints.source_key AND runs.uid_validity = checkpoints.uid_validity",
    "WHERE runs.source_key = ?",
  ].join(" "));
  const recordRun = db.prepare([
    "INSERT INTO signup_inbox_runs (source_key, uid_validity, synced_at) VALUES (?, ?, ?)",
    "ON CONFLICT(source_key) DO UPDATE SET uid_validity = excluded.uid_validity, synced_at = excluded.synced_at",
    "WHERE excluded.synced_at >= synced_at",
  ].join(" "));
  const totals = db.prepare("SELECT COUNT(*) AS total, COUNT(DISTINCT NULLIF(country_key, '')) AS uniqueCountries FROM signups");
  const countries = db.prepare(countryCounts + " GROUP BY country_key ORDER BY country IS NULL, country COLLATE NOCASE");

  const saveBatch = db.transaction((source, validity, lastUid, messages) => {
    const checkpoint = getCheckpoint.get(source, validity) ?? { uid: 0, unparsed: 0 };
    if (lastUid <= checkpoint.uid) return;
    let unparsed = checkpoint.unparsed;
    for (const { uid, signup, unreadable } of messages) {
      if (uid <= checkpoint.uid) continue;
      if (unreadable) unparsed++;
      if (!signup) continue;

      const fingerprint = createHash("sha256").update(JSON.stringify([
        signup.email.normalize("NFKC").toLowerCase(), signup.countryKey, signup.comments, signup.submittedAt,
      ])).digest("hex");
      const searchText = [signup.email, signup.countryKey, signup.country, signup.comments]
        .join("\n").normalize("NFKC").toLowerCase();
      insertSignup.run({ ...signup, fingerprint, searchText });
    }
    advanceCheckpoint.run(source, validity, lastUid, unparsed);
  });

  const list = db.transaction((filters) => {
    const { where, values } = queryPart(filters);
    const filteredCount = db.prepare("SELECT COUNT(*) AS count FROM signups" + where).get(...values).count;
    const page = Math.min(filters.page, Math.max(1, Math.ceil(filteredCount / filters.pageSize)));
    const signups = db.prepare("SELECT " + columns + " FROM signups" + where + orderBy(filters) + " LIMIT ? OFFSET ?")
      .all(...values, filters.pageSize, (page - 1) * filters.pageSize);
    const distribution = db.prepare(countryCounts + where + " GROUP BY country_key ORDER BY count DESC, country COLLATE NOCASE")
      .all(...values);
    return { signups, metrics: totals.get(), countries: countries.all(), distribution, filteredCount, page, pageSize: filters.pageSize };
  });

  return {
    checkpoint: (source, validity) => getCheckpoint.get(source, validity)?.uid ?? 0,
    saveBatch: saveBatch.immediate,
    lastRun: (source) => getLastRun.get(source) ?? null,
    markSynced: (source, validity, at) => recordRun.run(source, validity, at),
    list,
    exportRows(filters) {
      const { where, values } = queryPart(filters);
      const sql = "SELECT " + columns + " FROM signups" + where + orderBy(filters);
      if (file === ":memory:") return db.prepare(sql).all(...values);
      return (function* () {
        const reader = new Database(file, { readonly: true, timeout: 5000 });
        try {
          yield* reader.prepare(sql).iterate(...values);
        } finally {
          reader.close();
        }
      })();
    },
    close: () => db.close(),
  };
}
