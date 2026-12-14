// Get Payment — Firestore data layer (port of the original server actions).
//
// Flow (unchanged): user registers once (name, bKash number, token name,
// WhatsApp number — saved in Firestore) -> types the coin count manually
// and attaches the History screenshot as proof -> the screenshot and the
// manual coin count are saved -> a futuristic card shows the amount at the
// fixed rate (1000 coins = 10 Taka) -> "Send Payment Request" opens the
// admin's WhatsApp with the formatted request. The admin reviews
// submissions in the hidden panel, marks paid, and deletes rows.
//
// Screenshot storage: Firebase Storage needs a Blaze billing upgrade, so
// it is NOT used. Screenshots are stored as compressed base64 data URLs
// inside the submission document (see prepareImage in App.tsx, which
// downscales so the document stays under Firestore's 1 MiB limit).
// Tradeoff: very large screenshots are downscaled more aggressively; a
// screenshot that still does not fit is rejected with `image_too_large`
// instead of being silently lost.
//
// Duplicate / anti-cheat protection (same as the original, now enforced
// against Firestore instead of SQLite):
//  - the same screenshot image (SHA-256 of its bytes) can never be
//    submitted twice, by anyone;
//  - the same entry (same day + same coin count) is blocked for the same
//    token name — one user may hold many tokens, and the same coin
//    count under a different token of theirs is a separate submission;
//  - 5 failed attempts (duplicate / bad number) within an hour for one
//    number blocks further tries with `too_many_attempts`;
//  - every submit attempt is logged in `attempts` so cheating patterns
//    stay visible in the admin panel.
//
// Weekly reset: the admin panel holds only the current week
// (Saturday–Friday, Dhaka). Anything from an earlier week — submissions
// and the attempt log — is erased when the panel is opened or a new
// submission arrives. Registered accounts stay, so users never have to
// register again. The permanent daily record lives in the owner's
// Google Sheet, fed from the admin panel's sheet-ready daily copy.
//
// Security note: this is a serverless port, so these checks run in the
// browser against Firestore. The logic is identical to the original
// server actions, but enforcement now depends on Firestore rules
// (firestore.rules) instead of a trusted server. For full server-grade
// enforcement, admin actions would need to move to Cloud Functions —
// see README.md.
import {
  addDoc,
  collection,
  deleteDoc,
  doc,
  getDoc,
  getDocs,
  limit,
  onSnapshot,
  orderBy,
  query,
  setDoc,
  updateDoc,
  where,
} from "firebase/firestore";
import { ensureAuth, requireDb } from "./firebase";
import { requireAdmin } from "./admin";
import {
  amountFor,
  base64ToBytes,
  currentWeek,
  isBdMobile,
  isSubmissionOpen,
  normalizeNumber,
  pendingSubmissionBlockCode,
  sha256Hex,
  todayInDhaka,
} from "./util";

export interface Account {
  id: string;
  name: string;
  /** Primary (first) token — kept for older records and displays. */
  tokenName: string;
  /** Every token this user owns. One user may hold many tokens and
   *  submits coins + a screenshot per token. Always at least one. */
  tokenNames: string[];
  whatsappNumber: string;
  payoutMethod: "bkash";
  payoutNumber: string;
}

/** Trim, drop empties, de-duplicate (case-insensitive), cap the list. */
export function cleanTokenNames(raw: unknown): string[] {
  const list = Array.isArray(raw) ? raw : [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of list) {
    const name = String(item ?? "").trim().slice(0, 60);
    if (!name) continue;
    const key = name.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(name);
    if (out.length >= 20) break;
  }
  return out;
}

export interface Submission {
  id: string;
  userName: string;
  tokenName: string;
  coins: number;
  amountTaka: number;
  platform: string;
  entryDatetime: string;
  entryDate: string;
  entryStatus: string;
  payoutMethod: "bkash" | "nagad";
  payoutNumber: string;
  whatsappNumber: string;
  flag: string;
  screenshotUrl: string | null;
  status: "pending" | "paid";
  createdAt: string;
}

export interface Attempt {
  id: string;
  kind: string;
  payoutNumber: string;
  tokenName: string;
  coins: number;
  entryDate: string;
  result: string;
  createdAt: string;
}

interface SubmissionDoc {
  userName: string;
  tokenName: string;
  coins: number;
  amountTaka: number;
  payoutNumber: string;
  whatsappNumber: string;
  entryDate: string;
  flag: string;
  imageHash: string;
  screenshotData: string;
  status: "pending" | "paid";
  accountId: string;
  createdAt: string;
  createdAtMs: number;
}

interface AttemptDoc {
  kind: string;
  payoutNumber: string;
  tokenName: string;
  imageHash: string;
  coins: number;
  entryDate: string;
  result: string;
  createdAt: string;
  createdAtMs: number;
}

const MAX_SCREENSHOT_BASE64 = 700_000; // ~525 KB of image data; keeps the doc under Firestore's 1 MiB limit.

function toAccount(id: string, data: Record<string, unknown>): Account {
  // Older accounts hold a single tokenName; newer ones hold tokenNames[].
  const tokenNames = cleanTokenNames(
    Array.isArray(data.tokenNames) && data.tokenNames.length > 0
      ? data.tokenNames
      : [data.tokenName],
  );
  return {
    id,
    name: String(data.name ?? ""),
    tokenName: tokenNames[0] ?? "",
    tokenNames,
    whatsappNumber: String(data.whatsappNumber ?? ""),
    payoutMethod: "bkash",
    payoutNumber: String(data.payoutNumber ?? ""),
  };
}

function toSubmission(id: string, data: Record<string, unknown>): Submission {
  return {
    id,
    userName: String(data.userName ?? ""),
    tokenName: String(data.tokenName ?? ""),
    coins: Number(data.coins ?? 0),
    amountTaka: Number(data.amountTaka ?? 0),
    platform: "",
    entryDatetime: "",
    entryDate: String(data.entryDate ?? ""),
    entryStatus: "",
    payoutMethod: "bkash",
    payoutNumber: String(data.payoutNumber ?? ""),
    whatsappNumber: String(data.whatsappNumber ?? ""),
    flag: String(data.flag ?? ""),
    screenshotUrl: (data.screenshotData as string) || null,
    status: data.status === "paid" ? "paid" : "pending",
    createdAt: String(data.createdAt ?? ""),
  };
}

/** The account is only readable/updatable by its own anonymous uid. */
async function verifiedAccount(
  accountId: string | undefined,
  accountToken: string | undefined,
): Promise<Account | null> {
  if (!accountId || !accountToken) return null;
  if (accountToken !== accountId) return null;
  const uid = await ensureAuth();
  if (uid !== accountId) return null;
  const snap = await getDoc(doc(requireDb(), "accounts", accountId));
  if (!snap.exists()) return null;
  return toAccount(snap.id, snap.data());
}

async function logAttempt(attempt: {
  payoutNumber?: string;
  tokenName?: string;
  imageHash?: string;
  coins?: number;
  entryDate?: string;
  result: string;
}): Promise<void> {
  try {
    const now = new Date();
    await addDoc(collection(requireDb(), "attempts"), {
      kind: "submit",
      payoutNumber: attempt.payoutNumber ?? "",
      tokenName: (attempt.tokenName ?? "").slice(0, 60),
      imageHash: attempt.imageHash ?? "",
      coins: attempt.coins ?? 0,
      entryDate: attempt.entryDate ?? "",
      result: attempt.result,
      createdAt: now.toISOString(),
      createdAtMs: now.getTime(),
    } satisfies AttemptDoc);
  } catch {
    // Logging must never block the user's flow.
  }
}

/**
 * Weekly reset: the admin panel holds only the current week
 * (Saturday–Friday, Dhaka). Anything from an earlier week —
 * submissions and the attempt log — is erased. Accounts stay.
 */
export async function purgePreviousWeeks(): Promise<number> {
  const db = requireDb();
  const { start } = currentWeek();
  const weekStartMs = new Date(`${start}T00:00:00+06:00`).getTime();
  let deleted = 0;
  try {
    const subs = await getDocs(
      query(collection(db, "submissions"), orderBy("createdAtMs", "asc"), limit(500)),
    );
    for (const snap of subs.docs) {
      const data = snap.data() as Partial<SubmissionDoc>;
      const old =
        (data.entryDate && data.entryDate < start) ||
        (!data.entryDate && (data.createdAtMs ?? 0) < weekStartMs);
      if (old) {
        await deleteDoc(snap.ref);
        deleted += 1;
      }
    }
    const attempts = await getDocs(
      query(collection(db, "attempts"), orderBy("createdAtMs", "asc"), limit(500)),
    );
    for (const snap of attempts.docs) {
      const data = snap.data() as Partial<AttemptDoc>;
      if ((data.createdAtMs ?? 0) < weekStartMs) await deleteDoc(snap.ref);
    }
  } catch {
    // Purge must never block the user's flow.
  }
  return deleted;
}

export async function saveAccount(args: {
  accountId?: string;
  accountToken?: string;
  name: string;
  tokenNames: string[];
  payoutNumber: string;
  whatsappNumber: string;
}): Promise<{
  ok: boolean;
  code: string;
  account: Account | null;
  accountToken: string;
}> {
  const number = normalizeNumber(args.payoutNumber);
  const whatsapp = normalizeNumber(args.whatsappNumber);
  const tokenNames = cleanTokenNames(args.tokenNames);
  if (tokenNames.length === 0) {
    return { ok: false, code: "bad_token", account: null, accountToken: "" };
  }
  if (!isBdMobile(number)) {
    return { ok: false, code: "bad_number", account: null, accountToken: "" };
  }
  // WhatsApp number is optional at signup.
  const db = requireDb();
  const uid = await ensureAuth();
  const values = {
    name: args.name,
    tokenName: tokenNames[0] ?? "",
    tokenNames,
    whatsappNumber: whatsapp,
    payoutMethod: "bkash",
    payoutNumber: number,
    updatedAt: new Date().toISOString(),
  };
  if (args.accountId) {
    const existing = await verifiedAccount(args.accountId, args.accountToken);
    if (!existing) {
      return { ok: false, code: "unauthorized", account: null, accountToken: "" };
    }
    await updateDoc(doc(db, "accounts", existing.id), values);
    return {
      ok: true,
      code: "ok",
      account: { ...existing, ...values, payoutMethod: "bkash" as const },
      accountToken: "",
    };
  }
  await setDoc(doc(db, "accounts", uid), {
    ...values,
    tokenHash: await sha256Hex(uid),
    createdAt: new Date().toISOString(),
  });
  return {
    ok: true,
    code: "ok",
    account: { id: uid, ...values, payoutMethod: "bkash" as const },
    accountToken: uid,
  };
}

export async function getAccount(args: {
  accountId: string;
  accountToken: string;
}): Promise<{ account: Account | null }> {
  const row = await verifiedAccount(args.accountId, args.accountToken);
  return { account: row };
}

export async function submitRequest(args: {
  accountId: string;
  accountToken: string;
  tokenName: string;
  coins: number;
  payoutNumber: string;
  image: { dataBase64: string; mimeType: string };
}): Promise<{
  ok: boolean;
  code: string;
  id: string;
  amountTaka: number;
  entryDate: string;
}> {
  const today = todayInDhaka();
  const amountTaka = amountFor(args.coins);
  const number = normalizeNumber(args.payoutNumber);
  const imageHash = await sha256Hex(base64ToBytes(args.image.dataBase64)).catch(
    () => "",
  );
  const reject = async (code: string) => {
    await logAttempt({
      payoutNumber: number,
      tokenName: args.tokenName,
      imageHash,
      coins: args.coins,
      entryDate: today,
      result: code,
    });
    return { ok: false, code, id: "", amountTaka, entryDate: today };
  };

  // Daily window: submissions close at 3 PM Dhaka, reopen at midnight.
  if (!isSubmissionOpen(new Date())) return reject("closed");

  const account = await verifiedAccount(args.accountId, args.accountToken);
  if (!account) return reject("account_required");
  if (!isBdMobile(number)) return reject("bad_number");
  if (!imageHash) return reject("save_failed");
  if (args.image.dataBase64.length > MAX_SCREENSHOT_BASE64) {
    return reject("image_too_large");
  }

  const db = requireDb();

  // New week, clean panel: last week's data is erased first.
  await purgePreviousWeeks().catch(() => 0);

  // 5 failed attempts within an hour for this number blocks further tries.
  // NOTE: no orderBy() here on purpose. A where() + orderBy() query needs a
  // Firestore composite index that does not exist, and Firestore throws
  // "The query requires an index" — which made every submission fail with a
  // generic error. Fetch by number only and sort newest-first in code.
  const oneHourAgo = Date.now() - 3_600_000;
  const recent = await getDocs(
    query(collection(db, "attempts"), where("payoutNumber", "==", number), limit(100)),
  );
  const failedRecent = recent.docs
    .map((d) => d.data() as Partial<AttemptDoc>)
    .filter(
      (data) =>
        (data.createdAtMs ?? 0) > oneHourAgo &&
        (data.result === "duplicate" || data.result === "bad_number"),
    )
    .sort((a, b) => (b.createdAtMs ?? 0) - (a.createdAtMs ?? 0));
  if (failedRecent.length >= 5) return reject("too_many_attempts");

  // The same screenshot image can never be submitted twice, by anyone.
  const sameImage = await getDocs(
    query(
      collection(db, "submissions"),
      where("imageHash", "==", imageHash),
      limit(1),
    ),
  );
  if (!sameImage.empty) return reject("duplicate");

  // Same entry again today for the same account, token, or number.
  const todays = await getDocs(
    query(
      collection(db, "submissions"),
      where("entryDate", "==", today),
      where("coins", "==", args.coins),
      limit(100),
    ),
  );
  const todaysSameCoins = todays.docs.map((d) => d.data() as Partial<SubmissionDoc>);
  // Duplicate = the SAME token submitting the same coin count again
  // today. One user may hold many tokens, so the same coin count under
  // a DIFFERENT token of the same account / bKash number is a genuine
  // separate submission, not a duplicate — each token has its own
  // screenshot, and the identical-screenshot check above still blocks
  // reusing one image across tokens.
  const isDupe = todaysSameCoins.some(
    (r) => (r.tokenName ?? "").toLowerCase() === args.tokenName.toLowerCase(),
  );
  if (isDupe) return reject("duplicate");
  const flag = todaysSameCoins.length > 0 ? "same_coins_other_user" : "";

  // Keep the submitted token on the account's token list.
  const tokenNames = account.tokenNames.some(
    (t) => t.toLowerCase() === args.tokenName.toLowerCase(),
  )
    ? account.tokenNames
    : cleanTokenNames([...account.tokenNames, args.tokenName]);
  await updateDoc(doc(db, "accounts", account.id), {
    tokenName: tokenNames[0] ?? args.tokenName,
    tokenNames,
    payoutMethod: "bkash",
    payoutNumber: number,
    updatedAt: new Date().toISOString(),
  });

  const now = new Date();
  const ref = await addDoc(collection(db, "submissions"), {
    userName: account.name,
    tokenName: args.tokenName,
    coins: args.coins,
    amountTaka,
    payoutNumber: number,
    whatsappNumber: account.whatsappNumber,
    entryDate: today,
    flag,
    imageHash,
    screenshotData: `data:${args.image.mimeType};base64,${args.image.dataBase64}`,
    status: "pending",
    accountId: account.id,
    createdAt: now.toISOString(),
    createdAtMs: now.getTime(),
  } satisfies SubmissionDoc);

  await logAttempt({
    payoutNumber: number,
    tokenName: args.tokenName,
    imageHash,
    coins: args.coins,
    entryDate: today,
    result: flag ? "ok_flagged" : "ok",
  });
  return { ok: true, code: "ok", id: ref.id, amountTaka, entryDate: today };
}

/**
 * Pre-send safety check for the result card, with stale-batch
 * pruning. Each batch submission is classified on its own: still
 * exists, belongs to this account, and pending -> valid; removed
 * by the admin, already paid, or not owned -> pruned. One stale
 * entry left in localStorage must not deadlock Send for the valid
 * entries, and pruned entries must never reach WhatsApp or the
 * combined total. This runs even when a card entry is unchanged
 * and its save is skipped as a no-op.
 * Read-only: creates nothing, updates nothing, and returns ids
 * only — never payout numbers or screenshots.
 * `ok: false` means the account itself could not be verified;
 * otherwise `ok: true` with the valid/pruned split (valid may be
 * empty, which the caller turns into a submit-again reset).
 */
export async function verifySubmissionsForSend(args: {
  accountId: string;
  accountToken: string;
  submissionIds: string[];
}): Promise<{
  ok: boolean;
  code: string;
  validIds: string[];
  prunedIds: string[];
}> {
  const account = await verifiedAccount(args.accountId, args.accountToken);
  if (!account) {
    return { ok: false, code: "account_required", validIds: [], prunedIds: [] };
  }
  const db = requireDb();
  const uniqueIds = [...new Set(args.submissionIds)];
  const rows = await Promise.all(
    uniqueIds.map(async (submissionId) => {
      const snap = await getDoc(doc(db, "submissions", submissionId));
      const row = snap.exists()
        ? (snap.data() as Partial<SubmissionDoc>)
        : null;
      return { submissionId, block: pendingSubmissionBlockCode(row, account.id) };
    }),
  );
  const validIds = rows.filter((r) => !r.block).map((r) => r.submissionId);
  const prunedIds = rows.filter((r) => r.block).map((r) => r.submissionId);
  return { ok: true, code: "ok", validIds, prunedIds };
}

export async function updateSubmissionDetails(args: {
  accountId: string;
  accountToken: string;
  submissionId: string;
  tokenName: string;
  payoutNumber: string;
  /** Replacement screenshot (already downscaled by prepareImage). */
  image?: { dataBase64: string; mimeType: string };
}): Promise<{ ok: boolean; code: string }> {
  const account = await verifiedAccount(args.accountId, args.accountToken);
  if (!account) return { ok: false, code: "account_required" };
  const number = normalizeNumber(args.payoutNumber);
  if (!isBdMobile(number)) return { ok: false, code: "bad_number" };
  const db = requireDb();
  const snap = await getDoc(doc(db, "submissions", args.submissionId));
  const row = snap.exists() ? (snap.data() as Partial<SubmissionDoc>) : null;
  if (pendingSubmissionBlockCode(row, account.id)) {
    return { ok: false, code: "not_found" };
  }
  // pendingSubmissionBlockCode above guarantees the row exists.
  const existing = row as Partial<SubmissionDoc>;

  // A screenshot swapped on the result card goes through the SAME checks
  // as a fresh submit: size limit, and the duplicate-image check — a
  // screenshot that was already submitted by anyone is still blocked,
  // so a card swap can never bypass duplicate protection.
  let imageHash: string | undefined;
  let screenshotData: string | undefined;
  if (args.image) {
    if (args.image.dataBase64.length > MAX_SCREENSHOT_BASE64) {
      return { ok: false, code: "image_too_large" };
    }
    imageHash = await sha256Hex(base64ToBytes(args.image.dataBase64)).catch(
      () => "",
    );
    if (!imageHash) return { ok: false, code: "save_failed" };
    if (imageHash !== existing.imageHash) {
      const sameImage = await getDocs(
        query(
          collection(db, "submissions"),
          where("imageHash", "==", imageHash),
          limit(5),
        ),
      );
      const clash = sameImage.docs.some((d) => d.id !== args.submissionId);
      if (clash) {
        await logAttempt({
          payoutNumber: number,
          tokenName: args.tokenName,
          imageHash,
          coins: Number(existing.coins ?? 0),
          entryDate: String(existing.entryDate ?? ""),
          result: "duplicate",
        });
        return { ok: false, code: "duplicate" };
      }
    }
    screenshotData = `data:${args.image.mimeType};base64,${args.image.dataBase64}`;
  }

  await updateDoc(snap.ref, {
    tokenName: args.tokenName,
    payoutNumber: number,
    ...(imageHash ? { imageHash } : {}),
    ...(screenshotData ? { screenshotData } : {}),
  });
  // A renamed token is renamed in the account's token list too; the
  // user's other tokens stay untouched.
  const oldToken = String(existing.tokenName ?? "");
  const tokenNames = cleanTokenNames(
    account.tokenNames.map((t) =>
      t.toLowerCase() === oldToken.toLowerCase() ? args.tokenName : t,
    ),
  );
  await updateDoc(doc(db, "accounts", account.id), {
    tokenName: tokenNames[0] ?? args.tokenName,
    tokenNames:
      tokenNames.length > 0 ? tokenNames : cleanTokenNames([args.tokenName]),
    payoutNumber: number,
    updatedAt: new Date().toISOString(),
  });
  return { ok: true, code: "ok" };
}

/**
 * Public live payment board entry — ONLY what every visitor may see.
 * No bKash/Nagad number, no WhatsApp number, no screenshot, no real
 * name. Token Name is the only identifier.
 */
export interface PublicBoardEntry {
  id: string;
  tokenName: string;
  coins: number;
  amountTaka: number;
  entryDate: string;
  status: "pending" | "paid";
  createdAt: string;
}

/**
 * Live subscription for the public payment board. The query is
 * orderBy()-only on purpose: a where() + orderBy() combination needs
 * a Firestore composite index that does not exist, and Firestore
 * throws "The query requires an index" — the same bug that broke
 * submissions. Today's rows are filtered in code instead.
 */
export function subscribePublicBoard(
  onRows: (rows: PublicBoardEntry[]) => void,
  onError?: (err: unknown) => void,
): () => void {
  const db = requireDb();
  const q = query(
    collection(db, "submissions"),
    orderBy("createdAtMs", "desc"),
    limit(120),
  );
  return onSnapshot(
    q,
    (snap) => {
      const today = todayInDhaka();
      const rows: PublicBoardEntry[] = [];
      for (const d of snap.docs) {
        const data = d.data() as Partial<SubmissionDoc>;
        if (data.entryDate !== today) continue;
        rows.push({
          id: d.id,
          tokenName: String(data.tokenName ?? ""),
          coins: Number(data.coins ?? 0),
          amountTaka: Number(data.amountTaka ?? 0),
          entryDate: String(data.entryDate ?? ""),
          status: data.status === "paid" ? "paid" : "pending",
          createdAt: String(data.createdAt ?? ""),
        });
        if (rows.length >= 60) break;
      }
      onRows(rows);
    },
    (err) => onError?.(err),
  );
}

export async function listSubmissions(args: {
  pin: string;
  limit?: number;
}): Promise<{
  submissions: Submission[];
  weekStart: string;
  weekEnd: string;
  today: string;
}> {
  await requireAdmin(args.pin);
  await purgePreviousWeeks().catch(() => 0);
  const week = currentWeek();
  const db = requireDb();
  const snap = await getDocs(
    query(
      collection(db, "submissions"),
      orderBy("createdAtMs", "desc"),
      limit(args.limit ?? 500),
    ),
  );
  return {
    submissions: snap.docs.map((d) => toSubmission(d.id, d.data())),
    weekStart: week.start,
    weekEnd: week.end,
    today: week.today,
  };
}

export async function listAttempts(args: {
  pin: string;
  limit?: number;
}): Promise<{ attempts: Attempt[] }> {
  await requireAdmin(args.pin);
  const db = requireDb();
  const snap = await getDocs(
    query(
      collection(db, "attempts"),
      orderBy("createdAtMs", "desc"),
      limit(args.limit ?? 50),
    ),
  );
  const attempts = snap.docs
    .map((d) => {
      const data = d.data() as Partial<AttemptDoc>;
      return {
        id: d.id,
        kind: String(data.kind ?? "submit"),
        payoutNumber: String(data.payoutNumber ?? ""),
        tokenName: String(data.tokenName ?? ""),
        coins: Number(data.coins ?? 0),
        entryDate: String(data.entryDate ?? ""),
        result: String(data.result ?? ""),
        createdAt: String(data.createdAt ?? ""),
      } satisfies Attempt;
    })
    .filter((a) => a.result !== "ok");
  return { attempts };
}

export async function setSubmissionStatus(args: {
  pin: string;
  id: string;
  status: "pending" | "paid";
}): Promise<{ ok: boolean }> {
  await requireAdmin(args.pin);
  await updateDoc(doc(requireDb(), "submissions", args.id), {
    status: args.status,
  });
  return { ok: true };
}

export async function deleteSubmission(args: {
  pin: string;
  id: string;
}): Promise<{ ok: boolean }> {
  await requireAdmin(args.pin);
  await deleteDoc(doc(requireDb(), "submissions", args.id));
  return { ok: true };
}

export async function deletePaidSubmissions(args: {
  pin: string;
}): Promise<{ ok: boolean; deleted: number }> {
  await requireAdmin(args.pin);
  const db = requireDb();
  const snap = await getDocs(
    query(collection(db, "submissions"), where("status", "==", "paid"), limit(500)),
  );
  for (const d of snap.docs) await deleteDoc(d.ref);
  return { ok: true, deleted: snap.size };
}

function cleanDirectoryNames(raw: unknown[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of raw) {
    const name = String(item ?? "").trim().slice(0, 60);
    if (!name) continue;
    const key = name.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(name);
    if (out.length >= 500) break;
  }
  return out;
}

/**
 * Admin-only token name directory — the owner's verified token names,
 * arranged in the admin panel for reference. NAMES ONLY: token values
 * are login credentials and are never stored here or shown to users.
 */
export async function getTokenDirectory(args: {
  pin: string;
}): Promise<{ names: string[] }> {
  await requireAdmin(args.pin);
  const snap = await getDoc(doc(requireDb(), "settings", "tokenDirectory"));
  if (!snap.exists()) return { names: [] };
  const raw = snap.data().names;
  return { names: cleanDirectoryNames(Array.isArray(raw) ? raw : []) };
}

/**
 * Token names for user-side suggestions — typing just the number
 * (e.g. "5") suggests the full name (e.g. "Salmon-5"), so users
 * never have to type the whole token name. Names only, no values.
 */
export async function listTokenNames(): Promise<{ names: string[] }> {
  const snap = await getDoc(doc(requireDb(), "settings", "tokenDirectory"));
  if (!snap.exists()) return { names: [] };
  const raw = snap.data().names;
  return { names: cleanDirectoryNames(Array.isArray(raw) ? raw : []) };
}

export async function saveTokenDirectory(args: {
  pin: string;
  names: string[];
}): Promise<{ ok: boolean; names: string[] }> {
  await requireAdmin(args.pin);
  const names = cleanDirectoryNames(args.names);
  await setDoc(doc(requireDb(), "settings", "tokenDirectory"), {
    names,
    updatedAt: new Date().toISOString(),
  });
  return { ok: true, names };
}

export async function resetWeekData(args: {
  pin: string;
}): Promise<{ ok: boolean; deleted: number }> {
  await requireAdmin(args.pin);
  const db = requireDb();
  const subs = await getDocs(
    query(collection(db, "submissions"), orderBy("createdAtMs", "asc"), limit(500)),
  );
  for (const d of subs.docs) await deleteDoc(d.ref);
  const attempts = await getDocs(
    query(collection(db, "attempts"), orderBy("createdAtMs", "asc"), limit(500)),
  );
  for (const d of attempts.docs) await deleteDoc(d.ref);
  return { ok: true, deleted: subs.size };
}
