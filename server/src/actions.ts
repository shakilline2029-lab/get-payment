// Get Payment — manual coin entry + screenshot proof payout requests.
//
// Flow: user registers once (name, bKash number, token name, WhatsApp
// number — saved in the database) -> types the coin count manually and
// attaches the History screenshot as proof -> the screenshot and the
// manual coin count are saved here -> a futuristic card shows the amount
// at the fixed rate (1000 coins = 10 Taka) -> "Send Payment Request"
// opens the admin's WhatsApp with the formatted request. The admin
// reviews submissions in the hidden panel (screenshot viewable there and
// via a screenshot-link column when copied out for the sheet), marks
// paid, and deletes rows to free space.
//
// A Gemini API setup place is reserved in the admin panel for later;
// it is not needed for the current manual flow, so no AI reads the
// screenshot now. Duplicate protection still applies: the same
// screenshot image can never be submitted twice, and the same entry
// (date + coins) is blocked for the same account, token, or number.
//
// Admin access: long-press the logo to open the lock screen, then the
// fixed 6-digit PIN the owner chose (stored only as a salted hash
// below). The admin panel keeps one week (Saturday–Friday, Dhaka)
// together; when a new week starts, the previous week's submissions,
// screenshots and attempt log are erased automatically. The permanent
// daily record is the owner's Google Sheet, fed from the admin
// panel's sheet-ready daily copy (date, name, token name, bKash
// number, coins, amount, WhatsApp, screenshot link).

import {
  defineAction,
  z,
  type ActionsModule,
  type Ctx,
} from "@hatch/space-sdk";
import { and, desc, eq, gt, inArray, lt, ne, or } from "drizzle-orm";
import * as schema from "./schema";

const RATE_TAKA_PER_1000 = 10;

function todayInDhaka(): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Dhaka",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date());
}

/** Current admin week in Dhaka: Saturday through Friday (YYYY-MM-DD). */
function currentWeek(): { start: string; end: string; today: string } {
  const today = todayInDhaka();
  const base = new Date(`${today}T12:00:00Z`);
  const daysSinceSaturday = (base.getUTCDay() + 1) % 7;
  const startDate = new Date(base.getTime() - daysSinceSaturday * 86_400_000);
  const endDate = new Date(startDate.getTime() + 6 * 86_400_000);
  const iso = (d: Date) => d.toISOString().slice(0, 10);
  return { start: iso(startDate), end: iso(endDate), today };
}

function amountFor(coins: number): number {
  return Math.round(((coins * RATE_TAKA_PER_1000) / 1000) * 100) / 100;
}

function normalizeNumber(raw: string): string {
  let digits = raw.replace(/[^\d]/g, "");
  if (digits.startsWith("880")) digits = digits.slice(2);
  return digits;
}

function isBdMobile(number: string): boolean {
  return /^01[3-9]\d{8}$/.test(number);
}

function base64ToBytes(dataBase64: string): Uint8Array {
  const binary = atob(dataBase64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

const ADMIN_PIN_LOCK_KEY = "admin_pin_lock";
const pinInput = z.string().regex(/^\d{6}$/);
/**
 * The owner's fixed admin PIN, kept only as a salted, stretched hash
 * (same v2 format as newPinHash). The PIN itself never appears here.
 */
const ADMIN_PIN_HASH =
  "v2:70395c7ff541d313a2e2e43ef1ce691b:00f92f1aa70f93acae4300c6b20312b2863be4eb9557954bb0b3249f3d130c49";

function toHex(bytes: Uint8Array): string {
  return [...bytes].map((b) => b.toString(16).padStart(2, "0")).join("");
}

async function sha256Hex(data: Uint8Array | string): Promise<string> {
  const bytes =
    typeof data === "string" ? new TextEncoder().encode(data) : data;
  const copy = new Uint8Array(bytes.length);
  copy.set(bytes);
  const digest = await crypto.subtle.digest("SHA-256", copy);
  return toHex(new Uint8Array(digest));
}

async function verifyPin(pin: string, stored: string): Promise<boolean> {
  if (stored.startsWith("v2:")) {
    const [, salt = "", expected = ""] = stored.split(":");
    let hash = await sha256Hex(`get-payment-admin:${salt}:${pin}`);
    for (let i = 0; i < 2000; i++) hash = await sha256Hex(`${salt}:${hash}`);
    return hash === expected;
  }
  return stored === (await sha256Hex(`get-payment-admin:${pin}`));
}

async function storedSetting(ctx: Ctx, key: string): Promise<string | null> {
  const db = ctx.db<typeof schema>();
  const rows = await db
    .select({ value: schema.settings.value })
    .from(schema.settings)
    .where(eq(schema.settings.key, key))
    .limit(1);
  return rows[0]?.value ?? null;
}

async function setSetting(ctx: Ctx, key: string, value: string): Promise<void> {
  const db = ctx.db<typeof schema>();
  const existing = await storedSetting(ctx, key);
  if (existing === null) {
    await db.insert(schema.settings).values({ key, value });
  } else {
    await db
      .update(schema.settings)
      .set({ value })
      .where(eq(schema.settings.key, key));
  }
}

/**
 * Admin data is only returned or changed with the correct admin PIN.
 * Five wrong tries lock the panel for 15 minutes.
 */
async function checkAdminPin(
  ctx: Ctx,
  pin: string,
): Promise<"ok" | "wrong" | "locked"> {
  const lockRaw = await storedSetting(ctx, ADMIN_PIN_LOCK_KEY);
  let failures = 0;
  let lockedUntil = 0;
  if (lockRaw) {
    try {
      const parsed = JSON.parse(lockRaw) as {
        failures?: number;
        lockedUntil?: number;
      };
      failures = parsed.failures ?? 0;
      lockedUntil = parsed.lockedUntil ?? 0;
    } catch {
      // Ignore a corrupt lock record.
    }
  }
  if (lockedUntil > Date.now()) return "locked";
  if (!(await verifyPin(pin, ADMIN_PIN_HASH))) {
    failures += 1;
    await setSetting(
      ctx,
      ADMIN_PIN_LOCK_KEY,
      JSON.stringify({
        failures,
        lockedUntil: failures >= 5 ? Date.now() + 15 * 60_000 : 0,
      }),
    );
    return failures >= 5 ? "locked" : "wrong";
  }
  if (failures > 0) {
    await setSetting(
      ctx,
      ADMIN_PIN_LOCK_KEY,
      JSON.stringify({ failures: 0, lockedUntil: 0 }),
    );
  }
  return "ok";
}

async function requireAdmin(ctx: Ctx, pin: string): Promise<void> {
  const result = await checkAdminPin(ctx, pin);
  if (result === "locked") {
    throw new Error(
      "অনেকবার ভুল পিন দেওয়া হয়েছে। ১৫ মিনিট পরে আবার চেষ্টা করুন।",
    );
  }
  if (result !== "ok") throw new Error("ভুল পিন। আবার চেষ্টা করুন।");
}

/**
 * Weekly reset: the admin panel holds only the current week
 * (Saturday–Friday, Dhaka). Anything from an earlier week —
 * submissions, their screenshots, and the attempt log — is erased.
 * Registered accounts stay, so users never have to register again.
 * The permanent daily record lives in the owner's Google Sheet.
 */
async function purgePreviousWeeks(ctx: Ctx): Promise<number> {
  const { start } = currentWeek();
  const weekStartInstant = new Date(`${start}T00:00:00+06:00`);
  const db = ctx.db<typeof schema>();
  const old = await db
    .select({
      id: schema.submissions.id,
      key: schema.submissions.screenshotBlobKey,
    })
    .from(schema.submissions)
    .where(
      or(
        and(
          ne(schema.submissions.entryDate, ""),
          lt(schema.submissions.entryDate, start),
        ),
        and(
          eq(schema.submissions.entryDate, ""),
          lt(schema.submissions.createdAt, weekStartInstant),
        ),
      ),
    );
  for (const row of old) {
    if (row.key) {
      try {
        await ctx.blobs.delete(row.key);
      } catch {
        // Row deletion still proceeds.
      }
    }
  }
  if (old.length > 0) {
    await db.delete(schema.submissions).where(
      inArray(
        schema.submissions.id,
        old.map((r) => r.id),
      ),
    );
  }
  await db
    .delete(schema.attempts)
    .where(lt(schema.attempts.createdAt, weekStartInstant));
  return old.length;
}

/** Record every submit attempt so cheating patterns stay visible. */
async function logAttempt(
  ctx: Ctx,
  attempt: {
    accountId?: number | null;
    payoutNumber?: string;
    tokenName?: string;
    imageHash?: string;
    coins?: number;
    entryDate?: string;
    result: string;
  },
): Promise<void> {
  try {
    const db = ctx.db<typeof schema>();
    await db.insert(schema.attempts).values({
      kind: "submit",
      accountId: attempt.accountId ?? null,
      payoutNumber: attempt.payoutNumber ?? "",
      tokenName: (attempt.tokenName ?? "").slice(0, 60),
      imageHash: attempt.imageHash ?? "",
      coins: attempt.coins ?? 0,
      entryDate: attempt.entryDate ?? "",
      result: attempt.result,
    });
  } catch {
    // Logging must never block the user's flow.
  }
}

const imageInput = z.object({
  dataBase64: z.string().min(100).max(9_000_000),
  mimeType: z.string().max(40),
});

const submissionShape = z.object({
  id: z.number(),
  userName: z.string(),
  tokenName: z.string(),
  coins: z.number(),
  amountTaka: z.number(),
  platform: z.string(),
  entryDatetime: z.string(),
  entryDate: z.string(),
  entryStatus: z.string(),
  payoutMethod: z.enum(["bkash", "nagad"]),
  payoutNumber: z.string(),
  whatsappNumber: z.string(),
  flag: z.string(),
  screenshotUrl: z.string().nullable(),
  status: z.enum(["pending", "paid"]),
  createdAt: z.string(),
});

type AccountRow = typeof schema.accounts.$inferSelect;

/** An account is only readable/updatable with its unguessable device token. */
async function verifiedAccount(
  ctx: Ctx,
  accountId: number | undefined,
  accountToken: string | undefined,
): Promise<AccountRow | null> {
  if (!accountId || !accountToken) return null;
  const db = ctx.db<typeof schema>();
  const rows = await db
    .select()
    .from(schema.accounts)
    .where(eq(schema.accounts.id, accountId))
    .limit(1);
  const row = rows[0];
  if (!row || !row.tokenHash) return null;
  return (await sha256Hex(accountToken)) === row.tokenHash ? row : null;
}

const accountShape = z.object({
  id: z.number(),
  name: z.string(),
  tokenName: z.string(),
  whatsappNumber: z.string(),
  payoutMethod: z.enum(["bkash", "nagad"]),
  payoutNumber: z.string(),
});

function toAccountShape(row: AccountRow): z.infer<typeof accountShape> {
  return {
    id: row.id,
    name: row.name,
    tokenName: row.tokenName,
    whatsappNumber: row.whatsappNumber,
    payoutMethod: row.payoutMethod,
    payoutNumber: row.payoutNumber,
  };
}

export const Actions = {
  saveAccount: defineAction({
    description:
      "Registers or updates the user's account (name, bKash number, token name, WhatsApp number) in the database, so later submissions only need the coin count and screenshot.",
    request: z.object({
      accountId: z.number().int().positive().optional(),
      accountToken: z.string().max(128).optional(),
      name: z.string().trim().min(1).max(60),
      tokenName: z.string().trim().min(1).max(60),
      payoutNumber: z.string().min(11).max(20),
      whatsappNumber: z.string().min(11).max(20),
    }),
    response: z.object({
      ok: z.boolean(),
      code: z.string(),
      account: accountShape.nullable(),
      accountToken: z.string(),
    }),
    async handler(ctx, args) {
      const number = normalizeNumber(args.payoutNumber);
      const whatsapp = normalizeNumber(args.whatsappNumber);
      if (!isBdMobile(number)) {
        return { ok: false, code: "bad_number", account: null, accountToken: "" };
      }
      if (!isBdMobile(whatsapp)) {
        return {
          ok: false,
          code: "bad_whatsapp",
          account: null,
          accountToken: "",
        };
      }
      const db = ctx.db<typeof schema>();
      const values = {
        name: args.name,
        tokenName: args.tokenName,
        whatsappNumber: whatsapp,
        // bKash is the only visible payout option; any Nagad number stays
        // in the backend account record only.
        payoutMethod: "bkash" as const,
        payoutNumber: number,
        updatedAt: new Date(),
      };
      if (args.accountId) {
        const existing = await verifiedAccount(
          ctx,
          args.accountId,
          args.accountToken,
        );
        if (!existing) {
          return {
            ok: false,
            code: "unauthorized",
            account: null,
            accountToken: "",
          };
        }
        await db
          .update(schema.accounts)
          .set(values)
          .where(eq(schema.accounts.id, existing.id));
        return {
          ok: true,
          code: "ok",
          account: toAccountShape({ ...existing, ...values }),
          accountToken: "",
        };
      }
      const accountToken = toHex(crypto.getRandomValues(new Uint8Array(32)));
      const inserted = await db
        .insert(schema.accounts)
        .values({ ...values, tokenHash: await sha256Hex(accountToken) })
        .returning();
      const row = inserted[0];
      if (!row) {
        return {
          ok: false,
          code: "save_failed",
          account: null,
          accountToken: "",
        };
      }
      return {
        ok: true,
        code: "ok",
        account: toAccountShape(row),
        accountToken,
      };
    },
  }),

  getAccount: defineAction({
    description:
      "Returns the saved account (name, token name, bKash and WhatsApp numbers) for this device so the main screen can use it automatically.",
    request: z.object({
      accountId: z.number().int().positive(),
      accountToken: z.string().min(1).max(128),
    }),
    response: z.object({ account: accountShape.nullable() }),
    async handler(ctx, args) {
      const row = await verifiedAccount(ctx, args.accountId, args.accountToken);
      if (!row) return { account: null };
      return { account: toAccountShape(row) };
    },
  }),

  submitRequest: defineAction({
    description:
      "Saves a manual coin payout request with its screenshot proof for the verified account, computing the Taka amount server-side at the fixed rate and rejecting duplicate screenshots or duplicate same-day entries.",
    request: z.object({
      accountId: z.number().int().positive(),
      accountToken: z.string().min(1).max(128),
      tokenName: z.string().trim().min(1).max(60),
      coins: z.number().int().min(1).max(100_000_000),
      payoutNumber: z.string().min(11).max(20),
      image: imageInput,
    }),
    response: z.object({
      ok: z.boolean(),
      code: z.string(),
      id: z.number(),
      amountTaka: z.number(),
      entryDate: z.string(),
    }),
    async handler(ctx, args) {
      const today = todayInDhaka();
      const amountTaka = amountFor(args.coins);
      const number = normalizeNumber(args.payoutNumber);
      const imageBytes = base64ToBytes(args.image.dataBase64);
      const imageHash = await sha256Hex(imageBytes).catch(() => "");
      const reject = async (code: string) => {
        await logAttempt(ctx, {
          accountId: args.accountId,
          payoutNumber: number,
          tokenName: args.tokenName,
          imageHash,
          coins: args.coins,
          entryDate: today,
          result: code,
        });
        return { ok: false, code, id: 0, amountTaka, entryDate: today };
      };

      const account = await verifiedAccount(
        ctx,
        args.accountId,
        args.accountToken,
      );
      if (!account) return reject("account_required");
      if (!isBdMobile(number)) return reject("bad_number");
      if (!imageHash) return reject("save_failed");

      const db = ctx.db<typeof schema>();

      // New week, clean panel: last week's data is erased first.
      await purgePreviousWeeks(ctx).catch(() => 0);

      const failedRecent = await db
        .select({ id: schema.attempts.id })
        .from(schema.attempts)
        .where(
          and(
            eq(schema.attempts.kind, "submit"),
            eq(schema.attempts.payoutNumber, number),
            inArray(schema.attempts.result, ["duplicate", "bad_number"]),
            gt(schema.attempts.createdAt, new Date(Date.now() - 3_600_000)),
          ),
        )
        .limit(6);
      if (failedRecent.length >= 5) return reject("too_many_attempts");

      // The same screenshot image can never be submitted twice, by anyone.
      const sameImage = await db
        .select({ id: schema.submissions.id })
        .from(schema.submissions)
        .where(eq(schema.submissions.imageHash, imageHash))
        .limit(1);
      if (sameImage.length > 0) return reject("duplicate");

      // Same entry again today for the same account, token, or number.
      const todaysSameCoins = await db
        .select({
          accountId: schema.submissions.accountId,
          payoutNumber: schema.submissions.payoutNumber,
          tokenName: schema.submissions.tokenName,
        })
        .from(schema.submissions)
        .where(
          and(
            eq(schema.submissions.entryDate, today),
            eq(schema.submissions.coins, args.coins),
          ),
        )
        .limit(100);
      const isDupe = todaysSameCoins.some(
        (r) =>
          r.accountId === account.id ||
          r.payoutNumber === number ||
          r.tokenName.toLowerCase() === args.tokenName.toLowerCase(),
      );
      if (isDupe) return reject("duplicate");
      const flag = todaysSameCoins.length > 0 ? "same_coins_other_user" : "";

      await db
        .update(schema.accounts)
        .set({
          tokenName: args.tokenName,
          payoutMethod: "bkash",
          payoutNumber: number,
          updatedAt: new Date(),
        })
        .where(eq(schema.accounts.id, account.id));

      const ext = args.image.mimeType === "image/png" ? "png" : "jpg";
      const screenshotBlobKey = `screenshots/${Date.now()}-${Math.random()
        .toString(36)
        .slice(2, 10)}.${ext}`;
      try {
        await ctx.blobs.put(screenshotBlobKey, imageBytes, {
          contentType:
            args.image.mimeType === "image/png" ? "image/png" : "image/jpeg",
        });
      } catch {
        return reject("save_failed");
      }

      const inserted = await db
        .insert(schema.submissions)
        .values({
          userName: account.name,
          tokenName: args.tokenName,
          coins: args.coins,
          amountTaka,
          platform: "",
          entryDatetime: "",
          entryDate: today,
          entryStatus: "",
          payoutMethod: "bkash",
          payoutNumber: number,
          whatsappNumber: account.whatsappNumber,
          accountId: account.id,
          imageHash,
          analysisHash: "",
          flag,
          screenshotBlobKey,
          status: "pending",
        })
        .returning({ id: schema.submissions.id });
      const row = inserted[0];
      if (!row) return reject("save_failed");

      await logAttempt(ctx, {
        accountId: account.id,
        payoutNumber: number,
        tokenName: args.tokenName,
        imageHash,
        coins: args.coins,
        entryDate: today,
        result: flag ? "ok_flagged" : "ok",
      });
      ctx.invalidateQueries();
      return { ok: true, code: "ok", id: row.id, amountTaka, entryDate: today };
    },
  }),

  updateSubmissionDetails: defineAction({
    description:
      "Updates only the editable card fields (token name and bKash number) on the account owner's own pending submission before the WhatsApp request is sent.",
    request: z.object({
      accountId: z.number().int().positive(),
      accountToken: z.string().min(1).max(128),
      submissionId: z.number().int().positive(),
      tokenName: z.string().trim().min(1).max(60),
      payoutNumber: z.string().min(11).max(20),
    }),
    response: z.object({ ok: z.boolean(), code: z.string() }),
    async handler(ctx, args) {
      const account = await verifiedAccount(
        ctx,
        args.accountId,
        args.accountToken,
      );
      if (!account) return { ok: false, code: "account_required" };
      const number = normalizeNumber(args.payoutNumber);
      if (!isBdMobile(number)) return { ok: false, code: "bad_number" };
      const db = ctx.db<typeof schema>();
      const rows = await db
        .select()
        .from(schema.submissions)
        .where(eq(schema.submissions.id, args.submissionId))
        .limit(1);
      const row = rows[0];
      if (!row || row.accountId !== account.id || row.status !== "pending") {
        return { ok: false, code: "not_found" };
      }
      await db
        .update(schema.submissions)
        .set({ tokenName: args.tokenName, payoutNumber: number })
        .where(eq(schema.submissions.id, row.id));
      await db
        .update(schema.accounts)
        .set({
          tokenName: args.tokenName,
          payoutNumber: number,
          updatedAt: new Date(),
        })
        .where(eq(schema.accounts.id, account.id));
      ctx.invalidateQueries();
      return { ok: true, code: "ok" };
    },
  }),

  verifyAdminPin: defineAction({
    description:
      "Checks the fixed admin PIN for the lock screen, with lockout after repeated wrong tries.",
    request: z.object({ pin: pinInput }),
    response: z.object({ ok: z.boolean(), code: z.string() }),
    async handler(ctx, args) {
      const result = await checkAdminPin(ctx, args.pin);
      return { ok: result === "ok", code: result };
    },
  }),

  listSubmissions: defineAction({
    description:
      "Lists this week's payout submissions newest first with screenshot links, for the PIN-protected admin panel; earlier weeks are erased first.",
    request: z.object({
      pin: pinInput,
      limit: z.number().int().positive().max(500).default(200),
    }),
    response: z.object({
      submissions: z.array(submissionShape),
      weekStart: z.string(),
      weekEnd: z.string(),
      today: z.string(),
    }),
    async handler(ctx, args) {
      await requireAdmin(ctx, args.pin);
      await purgePreviousWeeks(ctx).catch(() => 0);
      const week = currentWeek();
      const db = ctx.db<typeof schema>();
      const rows = await db
        .select()
        .from(schema.submissions)
        .orderBy(desc(schema.submissions.id))
        .limit(args.limit);
      const submissions = await Promise.all(
        rows.map(async (row) => {
          let screenshotUrl: string | null = null;
          if (row.screenshotBlobKey) {
            try {
              screenshotUrl = await ctx.blobs.getUrl(row.screenshotBlobKey);
            } catch {
              screenshotUrl = null;
            }
          }
          return {
            id: row.id,
            userName: row.userName,
            tokenName: row.tokenName,
            coins: row.coins,
            amountTaka: row.amountTaka,
            platform: row.platform,
            entryDatetime: row.entryDatetime,
            entryDate: row.entryDate,
            entryStatus: row.entryStatus,
            payoutMethod: row.payoutMethod,
            payoutNumber: row.payoutNumber,
            whatsappNumber: row.whatsappNumber,
            flag: row.flag,
            screenshotUrl,
            status: row.status,
            createdAt: row.createdAt.toISOString(),
          };
        }),
      );
      return {
        submissions,
        weekStart: week.start,
        weekEnd: week.end,
        today: week.today,
      };
    },
  }),

  listAttempts: defineAction({
    description:
      "Lists recent flagged submit attempts (duplicates and other rejected submissions) for the PIN-protected admin panel, so cheating behaviour stays visible.",
    request: z.object({
      pin: pinInput,
      limit: z.number().int().positive().max(200).default(50),
    }),
    response: z.object({
      attempts: z.array(
        z.object({
          id: z.number(),
          kind: z.string(),
          payoutNumber: z.string(),
          tokenName: z.string(),
          coins: z.number(),
          entryDate: z.string(),
          result: z.string(),
          createdAt: z.string(),
        }),
      ),
    }),
    async handler(ctx, args) {
      await requireAdmin(ctx, args.pin);
      const db = ctx.db<typeof schema>();
      const rows = await db
        .select()
        .from(schema.attempts)
        .where(ne(schema.attempts.result, "ok"))
        .orderBy(desc(schema.attempts.id))
        .limit(args.limit);
      return {
        attempts: rows.map((row) => ({
          id: row.id,
          kind: row.kind,
          payoutNumber: row.payoutNumber,
          tokenName: row.tokenName,
          coins: row.coins,
          entryDate: row.entryDate,
          result: row.result,
          createdAt: row.createdAt.toISOString(),
        })),
      };
    },
  }),

  setSubmissionStatus: defineAction({
    description: "Marks a submission as paid or back to pending.",
    request: z.object({
      pin: pinInput,
      id: z.number().int().positive(),
      status: z.enum(["pending", "paid"]),
    }),
    response: z.object({ ok: z.boolean() }),
    async handler(ctx, args) {
      await requireAdmin(ctx, args.pin);
      const db = ctx.db<typeof schema>();
      await db
        .update(schema.submissions)
        .set({ status: args.status })
        .where(eq(schema.submissions.id, args.id));
      ctx.invalidateQueries();
      return { ok: true };
    },
  }),

  deleteSubmission: defineAction({
    description:
      "Deletes one submission and its screenshot to free storage after the admin has copied it out.",
    request: z.object({ pin: pinInput, id: z.number().int().positive() }),
    response: z.object({ ok: z.boolean() }),
    async handler(ctx, args) {
      await requireAdmin(ctx, args.pin);
      const db = ctx.db<typeof schema>();
      const rows = await db
        .select({ key: schema.submissions.screenshotBlobKey })
        .from(schema.submissions)
        .where(eq(schema.submissions.id, args.id))
        .limit(1);
      const key = rows[0]?.key;
      if (key) {
        try {
          await ctx.blobs.delete(key);
        } catch {
          // Row deletion still proceeds.
        }
      }
      await db
        .delete(schema.submissions)
        .where(eq(schema.submissions.id, args.id));
      ctx.invalidateQueries();
      return { ok: true };
    },
  }),

  deletePaidSubmissions: defineAction({
    description:
      "Deletes all paid submissions and their screenshots to free storage.",
    request: z.object({ pin: pinInput }),
    response: z.object({ ok: z.boolean(), deleted: z.number() }),
    async handler(ctx, args) {
      await requireAdmin(ctx, args.pin);
      const db = ctx.db<typeof schema>();
      const rows = await db
        .select({
          id: schema.submissions.id,
          key: schema.submissions.screenshotBlobKey,
        })
        .from(schema.submissions)
        .where(eq(schema.submissions.status, "paid"));
      for (const row of rows) {
        if (row.key) {
          try {
            await ctx.blobs.delete(row.key);
          } catch {
            // Continue clearing the rest.
          }
        }
      }
      await db
        .delete(schema.submissions)
        .where(eq(schema.submissions.status, "paid"));
      ctx.invalidateQueries();
      return { ok: true, deleted: rows.length };
    },
  }),

  resetWeekData: defineAction({
    description:
      "Manually resets the admin panel now: deletes every submission, screenshot and attempt log entry (registered accounts stay).",
    request: z.object({ pin: pinInput }),
    response: z.object({ ok: z.boolean(), deleted: z.number() }),
    async handler(ctx, args) {
      await requireAdmin(ctx, args.pin);
      const db = ctx.db<typeof schema>();
      const rows = await db
        .select({
          id: schema.submissions.id,
          key: schema.submissions.screenshotBlobKey,
        })
        .from(schema.submissions);
      for (const row of rows) {
        if (row.key) {
          try {
            await ctx.blobs.delete(row.key);
          } catch {
            // Continue clearing the rest.
          }
        }
      }
      await db.delete(schema.submissions);
      await db.delete(schema.attempts);
      ctx.invalidateQueries();
      return { ok: true, deleted: rows.length };
    },
  }),
} satisfies ActionsModule;
