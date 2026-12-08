ALTER TABLE accounts ADD COLUMN token_hash TEXT NOT NULL DEFAULT '';
--> statement-breakpoint
ALTER TABLE submissions ADD COLUMN analysis_hash TEXT NOT NULL DEFAULT '';
