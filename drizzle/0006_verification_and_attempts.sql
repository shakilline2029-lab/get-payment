ALTER TABLE submissions ADD COLUMN image_hash TEXT NOT NULL DEFAULT '';
--> statement-breakpoint
ALTER TABLE submissions ADD COLUMN flag TEXT NOT NULL DEFAULT '';
--> statement-breakpoint
CREATE TABLE attempts (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  kind TEXT NOT NULL,
  account_id INTEGER,
  payout_number TEXT NOT NULL DEFAULT '',
  token_name TEXT NOT NULL DEFAULT '',
  image_hash TEXT NOT NULL DEFAULT '',
  coins INTEGER NOT NULL DEFAULT 0,
  entry_date TEXT NOT NULL DEFAULT '',
  result TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
