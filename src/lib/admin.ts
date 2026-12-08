// Admin PIN — same behaviour as the original build: long-press the logo
// to open the lock screen, then the owner's fixed 6-digit PIN.
//
// The PIN itself never appears anywhere in this codebase. It is kept only
// as a salted, stretched hash (same v2 format as the original). Five wrong
// tries lock the panel for 15 minutes; the lock state lives in the
// Firestore `settings/admin_pin_lock` document so it is shared, like the
// original server-side lock.
//
// Security note: in this serverless port the PIN check runs in the
// browser, so it is a gate for the panel UI, not a server guarantee.
// Firestore rules (firestore.rules) are the backstop for account data.
// For full server-grade admin enforcement, admin actions would need to
// move to Cloud Functions — see README.md.
import { doc, getDoc, setDoc } from "firebase/firestore";
import { requireDb } from "./firebase";
import { sha256Hex } from "./util";

const ADMIN_PIN_LOCK_KEY = "admin_pin_lock";

/**
 * The owner's fixed admin PIN, kept only as a salted, stretched hash.
 * The PIN itself never appears here.
 */
const ADMIN_PIN_HASH =
  "v2:70395c7ff541d313a2e2e43ef1ce691b:00f92f1aa70f93acae4300c6b20312b2863be4eb9557954bb0b3249f3d130c49";

export function isValidPinFormat(pin: string): boolean {
  return /^\d{6}$/.test(pin);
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

interface LockState {
  failures: number;
  lockedUntil: number;
}

async function readLock(): Promise<LockState> {
  try {
    const snap = await getDoc(doc(requireDb(), "settings", ADMIN_PIN_LOCK_KEY));
    if (!snap.exists()) return { failures: 0, lockedUntil: 0 };
    const data = snap.data() as Partial<LockState>;
    return {
      failures: typeof data.failures === "number" ? data.failures : 0,
      lockedUntil: typeof data.lockedUntil === "number" ? data.lockedUntil : 0,
    };
  } catch {
    return { failures: 0, lockedUntil: 0 };
  }
}

async function writeLock(state: LockState): Promise<void> {
  try {
    await setDoc(doc(requireDb(), "settings", ADMIN_PIN_LOCK_KEY), state);
  } catch {
    // A failed lock write must never block the PIN check itself.
  }
}

/**
 * Checks the admin PIN. Returns "ok" | "wrong" | "locked".
 * Five wrong tries lock the panel for 15 minutes.
 */
export async function checkAdminPin(
  pin: string,
): Promise<"ok" | "wrong" | "locked"> {
  const lock = await readLock();
  if (lock.lockedUntil > Date.now()) return "locked";
  if (!(await verifyPin(pin, ADMIN_PIN_HASH))) {
    const failures = lock.failures + 1;
    await writeLock({
      failures,
      lockedUntil: failures >= 5 ? Date.now() + 15 * 60_000 : 0,
    });
    return failures >= 5 ? "locked" : "wrong";
  }
  if (lock.failures > 0) {
    await writeLock({ failures: 0, lockedUntil: 0 });
  }
  return "ok";
}

export async function verifyAdminPin(pin: string): Promise<{
  ok: boolean;
  code: string;
}> {
  if (!isValidPinFormat(pin)) return { ok: false, code: "wrong" };
  const result = await checkAdminPin(pin);
  return { ok: result === "ok", code: result };
}

export async function requireAdmin(pin: string): Promise<void> {
  if (!isValidPinFormat(pin)) throw new Error("ভুল পিন। আবার চেষ্টা করুন।");
  const result = await checkAdminPin(pin);
  if (result === "locked") {
    throw new Error(
      "অনেকবার ভুল পিন দেওয়া হয়েছে। ১৫ মিনিট পরে আবার চেষ্টা করুন।",
    );
  }
  if (result !== "ok") throw new Error("ভুল পিন। আবার চেষ্টা করুন।");
}
