// Shared helpers — same rules as the original Hatch build.
// Rate is fixed: 1,000 coins = 10 Taka. Nobody can change it.
export const RATE_TAKA_PER_1000 = 10;
export const ADMIN_WHATSAPP = "8801902078035";

export function todayInDhaka(): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Dhaka",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date());
}

/** Current admin week in Dhaka: Saturday through Friday (YYYY-MM-DD). */
export function currentWeek(): { start: string; end: string; today: string } {
  const today = todayInDhaka();
  const base = new Date(`${today}T12:00:00Z`);
  const daysSinceSaturday = (base.getUTCDay() + 1) % 7;
  const startDate = new Date(base.getTime() - daysSinceSaturday * 86_400_000);
  const endDate = new Date(startDate.getTime() + 6 * 86_400_000);
  const iso = (d: Date) => d.toISOString().slice(0, 10);
  return { start: iso(startDate), end: iso(endDate), today };
}

export function amountFor(coins: number): number {
  return Math.round(((coins * RATE_TAKA_PER_1000) / 1000) * 100) / 100;
}

export function normalizeNumber(raw: string): string {
  let digits = raw.replace(/[^\d]/g, "");
  if (digits.startsWith("880")) digits = digits.slice(2);
  return digits;
}

export function isBdMobile(raw: string): boolean {
  return /^01[3-9]\d{8}$/.test(normalizeNumber(raw));
}

export function toHex(bytes: Uint8Array): string {
  return [...bytes].map((b) => b.toString(16).padStart(2, "0")).join("");
}

export async function sha256Hex(data: Uint8Array | string): Promise<string> {
  const bytes =
    typeof data === "string" ? new TextEncoder().encode(data) : data;
  const copy = new Uint8Array(bytes.length);
  copy.set(bytes);
  const digest = await crypto.subtle.digest("SHA-256", copy);
  return toHex(new Uint8Array(digest));
}

export function base64ToBytes(dataBase64: string): Uint8Array {
  const binary = atob(dataBase64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

/** Daily submission window in Dhaka time.
 *  Submissions open at midnight (00:00) and close at 3 PM (15:00).
 *  From 2 PM the countdown shows how much time is left to submit. */
export const SUBMIT_CLOSE_HOUR = 15;
export const SUBMIT_COUNTDOWN_START_HOUR = 14;

export type SubmitWindowStatus = "open" | "countdown" | "closed";

export function submitWindow(date: Date): {
  status: SubmitWindowStatus;
  msUntilClose: number;
  msUntilOpen: number;
} {
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone: "Asia/Dhaka",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hourCycle: "h23",
  }).formatToParts(date);
  const get = (type: string) =>
    Number(parts.find((p) => p.type === type)?.value ?? "0");
  const sinceMidnightMs =
    (get("hour") * 3600 + get("minute") * 60 + get("second")) * 1000;
  const closeMs = SUBMIT_CLOSE_HOUR * 3_600_000;
  const countdownMs = SUBMIT_COUNTDOWN_START_HOUR * 3_600_000;
  if (sinceMidnightMs >= closeMs) {
    // Closed until midnight.
    return {
      status: "closed",
      msUntilClose: 0,
      msUntilOpen: 86_400_000 - sinceMidnightMs,
    };
  }
  if (sinceMidnightMs >= countdownMs) {
    return {
      status: "countdown",
      msUntilClose: closeMs - sinceMidnightMs,
      msUntilOpen: 0,
    };
  }
  return { status: "open", msUntilClose: closeMs - sinceMidnightMs, msUntilOpen: 0 };
}

export function isSubmissionOpen(date: Date): boolean {
  return submitWindow(date).status !== "closed";
}

/**
 * Send-to-Admin safety gate for one saved submission row.
 * Returns "not_found" when the row is gone (e.g. removed by the
 * admin), belongs to a different account, or is no longer pending
 * (e.g. already paid) — in every such case WhatsApp must NOT open
 * for it. Returns null only for the account's own pending row.
 */
export function pendingSubmissionBlockCode(
  row: { accountId?: unknown; status?: unknown } | null | undefined,
  accountId: string,
): "not_found" | null {
  if (!row) return "not_found";
  if (row.accountId !== accountId || row.status !== "pending") {
    return "not_found";
  }
  return null;
}

/** Minimal shape of one entry in today's combined payment request. */
export interface BatchEntryLike {
  id: string;
  tokenName: string;
  coins: number;
  amountTaka: number;
}

/** Combined coins/Taka for a set of batch entries (remaining only). */
export function batchTotals(entries: BatchEntryLike[]): {
  coins: number;
  amountTaka: number;
} {
  return {
    coins: entries.reduce((sum, e) => sum + e.coins, 0),
    amountTaka:
      Math.round(entries.reduce((sum, e) => sum + e.amountTaka, 0) * 100) /
      100,
  };
}

/**
 * Split today's batch into entries that may still be sent and stale
 * entries that must be pruned (removed by the admin, already paid,
 * or no longer owned by this account). A stale entry left in
 * localStorage must never deadlock Send for the valid entries, and
 * must never be counted in the combined total or WhatsApp message.
 * Pure and order-preserving so it can be mock-tested without any
 * database or WhatsApp access.
 */
export function partitionBatchByValidity<T extends BatchEntryLike>(
  entries: T[],
  validIds: ReadonlySet<string> | readonly string[],
): {
  kept: T[];
  pruned: T[];
  keptTotals: { coins: number; amountTaka: number };
} {
  const valid = validIds instanceof Set ? validIds : new Set(validIds);
  const kept: T[] = [];
  const pruned: T[] = [];
  const seen = new Set<string>();
  for (const entry of entries) {
    if (seen.has(entry.id)) {
      pruned.push(entry);
      continue;
    }
    seen.add(entry.id);
    if (valid.has(entry.id)) kept.push(entry);
    else pruned.push(entry);
  }
  return { kept, pruned, keptTotals: batchTotals(kept) };
}
