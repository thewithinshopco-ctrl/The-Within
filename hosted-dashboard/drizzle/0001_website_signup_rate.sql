CREATE TABLE website_signup_rate (
  client_key TEXT NOT NULL,
  window_start INTEGER NOT NULL,
  attempts INTEGER NOT NULL,
  PRIMARY KEY (client_key, window_start)
);
--> statement-breakpoint
CREATE INDEX website_signup_rate_window ON website_signup_rate(window_start);
