import { integer, real, sqliteTable, text } from "drizzle-orm/sqlite-core";

export const settings = sqliteTable("settings", {
  key: text("key").primaryKey(),
  value: text("value").notNull(),
});

export const accounts = sqliteTable("accounts", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  name: text("name").notNull(),
  tokenName: text("token_name").notNull().default(""),
  whatsappNumber: text("whatsapp_number").notNull().default(""),
  payoutMethod: text("payout_method", { enum: ["bkash", "nagad"] })
    .notNull()
    .default("bkash"),
  payoutNumber: text("payout_number").notNull(),
  /** Kept in the account/backend only; never shown as a UI option. */
  nagadNumber: text("nagad_number").notNull().default(""),
  tokenHash: text("token_hash").notNull().default(""),
  createdAt: integer("created_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
  updatedAt: integer("updated_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
});

export const submissions = sqliteTable("submissions", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  userName: text("user_name").notNull(),
  tokenName: text("token_name").notNull().default(""),
  coins: integer("coins").notNull(),
  amountTaka: real("amount_taka").notNull(),
  platform: text("platform").notNull().default(""),
  entryDatetime: text("entry_datetime").notNull().default(""),
  entryDate: text("entry_date").notNull().default(""),
  entryStatus: text("entry_status").notNull().default(""),
  payoutMethod: text("payout_method", { enum: ["bkash", "nagad"] })
    .notNull()
    .default("bkash"),
  payoutNumber: text("payout_number").notNull(),
  whatsappNumber: text("whatsapp_number").notNull().default(""),
  accountId: integer("account_id"),
  imageHash: text("image_hash").notNull().default(""),
  analysisHash: text("analysis_hash").notNull().default(""),
  flag: text("flag").notNull().default(""),
  screenshotBlobKey: text("screenshot_blob_key"),
  status: text("status", { enum: ["pending", "paid"] })
    .notNull()
    .default("pending"),
  createdAt: integer("created_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
});

/** Every analyze/submit attempt, for spotting duplicate or fake submissions. */
export const attempts = sqliteTable("attempts", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  kind: text("kind", { enum: ["analyze", "submit"] }).notNull(),
  accountId: integer("account_id"),
  payoutNumber: text("payout_number").notNull().default(""),
  tokenName: text("token_name").notNull().default(""),
  imageHash: text("image_hash").notNull().default(""),
  coins: integer("coins").notNull().default(0),
  entryDate: text("entry_date").notNull().default(""),
  result: text("result").notNull(),
  createdAt: integer("created_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
});
