DROP TABLE IF EXISTS entries;
--> statement-breakpoint
CREATE TABLE submissions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_name TEXT NOT NULL,
  coins INTEGER NOT NULL,
  amount_taka REAL NOT NULL,
  platform TEXT NOT NULL DEFAULT '',
  entry_datetime TEXT NOT NULL DEFAULT '',
  entry_date TEXT NOT NULL DEFAULT '',
  entry_status TEXT NOT NULL DEFAULT '',
  payout_method TEXT NOT NULL DEFAULT 'bkash',
  payout_number TEXT NOT NULL,
  screenshot_blob_key TEXT,
  status TEXT NOT NULL DEFAULT 'pending',
  created_at INTEGER NOT NULL
);
