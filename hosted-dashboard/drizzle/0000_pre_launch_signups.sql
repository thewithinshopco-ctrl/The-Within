CREATE TABLE signups (
  id INTEGER PRIMARY KEY,
  message_key TEXT NOT NULL UNIQUE,
  fingerprint TEXT NOT NULL UNIQUE,
  email TEXT NOT NULL,
  country_key TEXT NOT NULL,
  country TEXT,
  comments TEXT NOT NULL,
  submitted_at INTEGER NOT NULL,
  search_text TEXT NOT NULL
);
--> statement-breakpoint
CREATE INDEX signups_date ON signups(submitted_at);
--> statement-breakpoint
CREATE INDEX signups_country ON signups(country_key);
--> statement-breakpoint
CREATE TABLE signup_sync (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  synced_at INTEGER,
  source_error INTEGER NOT NULL DEFAULT 0,
  unparsed INTEGER NOT NULL DEFAULT 0
);
