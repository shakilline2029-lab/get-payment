import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type ChangeEvent,
  type DragEvent,
  type PointerEvent,
} from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  AlertTriangle,
  BadgeCheck,
  CalendarDays,
  Camera,
  Check,
  Clock3,
  Coins,
  Copy,
  Delete,
  Download,
  Eye,
  ImageUp,
  KeyRound,
  Heart,
  Image as ImageIcon,
  Layers,
  Loader2,
  Lock,
  MessageCircle,
  Pencil,
  Plus,
  RotateCcw,
  Search,
  Send,
  ShieldCheck,
  Sparkles,
  Trash2,
  User,
  Users,
  Volume2,
  VolumeX,
  Wallet,
  X,
} from "lucide-react";
import * as api from "./lib/db";
import { verifyAdminPin as verifyAdminPinFn } from "./lib/admin";
import { FIREBASE_CONFIGURED, ensureAuth } from "./lib/firebase";
import type { Submission } from "./lib/db";
import { batchTotals, partitionBatchByValidity, submitWindow } from "./lib/util";
import { BirdLogo } from "./components/BirdLogo";
const ADMIN_WHATSAPP = "8801902078035";
const PROFILE_KEY = "get-payment-profile";
const BATCH_KEY = "get-payment-batch";


type Stage = "entry" | "calculating" | "card" | "sent";

interface Profile {
  name: string;
  /** Every token this user owns — one user may hold many tokens. */
  tokenNames: string[];
  /** The token currently selected for submission. */
  selectedToken: string;
  /** bKash number — the only payout number shown in the UI. */
  number: string;
  whatsappNumber: string;
  accountId: string | null;
  accountToken: string;
}

/** One token's submission inside today's combined payment request. */
interface BatchEntry {
  id: string;
  tokenName: string;
  coins: number;
  amountTaka: number;
  /** Small preview of the submitted screenshot, for the grid. */
  screenshot?: string;
}

/** Trim, drop empties, de-duplicate (case-insensitive), cap at 20. */
function cleanTokens(raw: unknown): string[] {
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

function todayDhaka(): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Dhaka",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date());
}

/**
 * Today's already-submitted tokens, kept on the device so a refresh
 * between submitting tokens and sending the combined WhatsApp request
 * never loses the running total.
 */
function loadBatch(accountId: string | null): BatchEntry[] {
  try {
    const raw = localStorage.getItem(BATCH_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as {
      date?: string;
      accountId?: string | null;
      entries?: BatchEntry[];
    };
    if (parsed.date !== todayDhaka()) return [];
    if ((parsed.accountId ?? null) !== accountId) return [];
    if (!Array.isArray(parsed.entries)) return [];
    return parsed.entries.filter(
      (e) =>
        e && typeof e.id === "string" && typeof e.tokenName === "string" &&
        Number(e.coins) > 0,
    );
  } catch {
    return [];
  }
}

/** Persist today's batch immediately (the batch effect also syncs
 *  state, but pruning must reach localStorage before WhatsApp opens
 *  or the page closes, or the stale entry would come back). */
function persistBatch(accountId: string | null, entries: BatchEntry[]) {
  try {
    if (entries.length > 0) {
      localStorage.setItem(
        BATCH_KEY,
        JSON.stringify({ date: todayDhaka(), accountId, entries }),
      );
    } else {
      localStorage.removeItem(BATCH_KEY);
    }
  } catch {
    // Storage may be unavailable; in-memory pruning still applies.
  }
}

/** Clear Bengali notice when stale entries are dropped from the
 *  batch. Token names only — never payout numbers or screenshots. */
function prunedBatchNotice(pruned: BatchEntry[], keptCount: number): string {
  const names = [...new Set(pruned.map((e) => e.tokenName))].join(", ");
  const dropped = `সরিয়ে ফেলা বা পেমেন্ট হয়ে যাওয়া ${bnNum(pruned.length)}টি জমা (${names}) তালিকা থেকে বাদ দেওয়া হয়েছে।`;
  return keptCount > 0
    ? `${dropped} বাকি ${bnNum(keptCount)}টি জমা পাঠানো হচ্ছে, মোট হিসাব বাকিগুলো দিয়েই করা হয়েছে।`
    : `${dropped} নতুন করে কয়েন ও স্ক্রিনশট জমা দিন।`;
}

interface PreparedImage {
  dataBase64: string;
  mimeType: string;
  previewUrl: string;
}

function loadProfile(): Profile {
  try {
    const raw = localStorage.getItem(PROFILE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<Profile> & {
        method?: string;
        tokenName?: string;
      };
      // Older profiles hold a single tokenName; migrate to the list.
      const tokenNames = cleanTokens(
        Array.isArray(parsed.tokenNames) && parsed.tokenNames.length > 0
          ? parsed.tokenNames
          : [parsed.tokenName],
      );
      const selectedToken =
        typeof parsed.selectedToken === "string" &&
        tokenNames.some(
          (t) => t.toLowerCase() === parsed.selectedToken?.toLowerCase(),
        )
          ? (tokenNames.find(
              (t) => t.toLowerCase() === parsed.selectedToken?.toLowerCase(),
            ) ?? tokenNames[0] ?? "")
          : (tokenNames[0] ?? "");
      return {
        name: typeof parsed.name === "string" ? parsed.name : "",
        tokenNames,
        selectedToken,
        number: typeof parsed.number === "string" ? parsed.number : "",
        whatsappNumber:
          typeof parsed.whatsappNumber === "string" ? parsed.whatsappNumber : "",
        accountId:
          typeof parsed.accountId === "string" ? parsed.accountId : null,
        accountToken:
          typeof parsed.accountToken === "string" ? parsed.accountToken : "",
      };
    }
  } catch {
    // Fresh profile below.
  }
  return {
    name: "",
    tokenNames: [],
    selectedToken: "",
    number: "",
    whatsappNumber: "",
    accountId: null,
    accountToken: "",
  };
}

function normalizeNumber(raw: string): string {
  let digits = raw.replace(/[^\d]/g, "");
  if (digits.startsWith("880")) digits = digits.slice(2);
  return digits;
}

function isBdMobile(raw: string): boolean {
  return /^01[3-9]\d{8}$/.test(normalizeNumber(raw));
}

function isAccountComplete(p: Profile): boolean {
  return (
    p.name.trim() !== "" &&
    p.tokenNames.length > 0 &&
    isBdMobile(p.number) &&
    p.accountId !== null &&
    p.accountToken !== ""
  );
}

function fmtCoins(n: number): string {
  return n.toLocaleString("en-US");
}

function fmtTaka(n: number): string {
  return n.toLocaleString("en-US", {
    minimumFractionDigits: Number.isInteger(n) ? 0 : 2,
    maximumFractionDigits: 2,
  });
}

function amountFor(coins: number): number {
  return Math.round(((coins * 10) / 1000) * 100) / 100;
}

const BN_DIGITS = ["০", "১", "২", "৩", "৪", "৫", "৬", "৭", "৮", "৯"];
function bnNum(value: string | number): string {
  return String(value).replace(/\d/g, (d) => BN_DIGITS[Number(d)] ?? d);
}

const BN_MONTHS = [
  "জানুয়ারি", "ফেব্রুয়ারি", "মার্চ", "এপ্রিল", "মে", "জুন",
  "জুলাই", "আগস্ট", "সেপ্টেম্বর", "অক্টোবর", "নভেম্বর", "ডিসেম্বর",
];
function bnDate(isoDate: string): string {
  const [y = 0, m = 1, d = 1] = isoDate.split("-").map(Number);
  const month = BN_MONTHS[m - 1] ?? "";
  return `${bnNum(d)} ${month} ${bnNum(y)}`;
}

/** Seconds until 8 PM today in Dhaka, or null once 8 PM has passed. */
function secondsToEightPmDhaka(): number | null {
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone: "Asia/Dhaka",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hourCycle: "h23",
  }).formatToParts(new Date());
  const get = (type: string) =>
    Number(parts.find((p) => p.type === type)?.value ?? "0");
  const nowSecs = get("hour") * 3600 + get("minute") * 60 + get("second");
  const target = 20 * 3600;
  return nowSecs < target ? target - nowSecs : null;
}

// Screenshots are stored as base64 inside the Firestore submission
// document (Firebase Storage needs a paid Blaze plan), and a Firestore
// document is at most 1 MiB — so the image is downscaled progressively
// until it fits. The preview always uses the largest version.
const MAX_STORED_BASE64 = 700_000;

async function prepareImage(file: File): Promise<PreparedImage> {
  const bitmap = await createImageBitmap(file);
  if (bitmap.width < 200 || bitmap.height < 200) {
    bitmap.close();
    throw new Error("image too small");
  }
  let best: PreparedImage | null = null;
  for (const [maxWidth, quality] of [
    [1080, 0.85],
    [720, 0.7],
    [480, 0.6],
  ] as const) {
    const scale = Math.min(1, maxWidth / bitmap.width);
    const width = Math.max(1, Math.round(bitmap.width * scale));
    const height = Math.max(1, Math.round(bitmap.height * scale));
    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error("canvas unavailable");
    ctx.drawImage(bitmap, 0, 0, width, height);
    const dataUrl = canvas.toDataURL("image/jpeg", quality);
    const dataBase64 = dataUrl.split(",")[1] ?? "";
    if (!dataBase64) throw new Error("encode failed");
    const prepared = { dataBase64, mimeType: "image/jpeg", previewUrl: dataUrl };
    if (!best) best = prepared;
    if (dataBase64.length <= MAX_STORED_BASE64) {
      bitmap.close();
      return prepared;
    }
    best = prepared;
  }
  bitmap.close();
  if (!best) throw new Error("encode failed");
  return best;
}

/** Clear Bengali message for every submission/save result code. */
function submitErrorMessage(code: string): string {
  switch (code) {
    case "closed":
      return "জমা বন্ধ আছে — রাত ১২টার পর আবার জমা দিতে পারবেন।";
    case "duplicate":
      return "এই স্ক্রিনশটটি ইতিমধ্যে জমা দেওয়া হয়েছে। একই স্ক্রিনশট আবার দিলে পেমেন্ট হবে না — নতুন History স্ক্রিনশট দিন।";
    case "image_too_large":
      return "স্ক্রিনশটটা অনেক বড় — ছবিটা ছোট করে (বা ক্রপ করে) আবার দিন।";
    case "too_many_attempts":
      return "অনেকবার চেষ্টা হয়েছে। কিছুক্ষণ পরে আবার চেষ্টা করুন।";
    case "bad_number":
      return "সঠিক ১১ ডিজিটের বিকাশ নম্বর দিন (01 দিয়ে শুরু)।";
    case "account_required":
      return "অ্যাকাউন্টটি যাচাই করা যায়নি। প্রোফাইল থেকে নাম, টোকেন ও বিকাশ নম্বর আবার সেভ করে তারপর আবার চেষ্টা করুন।";
    case "not_found":
      return "এই জমাটি আর নেই — হয়তো সরিয়ে ফেলা হয়েছে বা আগেই পেমেন্ট হয়ে গেছে। নতুন করে কয়েন ও স্ক্রিনশট জমা দিন।";
    case "save_failed":
      return "স্ক্রিনশটটি প্রসেস করা যায়নি। অন্য একটি বা ছোট স্ক্রিনশট দিয়ে আবার চেষ্টা করুন।";
    default:
      return "জমা দেওয়া যায়নি। ইন্টারনেট সংযোগ দেখে আবার চেষ্টা করুন।";
  }
}

function CountUp({
  value,
  duration = 1000,
  delay = 0,
  format,
}: {
  value: number;
  duration?: number;
  delay?: number;
  format: (n: number) => string;
}) {
  const [shown, setShown] = useState(0);
  useEffect(() => {
    let raf = 0;
    const start = performance.now() + delay;
    const tick = (now: number) => {
      const t = Math.min(1, Math.max(0, (now - start) / duration));
      const eased = 1 - Math.pow(1 - t, 3);
      setShown(value * eased);
      if (t < 1) raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [value, duration, delay]);
  return <span className="num">{format(shown)}</span>;
}

/** Bengali digits to English, so typing ৫ finds Salmon-5. */
function normalizeDigits(text: string): string {
  return text.replace(/[০-৯]/g, (d) => String("০১২৩৪৫৬৭৮৯".indexOf(d)));
}

/**
 * Token name suggestions from the verified directory. Typing just
 * the number ("5", "৬", "7") suggests the full name ("Salmon-5"),
 * so the user only taps instead of typing the whole name.
 */
function tokenSuggestions(names: string[], query: string): string[] {
  const q = normalizeDigits(query.trim()).toLowerCase();
  if (!q) return [];
  const digitsOnly = /^\d+$/.test(q);
  const scored: { name: string; score: number }[] = [];
  for (const name of names) {
    const lower = name.toLowerCase();
    if (lower === q) continue;
    const trailing = lower.match(/(\d+)$/)?.[1] ?? "";
    let score = -1;
    if (digitsOnly && trailing === q) score = 0;
    else if (digitsOnly && trailing.startsWith(q)) score = 1;
    else if (lower.startsWith(q)) score = 2;
    else if (lower.includes(q)) score = 3;
    if (score >= 0) scored.push({ name, score });
  }
  return scored
    .sort(
      (a, b) =>
        a.score - b.score ||
        a.name.localeCompare(b.name, undefined, { numeric: true }),
    )
    .slice(0, 6)
    .map((x) => x.name);
}

/**
 * Auto-fix a token name: someone who writes only "4" (or "৪",
 * "salmon 4") gets the full verified name "Salmon-4" automatically.
 */
function fixTokenName(name: string, directory: string[]): string {
  const raw = name.trim();
  if (!raw) return raw;
  const norm = normalizeDigits(raw).toLowerCase().replace(/[\s_]+/g, "-");
  const m = norm.match(/^(?:salmon-?)?(\d+)$/);
  if (!m) {
    const exact = directory.find((d) => d.toLowerCase() === raw.toLowerCase());
    return exact ?? raw;
  }
  const num = m[1].replace(/^0+(?=\d)/, "");
  const fromDirectory = directory.find((d) => {
    const t = d.toLowerCase().match(/(\d+)$/)?.[1];
    return t === num;
  });
  if (fromDirectory) return fromDirectory;
  return directory.some((d) => d.toLowerCase().startsWith("salmon"))
    ? `Salmon-${num}`
    : raw;
}

/** Token name input with tap-to-fill suggestions (number-only typing). */
function TokenNameField({
  id,
  value,
  onChange,
  onEnter,
  placeholder,
  className,
  names,
  autoFocus,
}: {
  id: string;
  value: string;
  onChange: (value: string) => void;
  onEnter?: () => void;
  placeholder: string;
  className: string;
  names: string[];
  autoFocus?: boolean;
}) {
  const [focused, setFocused] = useState(false);
  const suggestions = focused ? tokenSuggestions(names, value) : [];
  return (
    <span className="relative min-w-0 flex-1">
      <input
        id={id}
        name="tokenName"
        maxLength={60}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        onFocus={() => setFocused(true)}
        onBlur={() => window.setTimeout(() => setFocused(false), 150)}
        onKeyDown={(e) => {
          if (e.key === "Enter" && onEnter) onEnter();
        }}
        placeholder={placeholder}
        autoComplete="off"
        autoFocus={autoFocus}
        className={className}
      />
      {suggestions.length > 0 && (
        <span className="pop-in absolute inset-x-0 top-full z-30 mt-1.5 block overflow-hidden rounded-2xl border border-[var(--accent)]/50 bg-[#0b1233] shadow-[0_18px_44px_rgba(0,0,0,0.55)]">
          {suggestions.map((name) => (
            <button
              key={name}
              type="button"
              onMouseDown={(e) => {
                e.preventDefault();
                onChange(name);
                setFocused(false);
              }}
              className="flex w-full items-center gap-2 px-3.5 py-2.5 text-left font-bold transition hover:bg-[var(--accent)]/15"
            >
              <KeyRound className="h-4 w-4 shrink-0 text-[var(--accent)]" />
              {name}
              <span className="ml-auto text-xs font-semibold text-[var(--dim)]">
                ট্যাপ করুন
              </span>
            </button>
          ))}
        </span>
      )}
    </span>
  );
}

function AdminPanel({ onClose }: { onClose: () => void }) {
  const queryClient = useQueryClient();
  const [copied, setCopied] = useState<string>("");
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [confirmClearPaid, setConfirmClearPaid] = useState(false);
  const [confirmReset, setConfirmReset] = useState(false);
  const [zoom, setZoom] = useState<Submission | null>(null);
  const [downloadingId, setDownloadingId] = useState<string | null>(null);
  const [downloadedId, setDownloadedId] = useState<string | null>(null);
  const copyTimer = useRef<number | null>(null);
  const keypadRef = useRef<HTMLDivElement | null>(null);
  const [pin, setPin] = useState("");
  const [unlockedPin, setUnlockedPin] = useState<string | null>(null);
  const [pinError, setPinError] = useState("");
  const [shakeKey, setShakeKey] = useState(0);
  const [search, setSearch] = useState("");
  const [filter, setFilter] = useState<"all" | "pending" | "paid" | "today">(
    "all",
  );
  const [adminTab, setAdminTab] = useState<"submissions" | "tokens">(
    "submissions",
  );
  const [tokenSearch, setTokenSearch] = useState("");
  const [newTokenName, setNewTokenName] = useState("");
  const [bulkNames, setBulkNames] = useState("");
  const [showBulk, setShowBulk] = useState(false);
  const [directoryError, setDirectoryError] = useState("");
  const [confirmDeleteToken, setConfirmDeleteToken] = useState<string | null>(
    null,
  );

  const verifyPin = useMutation({
    mutationFn: (candidate: string) => verifyAdminPinFn(candidate),
    onSuccess: (result, candidate) => {
      if (result.ok) {
        setPinError("");
        setUnlockedPin(candidate);
      } else {
        setPin("");
        setShakeKey((k) => k + 1);
        setPinError(
          result.code === "locked"
            ? "অনেকবার ভুল পিন দেওয়া হয়েছে। ১৫ মিনিট পরে আবার চেষ্টা করুন।"
            : "ভুল পিন। আবার চেষ্টা করুন।",
        );
      }
    },
    onError: () => {
      setPin("");
      setShakeKey((k) => k + 1);
      setPinError("যাচাই করা যায়নি। আবার চেষ্টা করুন।");
    },
  });

  function pressDigit(digit: string) {
    if (verifyPin.isPending || unlockedPin !== null) return;
    setPinError("");
    const next = (pin + digit).slice(0, 6);
    setPin(next);
    if (next.length === 6) verifyPin.mutate(next);
  }

  function pressBackspace() {
    if (verifyPin.isPending) return;
    setPinError("");
    setPin((p) => p.slice(0, -1));
  }

  // Desktop keyboard support on the lock screen.
  useEffect(() => {
    if (unlockedPin !== null) return;
    const onKey = (e: KeyboardEvent) => {
      if (/^\d$/.test(e.key)) pressDigit(e.key);
      else if (e.key === "Backspace") pressBackspace();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  // When the lock screen opens, bring the PIN keypad into view so the
  // user never has to scroll to find it.
  useEffect(() => {
    keypadRef.current?.scrollIntoView({ behavior: "smooth", block: "center" });
  }, []);

  const list = useQuery({
    queryKey: ["submissions", unlockedPin],
    queryFn: () => api.listSubmissions({ pin: unlockedPin ?? "", limit: 500 }),
    enabled: unlockedPin !== null,
  });
  const submissions = useMemo(() => list.data?.submissions ?? [], [list.data]);
  const weekStart = list.data?.weekStart ?? "";
  const weekEnd = list.data?.weekEnd ?? "";
  const today = list.data?.today ?? "";

  const attemptsQuery = useQuery({
    queryKey: ["attempts", unlockedPin],
    queryFn: () => api.listAttempts({ pin: unlockedPin ?? "", limit: 50 }),
    enabled: unlockedPin !== null,
  });
  const flaggedAttempts = attemptsQuery.data?.attempts ?? [];

  // Admin-only verified token name directory (names only, never values).
  const directoryQuery = useQuery({
    queryKey: ["tokenDirectory", unlockedPin],
    queryFn: () => api.getTokenDirectory({ pin: unlockedPin ?? "" }),
    enabled: unlockedPin !== null,
  });
  const directoryNames = useMemo(
    () =>
      [...(directoryQuery.data?.names ?? [])].sort((a, b) =>
        a.localeCompare(b, undefined, { numeric: true }),
      ),
    [directoryQuery.data],
  );
  const saveDirectory = useMutation({
    mutationFn: (names: string[]) =>
      api.saveTokenDirectory({ pin: unlockedPin ?? "", names }),
    onSuccess: () => {
      setDirectoryError("");
      setNewTokenName("");
      setBulkNames("");
      setShowBulk(false);
      setConfirmDeleteToken(null);
      void queryClient.invalidateQueries({ queryKey: ["tokenDirectory"] });
    },
    onError: () =>
      setDirectoryError("সেভ করা যায়নি। ইন্টারনেট সংযোগ দেখে আবার চেষ্টা করুন।"),
  });
  const visibleDirectory = useMemo(() => {
    const q = normalizeDigits(tokenSearch.trim()).toLowerCase();
    if (!q) return directoryNames;
    // Typing just the number ("5", "৬") finds Salmon-5 first.
    const suggested = tokenSuggestions(directoryNames, q);
    const rest = directoryNames.filter(
      (n) =>
        !suggested.includes(n) && n.toLowerCase().includes(q),
    );
    return [...suggested, ...rest];
  }, [directoryNames, tokenSearch]);

  function addDirectoryName() {
    const name = newTokenName.trim();
    setDirectoryError("");
    if (!name) {
      setDirectoryError("টোকেনের নাম লিখুন।");
      return;
    }
    if (directoryNames.some((n) => n.toLowerCase() === name.toLowerCase())) {
      setDirectoryError("এই নামটি তালিকায় আগেই আছে।");
      return;
    }
    saveDirectory.mutate([...directoryNames, name]);
  }

  function addBulkNames() {
    setDirectoryError("");
    const incoming = bulkNames
      .split(/[\n,;]+/)
      .map((n) => n.trim())
      .filter(Boolean);
    if (incoming.length === 0) {
      setDirectoryError("নামগুলো লিখুন — প্রতি লাইনে একটি করে নাম।");
      return;
    }
    const merged = [...directoryNames];
    for (const name of incoming) {
      if (!merged.some((n) => n.toLowerCase() === name.toLowerCase())) {
        merged.push(name);
      }
    }
    saveDirectory.mutate(merged);
  }

  const refresh = () => {
    void queryClient.invalidateQueries({ queryKey: ["submissions"] });
    void queryClient.invalidateQueries({ queryKey: ["attempts"] });
  };

  const setStatus = useMutation({
    mutationFn: (args: { id: string; status: "pending" | "paid" }) =>
      api.setSubmissionStatus({ pin: unlockedPin ?? "", ...args }),
    onSuccess: refresh,
  });
  const remove = useMutation({
    mutationFn: (id: string) =>
      api.deleteSubmission({ pin: unlockedPin ?? "", id }),
    onSuccess: () => {
      setConfirmDeleteId(null);
      refresh();
    },
  });
  const clearPaid = useMutation({
    mutationFn: () => api.deletePaidSubmissions({ pin: unlockedPin ?? "" }),
    onSuccess: () => {
      setConfirmClearPaid(false);
      refresh();
    },
  });
  const resetWeek = useMutation({
    mutationFn: () => api.resetWeekData({ pin: unlockedPin ?? "" }),
    onSuccess: () => {
      setConfirmReset(false);
      refresh();
    },
  });

  const pending = submissions.filter((s) => s.status === "pending");
  const paid = submissions.filter((s) => s.status === "paid");
  const pendingTotal = pending.reduce((sum, s) => sum + s.amountTaka, 0);
  const paidTotal = paid.reduce((sum, s) => sum + s.amountTaka, 0);
  const totalCoins = submissions.reduce((sum, s) => sum + s.coins, 0);

  const visible = useMemo(() => {
    const q = search.trim().toLowerCase();
    return submissions.filter((s) => {
      if (filter === "pending" && s.status !== "pending") return false;
      if (filter === "paid" && s.status !== "paid") return false;
      if (filter === "today" && s.entryDate !== today) return false;
      if (!q) return true;
      return [s.userName, s.tokenName, s.payoutNumber, s.whatsappNumber]
        .join(" ")
        .toLowerCase()
        .includes(q);
    });
  }, [submissions, search, filter, today]);

  const groups = useMemo(() => {
    const map = new Map<string, Submission[]>();
    for (const s of visible) {
      const key = s.entryDate || "—";
      const arr = map.get(key) ?? [];
      arr.push(s);
      map.set(key, arr);
    }
    return [...map.entries()].sort((a, b) => b[0].localeCompare(a[0]));
  }, [visible]);

  async function copyText(key: string, text: string) {
    try {
      await navigator.clipboard.writeText(text);
    } catch {
      const ta = document.createElement("textarea");
      ta.value = text;
      document.body.appendChild(ta);
      ta.select();
      document.execCommand("copy");
      ta.remove();
    }
    setCopied(key);
    if (copyTimer.current !== null) window.clearTimeout(copyTimer.current);
    copyTimer.current = window.setTimeout(() => setCopied(""), 2200);
  }

  /**
   * One click downloads the user's screenshot as a file named after
   * their token (or name) and the entry date. Fetches the stored
   * image first so the browser saves it instead of just opening it;
   * if that fails, the image opens in a new tab as a fallback.
   */
  async function downloadScreenshot(s: Submission) {
    if (!s.screenshotUrl || downloadingId === s.id) return;
    setDownloadingId(s.id);
    try {
      const res = await fetch(s.screenshotUrl);
      if (!res.ok) throw new Error("download failed");
      const blob = await res.blob();
      const ext = blob.type.includes("png") ? "png" : "jpg";
      const who =
        (s.tokenName || s.userName)
          .replace(/[^\p{L}\p{N}]+/gu, "-")
          .replace(/^-+|-+$/g, "") || "user";
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `screenshot-${who}-${s.entryDate || s.id}.${ext}`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 4000);
      setDownloadedId(s.id);
      window.setTimeout(() => setDownloadedId(null), 2600);
    } catch {
      window.open(s.screenshotUrl, "_blank", "noreferrer");
    } finally {
      setDownloadingId(null);
    }
  }

  /**
   * Sheet-ready rows for the permanent daily record, in the owner's
   * column order: date, name, token name, bKash number, coins, then
   * amount, WhatsApp, screenshot link and status. Paste straight into
   * the Google Sheet — the screenshot link opens the image.
   */
  function copyForSheet(key: string, rows: Submission[]) {
    const header = [
      "তারিখ",
      "নাম",
      "টোকেন নেম",
      "বিকাশ নম্বর",
      "প্রাপ্য কয়েন",
      "প্রাপ্য অ্যামাউন্ট (টাকা)",
      "হোয়াটসঅ্যাপ নম্বর",
      "স্ক্রিনশট লিংক",
      "অবস্থা",
    ].join("\t");
    const sorted = [...rows].sort(
      (a, b) => a.entryDate.localeCompare(b.entryDate) || a.createdAt.localeCompare(b.createdAt),
    );
    const lines = sorted.map((s) =>
      [
        s.entryDate,
        s.userName,
        s.tokenName,
        s.payoutNumber,
        s.coins,
        s.amountTaka,
        s.whatsappNumber,
        s.screenshotUrl ?? "",
        s.status === "paid" ? "Paid" : "Pending",
      ].join("\t"),
    );
    void copyText(key, [header, ...lines].join("\n"));
  }

  if (unlockedPin === null) {
    return (
      <div className="bg-scene bg-grid fixed inset-0 z-50 overflow-y-auto">
        <div className="relative mx-auto flex min-h-full w-full max-w-md flex-col justify-center px-4 pb-16 pt-4">
          <div key={shakeKey} className={`panel enter-in p-6 ${shakeKey ? "shake" : ""}`}>
            <div className="flex items-start justify-between">
              <span className="flex h-16 w-16 items-center justify-center rounded-full bg-[var(--accent)]/15 shadow-[0_0_36px_rgba(56,189,248,0.35)]">
                <Lock className="h-8 w-8 text-[var(--accent)]" />
              </span>
              <button
                type="button"
                onClick={onClose}
                aria-label="বন্ধ করুন"
                className="flex h-11 w-11 items-center justify-center rounded-full border border-[var(--border)]"
              >
                <X className="h-5 w-5" />
              </button>
            </div>
            <h2 className="mt-4 text-2xl font-bold">অ্যাডমিন লক</h2>
            <p className="mt-1 text-sm text-[var(--dim)]">
              ৬ ডিজিটের পিন দিন, লক খুলে যাবে।
            </p>

            <div
              className="mt-6 flex items-center justify-center gap-3"
              aria-label={`পিনের ${bnNum(pin.length)}টি ডিজিট দেওয়া হয়েছে`}
            >
              {[0, 1, 2, 3, 4, 5].map((i) => (
                <span
                  key={i}
                  className={`h-4 w-4 rounded-full border-2 transition-all duration-150 ${
                    i < pin.length
                      ? "scale-110 border-[var(--accent)] bg-[var(--accent)] shadow-[0_0_14px_rgba(56,189,248,0.8)]"
                      : "border-[var(--border)] bg-transparent"
                  }`}
                />
              ))}
            </div>

            {pinError && (
              <p className="mt-4 rounded-xl border border-[var(--danger)]/50 bg-[var(--danger)]/10 px-4 py-3 text-center font-semibold text-rose-200">
                {pinError}
              </p>
            )}
            {verifyPin.isPending && (
              <p className="mt-4 flex items-center justify-center gap-2 font-semibold text-[var(--dim)]">
                <Loader2 className="h-5 w-5 animate-spin" /> লক খুলছে…
              </p>
            )}

            <div ref={keypadRef} className="mx-auto mt-6 grid max-w-[280px] grid-cols-3 gap-3">
              {["1", "2", "3", "4", "5", "6", "7", "8", "9"].map((d) => (
                <button
                  key={d}
                  type="button"
                  onClick={() => pressDigit(d)}
                  aria-label={`ডিজিট ${d}`}
                  className="num flex h-16 items-center justify-center rounded-full border border-[var(--border)] bg-black/25 text-2xl font-bold transition active:scale-95 active:border-[var(--accent)] active:bg-[var(--accent)]/20"
                >
                  {d}
                </button>
              ))}
              <span aria-hidden="true" />
              <button
                type="button"
                onClick={() => pressDigit("0")}
                aria-label="ডিজিট 0"
                className="num flex h-16 items-center justify-center rounded-full border border-[var(--border)] bg-black/25 text-2xl font-bold transition active:scale-95 active:border-[var(--accent)] active:bg-[var(--accent)]/20"
              >
                0
              </button>
              <button
                type="button"
                onClick={pressBackspace}
                aria-label="শেষ ডিজিট মুছুন"
                className="flex h-16 items-center justify-center rounded-full border border-[var(--border)] bg-black/25 transition active:scale-95"
              >
                <Delete className="h-6 w-6" />
              </button>
            </div>
          </div>
        </div>
      </div>
    );
  }

  const filterChips: { key: typeof filter; label: string; count: number }[] = [
    { key: "all", label: "সব", count: submissions.length },
    { key: "today", label: "আজ", count: submissions.filter((s) => s.entryDate === today).length },
    { key: "pending", label: "পেমেন্ট বাকি", count: pending.length },
    { key: "paid", label: "পেইড", count: paid.length },
  ];

  return (
    <div className="bg-scene bg-grid fixed inset-0 z-50 overflow-y-auto">
      <div className="relative mx-auto w-full max-w-5xl px-4 pb-16 pt-4">
        <div className="flex items-center justify-between gap-3 py-5">
          <div>
            <h2 className="flex items-center gap-2 text-2xl font-bold">
              <ShieldCheck className="h-7 w-7 text-[var(--accent)]" />
              অ্যাডমিন প্যানেল
            </h2>
            <p className="mt-0.5 flex flex-wrap items-center gap-1.5 text-sm text-[var(--dim)]">
              <CalendarDays className="h-4 w-4" />
              {weekStart && weekEnd
                ? `এই সপ্তাহ: ${bnDate(weekStart)} — ${bnDate(weekEnd)}`
                : "এই সপ্তাহের সাবমিশন"}
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="বন্ধ করুন"
            className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full border border-[var(--border)] bg-[var(--surface)]"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        <div
          className="mb-4 grid grid-cols-2 gap-2 rounded-3xl border border-[var(--border)] bg-[var(--surface)]/80 p-2"
          role="tablist"
          aria-label="অ্যাডমিন প্যানেলের অংশ"
        >
          <button
            type="button"
            role="tab"
            aria-selected={adminTab === "submissions"}
            onClick={() => setAdminTab("submissions")}
            className={`flex items-center justify-center gap-2 rounded-2xl px-4 py-3 font-bold transition ${
              adminTab === "submissions"
                ? "bg-[var(--accent)] text-[var(--on-accent)] shadow-[0_10px_26px_rgba(56,189,248,0.35)]"
                : "text-[var(--dim)]"
            }`}
          >
            <Wallet className="h-5 w-5" />
            জমা ও পেমেন্ট
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={adminTab === "tokens"}
            onClick={() => setAdminTab("tokens")}
            className={`num flex items-center justify-center gap-2 rounded-2xl px-4 py-3 font-bold transition ${
              adminTab === "tokens"
                ? "bg-[var(--accent)] text-[var(--on-accent)] shadow-[0_10px_26px_rgba(56,189,248,0.35)]"
                : "text-[var(--dim)]"
            }`}
          >
            <Layers className="h-5 w-5" />
            টোকেন তালিকা ({bnNum(directoryNames.length)})
          </button>
        </div>

        {adminTab === "tokens" ? (
          <section aria-label="টোকেন তালিকা" className="pop-in">
            <div className="panel p-4 sm:p-5">
              <h3 className="flex items-center gap-2 text-lg font-bold">
                <KeyRound className="h-5 w-5 text-[var(--accent)]" />
                ভেরিফাই করা টোকেনের নাম
                <span className="num ml-auto rounded-full bg-[var(--accent)]/15 px-3 py-1 text-sm font-bold text-[var(--accent)]">
                  মোট {bnNum(directoryNames.length)}টি
                </span>
              </h3>
              <p className="mt-1 text-sm text-[var(--dim)]">
                এই তালিকা শুধু অ্যাডমিন প্যানেলেই থাকে — ইউজাররা দেখতে পায় না।
                এখানে শুধু টোকেনের নাম থাকে, টোকেনের মান থাকে না।
              </p>

              <label className="relative mt-4 block">
                <span className="sr-only">টোকেনের নাম খুঁজুন</span>
                <Search className="pointer-events-none absolute left-3.5 top-1/2 h-5 w-5 -translate-y-1/2 text-[var(--dim)]" />
                <input
                  type="search"
                  value={tokenSearch}
                  onChange={(e) => setTokenSearch(e.target.value)}
                  placeholder="শুধু সংখ্যা লিখলেই হবে — যেমন ৫ লিখলে Salmon-5"
                  aria-label="টোকেনের নাম খুঁজুন"
                  className="field pl-11"
                />
              </label>

              {directoryQuery.isLoading ? (
                <p className="mt-4 flex items-center justify-center gap-2 py-6 font-semibold text-[var(--dim)]">
                  <Loader2 className="h-5 w-5 animate-spin" /> তালিকা লোড হচ্ছে…
                </p>
              ) : visibleDirectory.length === 0 ? (
                <p className="mt-4 rounded-2xl border border-dashed border-[var(--border)] p-5 text-center font-semibold text-[var(--dim)]">
                  {directoryNames.length === 0
                    ? "তালিকায় এখনো কোনো টোকেনের নাম নেই — নিচে যোগ করুন।"
                    : "এই নামে কোনো টোকেন পাওয়া যায়নি।"}
                </p>
              ) : (
                <ul className="mt-4 grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
                  {visibleDirectory.map((name, i) => (
                    <li
                      key={name}
                      className="pop-in flex items-center gap-2.5 rounded-2xl border border-[var(--border)] bg-black/25 px-3.5 py-3"
                      style={{ animationDelay: `${Math.min(i, 12) * 40}ms` }}
                    >
                      <span className="num flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-[var(--accent)]/15 text-sm font-bold text-[var(--accent)]">
                        {bnNum(directoryNames.indexOf(name) + 1)}
                      </span>
                      <span className="min-w-0 flex-1 truncate font-bold" title={name}>
                        {name}
                      </span>
                      <button
                        type="button"
                        onClick={() => void copyText(`dir-${name}`, name)}
                        aria-label={`${name} কপি করুন`}
                        className={`flex shrink-0 items-center gap-1 rounded-full px-2.5 py-1.5 text-xs font-bold transition ${
                          copied === `dir-${name}`
                            ? "bg-[var(--wa)] text-white"
                            : "bg-white/10"
                        }`}
                      >
                        {copied === `dir-${name}` ? (
                          <Check className="h-3.5 w-3.5" />
                        ) : (
                          <Copy className="h-3.5 w-3.5" />
                        )}
                        {copied === `dir-${name}` ? "কপি হয়েছে" : "কপি"}
                      </button>
                      {confirmDeleteToken === name ? (
                        <button
                          type="button"
                          disabled={saveDirectory.isPending}
                          onClick={() =>
                            saveDirectory.mutate(
                              directoryNames.filter((n) => n !== name),
                            )
                          }
                          className="shrink-0 rounded-full bg-[var(--danger)] px-2.5 py-1.5 text-xs font-bold text-white"
                        >
                          নিশ্চিত?
                        </button>
                      ) : (
                        <button
                          type="button"
                          onClick={() => setConfirmDeleteToken(name)}
                          aria-label={`${name} তালিকা থেকে বাদ দিন`}
                          className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full border border-[var(--border)] text-[var(--dim)] transition hover:text-rose-300"
                        >
                          <Trash2 className="h-4 w-4" />
                        </button>
                      )}
                    </li>
                  ))}
                </ul>
              )}

              <div className="mt-5 border-t border-[var(--border)] pt-4">
                <label
                  htmlFor="directory-new-name"
                  className="flex items-center gap-1.5 text-sm font-bold text-[var(--dim)]"
                >
                  <Plus className="h-4 w-4 text-[var(--accent)]" />
                  নতুন টোকেনের নাম যোগ করুন
                </label>
                <div className="mt-2 flex gap-2">
                  <input
                    id="directory-new-name"
                    maxLength={60}
                    value={newTokenName}
                    onChange={(e) => setNewTokenName(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter") addDirectoryName();
                    }}
                    placeholder="টোকেনের নাম"
                    autoComplete="off"
                    className="field min-w-0 flex-1"
                  />
                  <button
                    type="button"
                    onClick={addDirectoryName}
                    disabled={saveDirectory.isPending}
                    className="flex shrink-0 items-center gap-1.5 rounded-2xl bg-[var(--accent)] px-4 font-bold text-[var(--on-accent)] transition disabled:opacity-60"
                  >
                    {saveDirectory.isPending ? (
                      <Loader2 className="h-5 w-5 animate-spin" />
                    ) : (
                      <Plus className="h-5 w-5" />
                    )}
                    যোগ করুন
                  </button>
                </div>
                <button
                  type="button"
                  onClick={() => setShowBulk((v) => !v)}
                  className="mt-3 text-sm font-bold text-[var(--accent)] underline-offset-2 hover:underline"
                >
                  {showBulk ? "একসাথে অনেক নাম যোগ করা বন্ধ করুন" : "একসাথে অনেক নাম যোগ করুন"}
                </button>
                {showBulk && (
                  <div className="pop-in mt-2">
                    <textarea
                      value={bulkNames}
                      onChange={(e) => setBulkNames(e.target.value)}
                      placeholder={"প্রতি লাইনে একটি করে টোকেনের নাম লিখুন\nযেমন:\nSalmon\nSalmon-1\nSalmon-2"}
                      aria-label="একসাথে অনেক টোকেনের নাম"
                      rows={6}
                      className="field w-full resize-y"
                    />
                    <button
                      type="button"
                      onClick={addBulkNames}
                      disabled={saveDirectory.isPending}
                      className="mt-2 flex w-full items-center justify-center gap-2 rounded-2xl bg-[var(--accent)] px-4 py-3 font-bold text-[var(--on-accent)] transition disabled:opacity-60"
                    >
                      <Layers className="h-5 w-5" />
                      সব নাম তালিকায় যোগ করুন
                    </button>
                  </div>
                )}
                {directoryError && (
                  <p className="pop-in mt-3 rounded-xl border border-[var(--danger)]/50 bg-[var(--danger)]/10 px-4 py-3 font-semibold text-rose-200">
                    {directoryError}
                  </p>
                )}
              </div>
            </div>
          </section>
        ) : (
          <>
        <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
          <div className="panel p-4">
            <p className="flex items-center gap-1.5 text-xs font-bold text-[var(--dim)]">
              <Users className="h-4 w-4 text-[var(--cyan)]" /> এই সপ্তাহে জমা
            </p>
            <p className="num mt-1 text-2xl font-bold">{submissions.length}টি</p>
            <p className="num text-xs text-[var(--dim)]">
              মোট {fmtCoins(totalCoins)} কয়েন
            </p>
          </div>
          <div className="panel p-4">
            <p className="flex items-center gap-1.5 text-xs font-bold text-[var(--dim)]">
              <Clock3 className="h-4 w-4 text-[var(--gold)]" /> পেমেন্ট বাকি
            </p>
            <p className="num mt-1 text-2xl font-bold">{pending.length}টি</p>
            <p className="num accent-text text-xs font-bold">
              মোট দিতে হবে ৳{fmtTaka(pendingTotal)}
            </p>
          </div>
          <div className="panel p-4">
            <p className="flex items-center gap-1.5 text-xs font-bold text-[var(--dim)]">
              <BadgeCheck className="h-4 w-4 text-[var(--wa)]" /> পেমেন্ট সম্পন্ন
            </p>
            <p className="num mt-1 text-2xl font-bold">{paid.length}টি</p>
            <p className="num text-xs text-[var(--dim)]">
              মোট দেওয়া ৳{fmtTaka(paidTotal)}
            </p>
          </div>
          <div className="panel p-4">
            <p className="flex items-center gap-1.5 text-xs font-bold text-[var(--dim)]">
              <RotateCcw className="h-4 w-4 text-[var(--accent-2)]" /> সাপ্তাহিক রিসেট
            </p>
            <p className="mt-1 text-base font-bold leading-snug">
              শনিবার নতুন সপ্তাহ
            </p>
            <p className="text-xs text-[var(--dim)]">
              আগের সপ্তাহের সব ডাটা মুছে যাবে
            </p>
          </div>
        </div>

        <div className="panel mt-4 p-4">
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => copyForSheet("sheet-all", submissions)}
              disabled={submissions.length === 0}
              className="flex items-center gap-2 rounded-full bg-[var(--accent)] px-4 py-2.5 text-sm font-bold text-[var(--on-accent)] disabled:opacity-40"
            >
              {copied === "sheet-all" ? (
                <Check className="h-4 w-4" />
              ) : (
                <Copy className="h-4 w-4" />
              )}
              {copied === "sheet-all"
                ? "কপি হয়েছে — শিটে পেস্ট করুন"
                : "পুরো সপ্তাহ শিটের জন্য কপি করুন"}
            </button>
            {paid.length > 0 &&
              (confirmClearPaid ? (
                <button
                  type="button"
                  onClick={() => clearPaid.mutate()}
                  disabled={clearPaid.isPending}
                  className="flex items-center gap-2 rounded-full bg-[var(--danger)] px-4 py-2.5 text-sm font-bold text-white"
                >
                  <Trash2 className="h-4 w-4" />
                  নিশ্চিত? {paid.length}টি ডিলিট হবে
                </button>
              ) : (
                <button
                  type="button"
                  onClick={() => setConfirmClearPaid(true)}
                  className="flex items-center gap-2 rounded-full border border-[var(--border)] px-4 py-2.5 text-sm font-semibold"
                >
                  <Trash2 className="h-4 w-4" />
                  পেইডগুলো ডিলিট করুন
                </button>
              ))}
            {submissions.length > 0 &&
              (confirmReset ? (
                <button
                  type="button"
                  onClick={() => resetWeek.mutate()}
                  disabled={resetWeek.isPending}
                  className="flex items-center gap-2 rounded-full bg-[var(--danger)] px-4 py-2.5 text-sm font-bold text-white"
                >
                  <RotateCcw className="h-4 w-4" />
                  নিশ্চিত? সব ডাটা মুছে যাবে
                </button>
              ) : (
                <button
                  type="button"
                  onClick={() => setConfirmReset(true)}
                  className="flex items-center gap-2 rounded-full border border-[var(--danger)]/50 px-4 py-2.5 text-sm font-semibold text-rose-200"
                >
                  <RotateCcw className="h-4 w-4" />
                  এখনই রিসেট করুন
                </button>
              ))}
          </div>
          <p className="mt-2.5 text-xs leading-relaxed text-[var(--dim)]">
            প্রতিদিনের ডাটা গুগল শিটে রাখতে প্রতিটি দিনের পাশের “শিটে নিন”
            বাটনে কপি করে শিটে পেস্ট করুন। কলাম হবে: তারিখ · নাম · টোকেন নেম ·
            বিকাশ নম্বর · প্রাপ্য কয়েন · প্রাপ্য অ্যামাউন্ট · হোয়াটসঅ্যাপ নম্বর ·
            স্ক্রিনশট লিংক। স্ক্রিনশট লিংকে ক্লিক করলেই ছবিটা খুলবে। প্যানেলে
            শুধু এই সপ্তাহের ডাটা থাকে — শনিবার নতুন সপ্তাহ শুরু হলে আগের
            সপ্তাহের সব ডাটা নিজে থেকে মুছে যাবে।
          </p>
        </div>

        {/* Reserved Gemini API setup place — not needed for now. */}
        <div className="panel mt-4 flex flex-wrap items-center gap-3 p-4">
          <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full bg-[var(--accent-2)]/20">
            <Sparkles className="h-5 w-5 text-[#b7a6ff]" />
          </span>
          <div className="min-w-0 flex-1">
            <p className="font-bold">Gemini API সেটআপ</p>
            <p className="text-sm text-[var(--dim)]">
              এই জায়গাটা ভবিষ্যতের জন্য রাখা আছে। আপাতত দরকার নেই — এখন
              কয়েন ম্যানুয়ালি লেখা হয়, স্ক্রিনশট প্রমাণ হিসেবে সেভ থাকে।
            </p>
          </div>
          <span className="rounded-full border border-[var(--border)] px-3 py-1.5 text-xs font-bold text-[var(--dim)]">
            পরে সেটআপ হবে
          </span>
        </div>

        <div className="mt-5 flex flex-col gap-3 sm:flex-row sm:items-center">
          <label className="relative flex-1">
            <span className="sr-only">নাম, টোকেন নেম বা নম্বর দিয়ে খুঁজুন</span>
            <Search className="pointer-events-none absolute left-3.5 top-1/2 h-5 w-5 -translate-y-1/2 text-[var(--dim)]" />
            <input
              type="search"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="নাম, টোকেন নেম বা নম্বর দিয়ে খুঁজুন"
              aria-label="নাম, টোকেন নেম বা নম্বর দিয়ে খুঁজুন"
              className="field pl-11"
            />
          </label>
          <div className="flex flex-wrap gap-2">
            {filterChips.map((chip) => (
              <button
                key={chip.key}
                type="button"
                onClick={() => setFilter(chip.key)}
                aria-pressed={filter === chip.key}
                className={`num rounded-full px-3.5 py-2 text-sm font-bold transition ${
                  filter === chip.key
                    ? "bg-[var(--accent)] text-[var(--on-accent)]"
                    : "border border-[var(--border)] bg-[var(--surface)] text-[var(--dim)]"
                }`}
              >
                {chip.label} ({chip.count})
              </button>
            ))}
          </div>
        </div>

        {flaggedAttempts.length > 0 && (
          <section aria-label="সন্দেহজনক চেষ্টা" className="mt-6">
            <h3 className="flex items-center gap-2 text-base font-bold text-rose-300">
              <AlertTriangle className="h-5 w-5" />
              সন্দেহজনক চেষ্টা ({flaggedAttempts.length})
            </h3>
            <ul className="mt-2 space-y-2">
              {flaggedAttempts.slice(0, 15).map((a) => (
                <li
                  key={a.id}
                  className="rounded-xl border border-[var(--danger)]/40 bg-[var(--danger)]/10 px-3.5 py-2.5 text-sm"
                >
                  <span className="font-bold text-rose-200">
                    {a.result === "duplicate"
                      ? "ডুপ্লিকেট জমা"
                      : a.result === "old_screenshot"
                        ? "পুরনো স্ক্রিনশট"
                        : a.result === "suspicious"
                          ? "এডিট করা মনে হচ্ছে"
                          : a.result === "verification_failed"
                            ? "যাচাই ব্যর্থ"
                            : a.result === "too_many_attempts"
                              ? "অনেকবার ভুল চেষ্টা"
                              : a.result === "ok_flagged"
                                ? "একই কয়েন সংখ্যা অন্য ইউজারেরও"
                                : a.result}
                  </span>
                  <span className="num text-[var(--dim)]">
                    {a.tokenName ? ` · টোকেন: ${a.tokenName}` : ""}
                    {a.payoutNumber ? ` · ${a.payoutNumber}` : ""}
                    {a.coins ? ` · ${fmtCoins(a.coins)} কয়েন` : ""}
                    {a.entryDate ? ` · ${a.entryDate}` : ""}
                    {` · ${new Date(a.createdAt).toLocaleString("en-GB", {
                      timeZone: "Asia/Dhaka",
                    })}`}
                  </span>
                </li>
              ))}
            </ul>
          </section>
        )}

        {list.isPending ? (
          <p className="flex items-center gap-2 py-14 text-[var(--dim)]">
            <Loader2 className="h-5 w-5 animate-spin" /> লোড হচ্ছে…
          </p>
        ) : list.isError ? (
          <p className="py-14 text-center font-semibold text-rose-200">
            তালিকা লোড করা যায়নি। প্যানেল বন্ধ করে আবার খুলুন।
          </p>
        ) : submissions.length === 0 ? (
          <div className="panel mt-8 p-10 text-center">
            <Camera className="mx-auto h-10 w-10 text-[var(--dim)]" />
            <p className="mt-3 text-lg font-bold">এই সপ্তাহে এখনো কেউ জমা দেয়নি</p>
            <p className="mt-1 text-sm text-[var(--dim)]">
              কেউ কয়েন ও স্ক্রিনশট জমা দিলেই এখানে তারিখ অনুযায়ী সাজানো দেখা যাবে।
            </p>
          </div>
        ) : visible.length === 0 ? (
          <p className="py-14 text-center text-[var(--dim)]">
            এই খোঁজে কিছু পাওয়া যায়নি।
          </p>
        ) : (
          groups.map(([date, rows]) => {
            const dayCoins = rows.reduce((sum, s) => sum + s.coins, 0);
            const dayAmount = rows.reduce((sum, s) => sum + s.amountTaka, 0);
            const dayRows = submissions.filter((s) => s.entryDate === date);
            return (
              <section key={date} className="mt-8">
                <div className="mb-3 flex flex-wrap items-center gap-2">
                  <h3 className="text-lg font-bold">
                    {date === "—" ? "তারিখ নেই" : bnDate(date)}
                    {date === today && (
                      <span className="ml-2 rounded-full bg-[var(--accent)] px-2.5 py-0.5 align-middle text-xs font-bold text-[var(--on-accent)]">
                        আজ
                      </span>
                    )}
                  </h3>
                  <span className="num text-sm text-[var(--dim)]">
                    {rows.length}টি · {fmtCoins(dayCoins)} কয়েন · ৳
                    {fmtTaka(dayAmount)}
                  </span>
                  <button
                    type="button"
                    onClick={() => copyForSheet(`sheet-${date}`, dayRows)}
                    aria-label={`${date === "—" ? "তারিখ ছাড়া" : bnDate(date)}-এর ডাটা শিটের জন্য কপি করুন`}
                    className="ml-auto flex items-center gap-1.5 rounded-full border border-[var(--accent)]/60 bg-[var(--accent)]/10 px-3.5 py-2 text-sm font-bold text-[var(--accent)]"
                  >
                    {copied === `sheet-${date}` ? (
                      <Check className="h-4 w-4" />
                    ) : (
                      <Copy className="h-4 w-4" />
                    )}
                    {copied === `sheet-${date}` ? "কপি হয়েছে" : "শিটে নিন"}
                  </button>
                </div>
                <div className="grid gap-3 xl:grid-cols-2">
                  {rows.map((s) => {
                    const tokenCopied = copied === `token-${s.id}`;
                    const numberCopied = copied === `num-${s.id}`;
                    const downloading = downloadingId === s.id;
                    const downloaded = downloadedId === s.id;
                    return (
                    <article
                      key={s.id}
                      className={`panel p-4 sm:p-5 ${s.status === "paid" ? "opacity-70" : ""}`}
                    >
                      <div className="flex items-start justify-between gap-3">
                        <div className="flex min-w-0 items-center gap-3">
                          <span
                            aria-hidden="true"
                            className="flex h-12 w-12 shrink-0 items-center justify-center rounded-2xl bg-gradient-to-br from-[var(--accent-2)] to-[var(--cyan)] text-xl font-bold text-white shadow-[0_10px_24px_rgba(124,92,255,0.4)]"
                          >
                            {(s.userName.trim()[0] ?? "?").toUpperCase()}
                          </span>
                          <div className="min-w-0">
                            <p className="truncate text-lg font-bold leading-tight">
                              {s.userName}
                            </p>
                            <span
                              className={`mt-1 inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 text-xs font-bold ${
                                s.status === "paid"
                                  ? "bg-[var(--wa)]/20 text-emerald-300"
                                  : "bg-[var(--gold)]/20 text-amber-200"
                              }`}
                            >
                              {s.status === "paid" ? (
                                <BadgeCheck className="h-3.5 w-3.5" />
                              ) : (
                                <Clock3 className="h-3.5 w-3.5" />
                              )}
                              {s.status === "paid" ? "পেমেন্ট সম্পন্ন" : "পেমেন্ট বাকি"}
                            </span>
                          </div>
                        </div>
                        <div className="shrink-0 text-right">
                          <p className="num accent-text text-2xl font-bold leading-tight">
                            ৳{fmtTaka(s.amountTaka)}
                          </p>
                          <p className="num flex items-center justify-end gap-1 text-sm text-[var(--dim)]">
                            <Coins className="h-4 w-4 text-[var(--gold)]" />
                            {fmtCoins(s.coins)} কয়েন
                          </p>
                        </div>
                      </div>

                      {s.flag && (
                        <p className="mt-3 flex items-center gap-1.5 rounded-xl bg-[var(--danger)]/12 px-3 py-2 text-sm font-bold text-rose-200">
                          <AlertTriangle className="h-4 w-4 shrink-0" />
                          আজ একই কয়েন সংখ্যা অন্য ইউজারও জমা দিয়েছে —
                          স্ক্রিনশট মিলিয়ে পেমেন্ট করুন
                        </p>
                      )}

                      {/* One click each: token copies, bKash copies,
                          screenshot downloads. */}
                      <div className="mt-4 grid gap-2.5 sm:grid-cols-2">
                        <button
                          type="button"
                          disabled={!s.tokenName}
                          onClick={() =>
                            void copyText(`token-${s.id}`, s.tokenName)
                          }
                          aria-label={
                            s.tokenName
                              ? `${s.userName}-এর টোকেন নেম ${s.tokenName} কপি করুন`
                              : `${s.userName}-এর টোকেন নেম নেই`
                          }
                          className={`flex w-full items-center gap-3 rounded-2xl border p-3 text-left transition active:scale-[0.98] disabled:opacity-50 ${
                            tokenCopied
                              ? "border-[var(--wa)] bg-[var(--wa)]/15 shadow-[0_0_22px_rgba(34,197,94,0.3)]"
                              : "border-[var(--accent-2)]/45 bg-[var(--accent-2)]/10 hover:border-[var(--accent-2)]"
                          }`}
                        >
                          <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-[var(--accent-2)]/25">
                            <KeyRound className="h-5 w-5 text-[#c4b5fd]" />
                          </span>
                          <span className="min-w-0 flex-1">
                            <span className="block text-xs font-bold text-[var(--dim)]">
                              টোকেন নেম · ক্লিক করলেই কপি
                            </span>
                            <span
                              className="block truncate text-base font-bold"
                              title={s.tokenName}
                            >
                              {s.tokenName || "—"}
                            </span>
                          </span>
                          <span
                            className={`flex shrink-0 items-center gap-1 rounded-full px-2.5 py-1.5 text-xs font-bold ${
                              tokenCopied
                                ? "bg-[var(--wa)] text-white"
                                : "bg-white/10 text-[var(--text)]"
                            }`}
                          >
                            {tokenCopied ? (
                              <Check className="h-3.5 w-3.5" />
                            ) : (
                              <Copy className="h-3.5 w-3.5" />
                            )}
                            {tokenCopied ? "কপি হয়েছে" : "কপি"}
                          </span>
                        </button>

                        <button
                          type="button"
                          onClick={() =>
                            void copyText(`num-${s.id}`, s.payoutNumber)
                          }
                          aria-label={`${s.userName}-এর বিকাশ নম্বর ${s.payoutNumber} কপি করুন`}
                          className={`flex w-full items-center gap-3 rounded-2xl border p-3 text-left transition active:scale-[0.98] ${
                            numberCopied
                              ? "border-[var(--wa)] bg-[var(--wa)]/15 shadow-[0_0_22px_rgba(34,197,94,0.3)]"
                              : "border-pink-400/45 bg-pink-500/10 hover:border-pink-300"
                          }`}
                        >
                          <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-pink-500/25">
                            <Wallet className="h-5 w-5 text-pink-200" />
                          </span>
                          <span className="min-w-0 flex-1">
                            <span className="block text-xs font-bold text-[var(--dim)]">
                              বিকাশ নম্বর · ক্লিক করলেই কপি
                            </span>
                            <span className="num block truncate text-base font-bold tracking-wide">
                              {s.payoutNumber}
                            </span>
                          </span>
                          <span
                            className={`flex shrink-0 items-center gap-1 rounded-full px-2.5 py-1.5 text-xs font-bold ${
                              numberCopied
                                ? "bg-[var(--wa)] text-white"
                                : "bg-white/10 text-[var(--text)]"
                            }`}
                          >
                            {numberCopied ? (
                              <Check className="h-3.5 w-3.5" />
                            ) : (
                              <Copy className="h-3.5 w-3.5" />
                            )}
                            {numberCopied ? "কপি হয়েছে" : "কপি"}
                          </span>
                        </button>

                        {s.screenshotUrl ? (
                          <button
                            type="button"
                            onClick={() => void downloadScreenshot(s)}
                            disabled={downloading}
                            aria-label={`${s.userName}-এর স্ক্রিনশট ডাউনলোড করুন`}
                            className={`flex w-full items-center gap-3 rounded-2xl border p-3 text-left transition active:scale-[0.98] sm:col-span-2 ${
                              downloaded
                                ? "border-[var(--wa)] bg-[var(--wa)]/15 shadow-[0_0_22px_rgba(34,197,94,0.3)]"
                                : "border-[var(--cyan)]/45 bg-[var(--cyan)]/10 hover:border-[var(--cyan)]"
                            }`}
                          >
                            <img
                              src={s.screenshotUrl}
                              alt=""
                              className="h-14 w-10 shrink-0 rounded-lg border border-white/20 object-cover object-top"
                            />
                            <span className="min-w-0 flex-1">
                              <span className="block text-xs font-bold text-[var(--dim)]">
                                স্ক্রিনশট · ক্লিক করলেই ডাউনলোড
                              </span>
                              <span className="block truncate text-base font-bold">
                                {downloading
                                  ? "ডাউনলোড হচ্ছে…"
                                  : downloaded
                                    ? "ডাউনলোড হয়েছে"
                                    : "স্ক্রিনশট ডাউনলোড করুন"}
                              </span>
                            </span>
                            <span
                              className={`flex shrink-0 items-center gap-1 rounded-full px-2.5 py-1.5 text-xs font-bold ${
                                downloaded
                                  ? "bg-[var(--wa)] text-white"
                                  : "bg-[var(--cyan)] text-[#04222b]"
                              }`}
                            >
                              {downloading ? (
                                <Loader2 className="h-3.5 w-3.5 animate-spin" />
                              ) : downloaded ? (
                                <Check className="h-3.5 w-3.5" />
                              ) : (
                                <Download className="h-3.5 w-3.5" />
                              )}
                              {downloaded ? "হয়েছে" : "ডাউনলোড"}
                            </span>
                          </button>
                        ) : (
                          <div className="flex w-full items-center gap-3 rounded-2xl border border-[var(--border)] p-3 opacity-60 sm:col-span-2">
                            <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-white/5">
                              <Camera className="h-5 w-5 text-[var(--dim)]" />
                            </span>
                            <span className="text-sm font-bold text-[var(--dim)]">
                              স্ক্রিনশট নেই
                            </span>
                          </div>
                        )}
                      </div>

                      <div className="num mt-3 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-[var(--dim)]">
                        {s.whatsappNumber && (
                          <span className="flex items-center gap-1.5">
                            <MessageCircle className="h-4 w-4 text-[var(--wa)]" />
                            হোয়াটসঅ্যাপ: {s.whatsappNumber}
                          </span>
                        )}
                        <span>
                          জমা:{" "}
                          {new Date(s.createdAt).toLocaleString("en-GB", {
                            timeZone: "Asia/Dhaka",
                          })}
                          {s.platform ? ` · ${s.platform}` : ""}
                          {s.entryDatetime ? ` · ${s.entryDatetime}` : ""}
                        </span>
                      </div>

                      <div className="mt-3 flex flex-wrap gap-2">
                        <button
                          type="button"
                          onClick={() =>
                            setStatus.mutate({
                              id: s.id,
                              status: s.status === "paid" ? "pending" : "paid",
                            })
                          }
                          className={`flex items-center gap-1.5 rounded-full px-3.5 py-2 text-sm font-bold ${
                            s.status === "paid"
                              ? "border border-[var(--border)]"
                              : "bg-[var(--wa)] text-white"
                          }`}
                        >
                          <BadgeCheck className="h-4 w-4" />
                          {s.status === "paid"
                            ? "বাকি হিসেবে রাখুন"
                            : "পেমেন্ট সম্পন্ন"}
                        </button>
                        {s.screenshotUrl && (
                          <button
                            type="button"
                            onClick={() => setZoom(s)}
                            aria-label={`${s.userName}-এর স্ক্রিনশট বড় করে দেখুন`}
                            className="flex items-center gap-1.5 rounded-full border border-[var(--border)] px-3.5 py-2 text-sm font-bold text-[var(--cyan)]"
                          >
                            <Eye className="h-4 w-4" />
                            বড় করে দেখুন
                          </button>
                        )}
                        {confirmDeleteId === s.id ? (
                          <button
                            type="button"
                            onClick={() => remove.mutate(s.id)}
                            disabled={remove.isPending}
                            className="flex items-center gap-1.5 rounded-full bg-[var(--danger)] px-3.5 py-2 text-sm font-bold text-white"
                          >
                            <Trash2 className="h-4 w-4" /> নিশ্চিত ডিলিট?
                          </button>
                        ) : (
                          <button
                            type="button"
                            onClick={() => setConfirmDeleteId(s.id)}
                            aria-label={`${s.userName}-এর সাবমিশন ডিলিট করুন`}
                            className="flex items-center gap-1.5 rounded-full border border-[var(--border)] px-3.5 py-2 text-sm font-semibold text-[var(--dim)]"
                          >
                            <Trash2 className="h-4 w-4" /> ডিলিট
                          </button>
                        )}
                      </div>
                    </article>
                    );
                  })}
                </div>
              </section>
            );
          })
        )}

          </>
        )}

        {zoom?.screenshotUrl && (
          <div className="fixed inset-0 z-[60] flex flex-col items-center justify-center gap-3 bg-black/90 p-4 pb-4">
            <img
              src={zoom.screenshotUrl}
              alt={`${zoom.userName}-এর জমা দেওয়া স্ক্রিনশট বড় আকারে`}
              className="min-h-0 max-w-full flex-1 rounded-xl object-contain"
            />
            <div className="flex shrink-0 flex-wrap justify-center gap-2">
              <button
                type="button"
                onClick={() => void downloadScreenshot(zoom)}
                disabled={downloadingId === zoom.id}
                aria-label={`${zoom.userName}-এর স্ক্রিনশট ডাউনলোড করুন`}
                className="flex items-center gap-2 rounded-full bg-[var(--cyan)] px-5 py-3 font-bold text-[#04222b]"
              >
                {downloadingId === zoom.id ? (
                  <Loader2 className="h-5 w-5 animate-spin" />
                ) : downloadedId === zoom.id ? (
                  <Check className="h-5 w-5" />
                ) : (
                  <Download className="h-5 w-5" />
                )}
                {downloadedId === zoom.id
                  ? "ডাউনলোড হয়েছে"
                  : "স্ক্রিনশট ডাউনলোড করুন"}
              </button>
              <button
                type="button"
                onClick={() => setZoom(null)}
                aria-label="স্ক্রিনশট বন্ধ করুন"
                className="flex items-center gap-2 rounded-full border border-white/40 px-5 py-3 font-bold text-white"
              >
                <X className="h-5 w-5" /> বন্ধ করুন
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

/** Dhaka clock time for the public board, e.g. "11:30 AM". */
function dhakaTime(iso: string): string {
  const t = Date.parse(iso);
  if (!Number.isFinite(t)) return "—";
  return new Intl.DateTimeFormat("en-US", {
    timeZone: "Asia/Dhaka",
    hour: "numeric",
    minute: "2-digit",
    hour12: true,
  }).format(new Date(t));
}

/**
 * Public live payment board — visible to every visitor on opening the
 * app, no account needed. Updates live (onSnapshot) when the admin
 * marks a payment done. PRIVACY: only Token Name, coins, Taka, time
 * and status are shown — never a bKash/WhatsApp number, screenshot,
 * or real name.
 */
function LivePaymentBoard() {
  const [rows, setRows] = useState<api.PublicBoardEntry[]>([]);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    if (!FIREBASE_CONFIGURED) return;
    let unsub: (() => void) | null = null;
    let alive = true;
    // Anonymous sign-in first: the published Firestore rules allow
    // submission reads only to signed-in devices.
    ensureAuth()
      .then(() => {
        if (!alive) return;
        unsub = api.subscribePublicBoard(
          (next) => {
            setRows(next);
            setFailed(false);
          },
          () => {
            if (alive) setFailed(true);
          },
        );
      })
      .catch(() => {
        if (alive) setFailed(true);
      });
    return () => {
      alive = false;
      unsub?.();
    };
  }, []);

  const paidCount = useMemo(
    () => rows.filter((r) => r.status === "paid").length,
    [rows],
  );
  const pendingCount = rows.length - paidCount;

  return (
    <section aria-label="লাইভ পেমেন্ট" className="mt-10 lg:mt-16">
      <div className="flex flex-wrap items-center gap-2">
        <h2 className="text-lg font-bold">লাইভ পেমেন্ট</h2>
        <span className="num flex items-center gap-1.5 rounded-full border border-[var(--wa)]/40 bg-[var(--wa)]/10 px-2.5 py-1 text-xs font-bold text-emerald-300">
          <span className="h-2 w-2 animate-pulse rounded-full bg-[var(--wa)]" />
          লাইভ
        </span>
        {rows.length > 0 && (
          <span className="num ml-auto flex items-center gap-2 text-sm font-bold text-[var(--dim)]">
            <span className="text-emerald-300">{bnNum(paidCount)}টি সম্পন্ন</span>
            <span>·</span>
            <span className="text-amber-300">{bnNum(pendingCount)}টি পেন্ডিং</span>
          </span>
        )}
      </div>

      {failed ? (
        <p className="mt-3 rounded-2xl border border-[var(--border)] bg-[var(--surface)]/80 p-4 text-center font-semibold text-[var(--dim)]">
          লাইভ বোর্ড লোড হয়নি — একটু পরে আবার দেখুন
        </p>
      ) : rows.length === 0 ? (
        <div className="mt-3 rounded-2xl border border-dashed border-[var(--border)] bg-[var(--surface)]/60 p-5 text-center sm:p-6">
          <p className="font-bold">আজকে এখনো কোনো জমা নেই</p>
          <p className="mt-1 text-sm text-[var(--dim)]">
            প্রথম জমাটি এলে এখানে লাইভ দেখা যাবে — কার পেমেন্ট সম্পন্ন হয়েছে, কারটা পেন্ডিং আছে
          </p>
        </div>
      ) : (
        <ul className="mt-3 grid gap-2 sm:grid-cols-2">
          {rows.map((row) => (
            <li
              key={row.id}
              className="pop-in rounded-2xl border border-[var(--border)] bg-[var(--surface)]/80 p-3.5"
            >
              <div className="flex items-center justify-between gap-2">
                <span className="min-w-0 truncate font-bold">
                  {row.tokenName || "—"}
                </span>
                {row.status === "paid" ? (
                  <span className="num flex shrink-0 items-center gap-1 rounded-full bg-[var(--wa)]/15 px-2.5 py-1 text-xs font-bold text-emerald-300">
                    <BadgeCheck className="h-3.5 w-3.5" />
                    সম্পন্ন
                  </span>
                ) : (
                  <span className="num flex shrink-0 items-center gap-1 rounded-full bg-amber-400/15 px-2.5 py-1 text-xs font-bold text-amber-300">
                    <Clock3 className="h-3.5 w-3.5" />
                    পেন্ডিং
                  </span>
                )}
              </div>
              <p className="num mt-1.5 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-sm font-semibold text-[var(--dim)]">
                <span className="flex items-center gap-1">
                  <Coins className="h-4 w-4 text-[var(--gold)]" />
                  {fmtCoins(row.coins)} কয়েন
                </span>
                <span className="accent-text font-bold">
                  ৳{fmtTaka(row.amountTaka)}
                </span>
                <span className="ml-auto flex items-center gap-1">
                  <Clock3 className="h-3.5 w-3.5" />
                  {dhakaTime(row.createdAt)}
                </span>
              </p>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

export function App() {
  const [profile, setProfile] = useState<Profile>(loadProfile);
  const [hasAccount, setHasAccount] = useState<boolean>(() =>
    isAccountComplete(loadProfile()),
  );
  const [editingAccount, setEditingAccount] = useState(false);
  const [draft, setDraft] = useState(() => {
    const p = loadProfile();
    return {
      name: p.name,
      tokens: p.tokenNames.length > 0 ? [...p.tokenNames] : [""],
      number: p.number,
      whatsappNumber: p.whatsappNumber,
    };
  });
  const [accountError, setAccountError] = useState("");
  const [stage, setStage] = useState<Stage>("entry");
  /**
   * Guideline without any popup: the guide tracks the user step by
   * step, highlights the next option with a glowing ring and speaks
   * only the important friendly lines automatically. The mic button
   * at the top turns the voice on/off.
   */
  const [guideOn, setGuideOn] = useState<boolean>(() => {
    try {
      return localStorage.getItem("get-payment-guide-on") !== "0";
    } catch {
      return true;
    }
  });
  const [guideTarget, setGuideTarget] = useState<string | null>("coins");
  const [guideLabel, setGuideLabel] = useState<string>("ধাপ ১: কয়েন লিখুন");
  const [guideRect, setGuideRect] = useState<{
    top: number; left: number; width: number; height: number;
  } | null>(null);
  const guideAudioRef = useRef<HTMLAudioElement | null>(null);
  const guideCacheRef = useRef<Map<string, HTMLAudioElement>>(new Map());
  // Preload every guide clip at page open so the voice starts
  // instantly with the guideline, with no loading delay.
  useEffect(() => {
    for (const src of [
      "/guide/guide-token.mp3",
      "/guide/guide-token.mp3",
        "/guide/guide-coins.mp3",
      "/guide/guide-screenshot.mp3",
      "/guide/guide-match.mp3",
      "/guide/guide-submit.mp3",
      "/guide/guide-another.mp3",
      "/guide/guide-send.mp3",
    ]) {
      const a = new Audio(src);
      a.preload = "auto";
      a.load();
      guideCacheRef.current.set(src, a);
    }
  }, []);
  const guidePlayedRef = useRef<Set<string>>(new Set());
  /** Line waiting for the browser to allow sound (first tap unlocks). */
  const guidePendingRef = useRef<{ key: string; src: string } | null>(null);
  /** Token whose match-check the user has confirmed by tapping submit. */
  const [tokenChosen, setTokenChosen] = useState<boolean>(false);
  const [coinsSettled, setCoinsSettled] = useState<boolean>(false);
  const [wizardStep, setWizardStep] = useState<"token" | "coins" | "screenshot">("coins");
  const [coinsText, setCoinsText] = useState("");
  const [image, setImage] = useState<PreparedImage | null>(null);
  /** Replacement screenshot picked on the result card — saved only when
   *  the user taps Send Payment Request (with the duplicate check). */
  const [cardImage, setCardImage] = useState<PreparedImage | null>(null);
  const cardFileInputRef = useRef<HTMLInputElement>(null);
  const [submissionId, setSubmissionId] = useState<string | null>(null);
  const [savedAmount, setSavedAmount] = useState(0);
  /** Tokens already submitted today, waiting for one combined request. */
  const [batch, setBatch] = useState<BatchEntry[]>(() =>
    loadBatch(loadProfile().accountId),
  );
  const [addingToken, setAddingToken] = useState(false);
  /** Verified token names for number-only suggestions. */
  const [directoryNames, setDirectoryNames] = useState<string[]>([]);
  useEffect(() => {
    if (!FIREBASE_CONFIGURED) return;
    let alive = true;
    ensureAuth()
      .then(() => api.listTokenNames())
      .then(({ names }) => {
        if (alive) setDirectoryNames(names);
      })
      .catch(() => {
        // Suggestions are a comfort feature; typing still works.
      });
    return () => {
      alive = false;
    };
  }, []);
  // Auto-fix saved token names like "4" -> "Salmon-4" once the
  // verified directory is known.
  useEffect(() => {
    if (directoryNames.length === 0) return;
    setProfile((p) => {
      const fixed = cleanTokens(p.tokenNames.map((t) => fixTokenName(t, directoryNames)));
      const selected = fixTokenName(p.selectedToken, directoryNames);
      if (
        fixed.join("|") === p.tokenNames.join("|") &&
        selected === p.selectedToken
      ) {
        return p;
      }
      return { ...p, tokenNames: fixed, selectedToken: selected };
    });
    setBatch((prev) =>
      prev.map((e) => ({ ...e, tokenName: fixTokenName(e.tokenName, directoryNames) })),
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [directoryNames]);
  const [newTokenText, setNewTokenText] = useState("");
  const [savingToken, setSavingToken] = useState(false);
  const [formError, setFormError] = useState("");
  /** Notice shown when stale (removed/paid) batch entries are pruned. */
  const [batchNotice, setBatchNotice] = useState("");
  const [dragOver, setDragOver] = useState(false);
  const [adminOpen, setAdminOpen] = useState(false);
  const [sending, setSending] = useState(false);
  const [secondsLeft, setSecondsLeft] = useState<number | null>(() =>
    secondsToEightPmDhaka(),
  );
  const [windowState, setWindowState] = useState(() => submitWindow(new Date()));
  const fileInputRef = useRef<HTMLInputElement>(null);
  const holdTimerRef = useRef<number | null>(null);
  const [holdingLogo, setHoldingLogo] = useState(false);
  const sendInFlightRef = useRef(false);

  const coins = Number(coinsText.replace(/[^\d]/g, "")) || 0;
  const liveAmount = amountFor(coins);
  const multiToken = profile.tokenNames.length > 1;
  const selectedToken =
    profile.tokenNames.find(
      (t) => t.toLowerCase() === profile.selectedToken.toLowerCase(),
    ) ??
    profile.tokenNames[0] ??
    "";
  const { coins: batchCoins, amountTaka: batchAmount } = batchTotals(batch);
  /** Tokens with no submission in today's combined request yet. */
  const remainingTokens = profile.tokenNames.filter(
    (t) => !batch.some((e) => e.tokenName.toLowerCase() === t.toLowerCase()),
  );
  const submittedFor = (token: string) =>
    batch.filter((e) => e.tokenName.toLowerCase() === token.toLowerCase());

  useEffect(() => {
    try {
      localStorage.setItem(PROFILE_KEY, JSON.stringify(profile));
    } catch {
      // Storage may be unavailable; the form still works.
    }
  }, [profile]);

  useEffect(() => {
    try {
      if (batch.length > 0) {
        localStorage.setItem(
          BATCH_KEY,
          JSON.stringify({
            date: todayDhaka(),
            accountId: profile.accountId,
            entries: batch,
          }),
        );
      } else {
        localStorage.removeItem(BATCH_KEY);
      }
    } catch {
      // Storage may be unavailable; the in-memory total still works.
    }
  }, [batch, profile.accountId]);

  /**
   * Apply a stale-batch prune: drop removed/paid/not-owned entries
   * from state and localStorage at once, tell the user in Bengali,
   * and return the partition. Totals everywhere derive from the
   * remaining batch, so pruned entries stop counting immediately.
   */
  function applyBatchPrune(entries: BatchEntry[], validIds: string[]) {
    const partition = partitionBatchByValidity(entries, validIds);
    if (partition.pruned.length > 0) {
      setBatch(partition.kept);
      persistBatch(profile.accountId, partition.kept);
      setBatchNotice(
        prunedBatchNotice(partition.pruned, partition.kept.length),
      );
      if (
        submissionId &&
        partition.pruned.some((e) => e.id === submissionId)
      ) {
        setCardImage(null);
        setSubmissionId(
          partition.kept[partition.kept.length - 1]?.id ?? null,
        );
      }
    }
    return partition;
  }

  /** No valid entry left: clear the stuck card/batch so the user
   *  lands back on the entry form and can submit again, instead of
   *  being trapped on a card whose Send can never succeed. */
  function clearStuckCard(pruned: BatchEntry[]) {
    setBatch([]);
    persistBatch(profile.accountId, []);
    setSubmissionId(null);
    setSavedAmount(0);
    setCardImage(null);
    setImage(null);
    setCoinsText("");
    setTokenChosen(false);
    setWizardStep(profile.tokenNames.length > 1 ? "token" : "coins");
    setBatchNotice("");
    setStage("entry");
    setFormError(prunedBatchNotice(pruned, 0));
  }

  // Prune stale batch entries once on load (at most today's batch,
  // capped at 20 tokens, so this is a handful of document reads).
  // If the check cannot run, Send still prunes before WhatsApp.
  const batchRef = useRef(batch);
  batchRef.current = batch;
  const pruneOnLoadRef = useRef<string | null>(null);
  useEffect(() => {
    if (!FIREBASE_CONFIGURED || !hasAccount || !profile.accountId) return;
    if (pruneOnLoadRef.current === profile.accountId) return;
    const entries = batchRef.current;
    if (entries.length === 0) return;
    pruneOnLoadRef.current = profile.accountId;
    let cancelled = false;
    void (async () => {
      try {
        const verified = await api.verifySubmissionsForSend({
          accountId: profile.accountId ?? "",
          accountToken: profile.accountToken,
          submissionIds: entries.map((e) => e.id),
        });
        if (cancelled || !verified.ok || verified.prunedIds.length === 0) {
          return;
        }
        // Only apply if the batch has not changed meanwhile; a
        // changed batch is pruned again at Send time.
        const currentIds = batchRef.current.map((e) => e.id).join("|");
        if (currentIds !== entries.map((e) => e.id).join("|")) return;
        applyBatchPrune(entries, verified.validIds);
      } catch {
        // Offline or unverifiable: keep the batch; Send re-checks.
      }
    })();
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [hasAccount, profile.accountId, profile.accountToken]);

  // On open, pull the saved account from the database so the registered
  // name / token / numbers come from the account record.
  const accountSyncedRef = useRef(false);
  useEffect(() => {
    if (accountSyncedRef.current) return;
    accountSyncedRef.current = true;
    const initial = loadProfile();
    if (!initial.accountId || !initial.accountToken) return;
    let cancelled = false;
    void (async () => {
      try {
        const { account } = await api.getAccount({
          accountId: initial.accountId ?? "",
          accountToken: initial.accountToken,
        });
        if (cancelled || !account) return;
        const tokenNames =
          account.tokenNames.length > 0
            ? account.tokenNames
            : cleanTokens([account.tokenName]);
        const next: Profile = {
          name: account.name,
          tokenNames,
          selectedToken:
            tokenNames.find(
              (t) => t.toLowerCase() === initial.selectedToken.toLowerCase(),
            ) ??
            tokenNames[0] ??
            "",
          number: account.payoutNumber,
          whatsappNumber: account.whatsappNumber,
          accountId: account.id,
          accountToken: initial.accountToken,
        };
        setProfile(next);
        setDraft({
          name: next.name,
          tokens: next.tokenNames.length > 0 ? [...next.tokenNames] : [""],
          number: next.number,
          whatsappNumber: next.whatsappNumber,
        });
        if (isAccountComplete(next)) setHasAccount(true);
      } catch {
        // On-device profile still works if the account fetch fails.
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    const timer = window.setInterval(
      () => setSecondsLeft(secondsToEightPmDhaka()),
      30_000,
    );
    return () => window.clearInterval(timer);
  }, []);

  // Submission window clock — ticks every second so the last-hour
  // countdown stays live and the form closes right at 3 PM Dhaka.
  useEffect(() => {
    const timer = window.setInterval(
      () => setWindowState(submitWindow(new Date())),
      1000,
    );
    return () => window.clearInterval(timer);
  }, []);

  const saveAccount = useMutation({
    mutationFn: () =>
      api.saveAccount({
        accountId: profile.accountId ?? undefined,
        accountToken: profile.accountToken || undefined,
        name: draft.name.trim(),
        tokenNames: cleanTokens(draft.tokens.map((t) => fixTokenName(t, directoryNames))),
        payoutNumber: normalizeNumber(draft.number),
        whatsappNumber: normalizeNumber(draft.whatsappNumber),
      }),
    onSuccess: (result) => {
      if (result.ok && result.account) {
        const account = result.account;
        setProfile((p) => ({
          name: account.name,
          tokenNames: account.tokenNames,
          selectedToken:
            account.tokenNames.find(
              (t) => t.toLowerCase() === p.selectedToken.toLowerCase(),
            ) ??
            account.tokenNames[0] ??
            "",
          number: account.payoutNumber,
          whatsappNumber: account.whatsappNumber,
          accountId: account.id,
          accountToken: result.accountToken || p.accountToken,
        }));
        setHasAccount(true);
        setEditingAccount(false);
        setAccountError("");
      } else if (result.code === "unauthorized") {
        setProfile((p) => ({ ...p, accountId: null, accountToken: "" }));
        setAccountError("আবার সেভ করুন।");
      } else if (result.code === "bad_token") {
        setAccountError("কমপক্ষে একটি টোকেন নেম লিখুন।");
      } else if (result.code === "bad_whatsapp") {
        setAccountError("সঠিক ১১ ডিজিটের হোয়াটসঅ্যাপ নম্বর দিন (01 দিয়ে শুরু)।");
      } else {
        setAccountError("সঠিক ১১ ডিজিটের বিকাশ নম্বর দিন (01 দিয়ে শুরু)।");
      }
    },
    onError: () =>
      setAccountError("সেভ করা যায়নি। ইন্টারনেট সংযোগ দেখে আবার চেষ্টা করুন।"),
  });

  function handleAccountSave() {
    setAccountError("");
    if (!draft.name.trim()) {
      setAccountError("আপনার নাম লিখুন।");
      return;
    }
    const filledTokens = draft.tokens.map((t) => t.trim()).filter(Boolean);
    if (filledTokens.length === 0) {
      setAccountError("কমপক্ষে একটি টোকেন নেম লিখুন।");
      return;
    }
    if (cleanTokens(filledTokens).length !== filledTokens.length) {
      setAccountError("একই টোকেন দুইবার দেওয়া হয়েছে — প্রতিটি টোকেন একবারই লিখুন।");
      return;
    }
    if (!isBdMobile(draft.number)) {
      setAccountError("সঠিক ১১ ডিজিটের বিকাশ নম্বর দিন (01 দিয়ে শুরু)।");
      return;
    }
    saveAccount.mutate();
  }

  function openAccountEdit() {
    setDraft({
      name: profile.name,
      tokens: profile.tokenNames.length > 0 ? [...profile.tokenNames] : [""],
      number: profile.number,
      whatsappNumber: profile.whatsappNumber,
    });
    setAccountError("");
    setEditingAccount(true);
  }

  const submit = useMutation({
    mutationFn: () => {
      if (!image || !profile.accountId) throw new Error("not ready");
      return api.submitRequest({
        accountId: profile.accountId,
        accountToken: profile.accountToken,
        tokenName: selectedToken,
        coins,
        payoutNumber: normalizeNumber(profile.number),
        image: { dataBase64: image.dataBase64, mimeType: image.mimeType },
      });
    },
  });

  const updateDetails = useMutation({
    mutationFn: (args: {
      id: string;
      tokenName: string;
      replacement?: PreparedImage | null;
    }) => {
      if (!profile.accountId) throw new Error("not ready");
      return api.updateSubmissionDetails({
        accountId: profile.accountId,
        accountToken: profile.accountToken,
        submissionId: args.id,
        tokenName: args.tokenName,
        payoutNumber: normalizeNumber(profile.number),
        image: args.replacement
          ? {
              dataBase64: args.replacement.dataBase64,
              mimeType: args.replacement.mimeType,
            }
          : undefined,
      });
    },
  });

  /** Add one more token to the account, then select it for submission. */
  async function handleAddToken() {
    const name = fixTokenName(newTokenText, directoryNames);
    setFormError("");
    if (!name) {
      setFormError("নতুন টোকেনের নাম লিখুন।");
      return;
    }
    if (
      profile.tokenNames.some((t) => t.toLowerCase() === name.toLowerCase())
    ) {
      setFormError("এই টোকেনটি আগেই আপনার অ্যাকাউন্টে আছে।");
      return;
    }
    if (!profile.accountId) {
      setFormError("আগে অ্যাকাউন্ট তৈরি করুন।");
      return;
    }
    setSavingToken(true);
    try {
      const result = await api.saveAccount({
        accountId: profile.accountId,
        accountToken: profile.accountToken,
        name: profile.name,
        tokenNames: [...profile.tokenNames, name],
        payoutNumber: normalizeNumber(profile.number),
        whatsappNumber: normalizeNumber(profile.whatsappNumber),
      });
      if (result.ok && result.account) {
        setProfile((p) => ({
          ...p,
          tokenNames: result.account?.tokenNames ?? [...p.tokenNames, name],
          selectedToken: name,
        }));
        setNewTokenText("");
        setAddingToken(false);
      } else {
        setFormError("টোকেন যোগ করা যায়নি। আবার চেষ্টা করুন।");
      }
    } catch {
      setFormError("টোকেন যোগ করা যায়নি। ইন্টারনেট সংযোগ দেখে আবার চেষ্টা করুন।");
    } finally {
      setSavingToken(false);
    }
  }

  /** Back to the entry form for the next token, keeping today's total. */
  function submitAnotherToken(openAddForm = false) {
    setTokenChosen(false);
    setWizardStep(profile.tokenNames.length > 1 ? "token" : "coins");
    setStage("entry");
    setCoinsText("");
    setImage(null);
    setCardImage(null);
    setSubmissionId(null);
    setSavedAmount(0);
    setFormError("");
    const next = remainingTokens[0];
    if (next) {
      setProfile((p) => ({ ...p, selectedToken: next }));
      setAddingToken(false);
    } else {
      setAddingToken(openAddForm);
    }
  }

  /** Screenshot picked on the result card — same re-processing as the
   *  entry screen (downscale/compress, same size limit). It is only a
   *  pending replacement until Send Payment Request saves it. */
  async function handleCardFile(file: File | undefined) {
    if (!file) return;
    setFormError("");
    if (!file.type.startsWith("image/")) {
      setFormError("শুধু ছবি (স্ক্রিনশট) আপলোড করা যাবে।");
      return;
    }
    try {
      const prepared = await prepareImage(file);
      if (prepared.dataBase64.length > MAX_STORED_BASE64) {
        setFormError("স্ক্রিনশটটা অনেক বড় — ছবিটা ছোট করে (বা ক্রপ করে) আবার দিন।");
        return;
      }
      setCardImage(prepared);
    } catch {
      setFormError("এই ছবিটি খোলা যায়নি। JPG বা PNG স্ক্রিনশট দিয়ে আবার চেষ্টা করুন।");
    }
  }

  function onCardFileChange(event: ChangeEvent<HTMLInputElement>) {
    void handleCardFile(event.target.files?.[0]);
    event.target.value = "";
  }

  function whatsappUrl(entries: BatchEntry[] = batch): string {
    const lines = [
      "আসসালামু আলাইকুম 🌙",
      "*💰 পেমেন্ট রিকোয়েস্ট*",
      `👤 নাম: *${profile.name.trim()}*`,
    ];
    if (entries.length > 1) {
      // Every token's coins listed separately, then one combined total.
      lines.push(`🎟️ টোকেনসমূহ (${bnNum(entries.length)}টি):`);
      for (const e of entries) {
        lines.push(
          `• *${e.tokenName}* — ${fmtCoins(e.coins)} কয়েন — ${fmtTaka(e.amountTaka)} টাকা`,
        );
      }
      lines.push(
        `🪙 মোট কয়েন: *${fmtCoins(entries.reduce((sum, e) => sum + e.coins, 0))}*`,
        `💵 মোট প্রাপ্য অ্যামাউন্ট: *${fmtTaka(Math.round(entries.reduce((sum, e) => sum + e.amountTaka, 0) * 100) / 100)} টাকা*`,
      );
    } else {
      const only = entries[0];
      lines.push(
        `🎟️ টোকেন নেম: *${only?.tokenName ?? selectedToken}*`,
        `🪙 কয়েনের সংখ্যা: *${fmtCoins(only?.coins ?? coins)}*`,
        `💵 প্রাপ্য অ্যামাউন্ট: *${fmtTaka(only?.amountTaka ?? (savedAmount || liveAmount))} টাকা*`,
      );
    }
    lines.push("📱 বিকাশ নম্বর:", normalizeNumber(profile.number));
    return `https://wa.me/${ADMIN_WHATSAPP}?text=${encodeURIComponent(lines.join("\n"))}`;
  }

  async function handleFile(file: File | undefined) {
    if (!file) return;
    setFormError("");
    if (!file.type.startsWith("image/")) {
      setFormError("শুধু ছবি (স্ক্রিনশট) আপলোড করা যাবে।");
      return;
    }
    try {
      setImage(await prepareImage(file));
    } catch {
      setFormError("এই ছবিটি খোলা যায়নি। JPG বা PNG স্ক্রিনশট দিয়ে আবার চেষ্টা করুন।");
    }
  }

  function onFileChange(event: ChangeEvent<HTMLInputElement>) {
    void handleFile(event.target.files?.[0]);
    event.target.value = "";
  }

  function onDrop(event: DragEvent) {
    event.preventDefault();
    setDragOver(false);
    void handleFile(event.dataTransfer.files?.[0]);
  }


  function playGuideLine(key: string, src: string, force = false) {
    if (!guideOn) return;
    if (!force && guidePlayedRef.current.has(key)) return;
    guidePlayedRef.current.add(key);
    try {
      guideAudioRef.current?.pause();
      const audio = guideCacheRef.current.get(src) ?? new Audio(src);
      audio.volume = 1;
      audio.muted = false;
      try { audio.currentTime = 0; } catch { /* not loaded yet */ }
      guideAudioRef.current = audio;
      void audio.play().catch(() => {
        // Browser blocked sound until the user taps somewhere.
        // Keep the line pending — the next tap plays it, so the
        // voice is always heard.
        guidePlayedRef.current.delete(key);
        guidePendingRef.current = { key, src };
      });
    } catch {
      guidePendingRef.current = { key, src };
    }
  }

  // Any tap or keypress unlocks sound and plays any pending line,
  // so the guideline voice is always heard.
  useEffect(() => {
    const unlock = () => {
      // Unlock every guide clip inside this user gesture.
      for (const src of [
        "/guide/guide-coins.mp3",
        "/guide/guide-screenshot.mp3",
        "/guide/guide-match.mp3",
        "/guide/guide-submit.mp3",
        "/guide/guide-another.mp3",
        "/guide/guide-send.mp3",
      ]) {
        try {
          const a = new Audio(src);
          a.muted = true;
          a.preload = "auto";
          void a.play().then(() => {
            a.pause();
            a.currentTime = 0;
          }).catch(() => {});
        } catch {
          // Ignore; pending retry below still applies.
        }
      }
      const pending = guidePendingRef.current;
      if (pending && guideOn) {
        guidePendingRef.current = null;
        playGuideLine(pending.key, pending.src, true);
      }
    };
    window.addEventListener("pointerdown", unlock);
    window.addEventListener("keydown", unlock);
    window.addEventListener("touchstart", unlock, { passive: true });
    return () => {
      window.removeEventListener("pointerdown", unlock);
      window.removeEventListener("keydown", unlock);
      window.removeEventListener("touchstart", unlock);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [guideOn]);

  function toggleGuide() {
    setGuideOn((on) => {
      const next = !on;
      try {
        localStorage.setItem("get-payment-guide-on", next ? "1" : "0");
      } catch {
        // Preference simply will not persist.
      }
      if (!next) guideAudioRef.current?.pause();
      return next;
    });
  }

  // Multi-token users start on the token screen.
  const wizardInitRef = useRef(false);
  useEffect(() => {
    if (wizardInitRef.current || !hasAccount) return;
    wizardInitRef.current = true;
    if (profile.tokenNames.length > 1) setWizardStep("token");
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [hasAccount]);

  // Coin typing must fully finish before the guide moves on: it
  // advances only once the user stops typing for a moment.
  useEffect(() => {
    setCoinsSettled(false);
    if (coins <= 0) return;
    const t = window.setTimeout(() => setCoinsSettled(true), 900);
    return () => window.clearTimeout(t);
  }, [coins]);

  // Track the user: highlight the next step, speak important lines.
  useEffect(() => {
    if (!hasAccount || editingAccount) {
      setGuideTarget(null);
      return;
    }
    if (stage === "entry") {
      // Multi-token: select token first. Single token: straight to coins.
      const base = multiToken ? 1 : 0;
      if (wizardStep === "token") {
        setGuideTarget("token-selector");
        setGuideLabel("ধাপ ১: টোকেন সিলেক্ট করুন");
        return;
      }
      if (wizardStep === "coins") {
        setGuideTarget("coins");
        setGuideLabel(`ধাপ ${bnNum(base + 1)}: কয়েন লিখুন`);
        return;
      }
      if (!image) {
        setGuideTarget("screenshot");
        setGuideLabel(`ধাপ ${bnNum(base + 2)}: স্ক্রিনশট দিন`);
        return;
      }
      setGuideTarget("submit");
      setGuideLabel(`ধাপ ${bnNum(base + 3)}: জমা দিন`);
      return;
    }
    if (stage === "card") {
      if (remainingTokens.length > 0) {
        setGuideTarget("another-token");
        setGuideLabel("আরো টোকেন দিন");
        playGuideLine(
          `another-${batch.length}`,
          "/guide/guide-another.mp3",
        );
      } else {
        setGuideTarget("send-request");
        setGuideLabel("অ্যাডমিনকে পাঠান");
        playGuideLine(`send-${batch.length}`, "/guide/guide-send.mp3");
      }
      return;
    }
    setGuideTarget(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [stage, coins, image, multiToken, selectedToken, remainingTokens.length, batch.length, hasAccount, editingAccount, guideOn, tokenChosen, coinsSettled, wizardStep]);

  // Auto-scroll to the current step the moment it changes.
  const guidePrevTargetRef = useRef<string | null>(null);
  useEffect(() => {
    if (!guideTarget || guidePrevTargetRef.current === guideTarget) return;
    guidePrevTargetRef.current = guideTarget;
    const el = document.getElementById(guideTarget);
    el?.scrollIntoView({ behavior: "auto", block: "center" });
  }, [guideTarget]);

  // Keep the highlight ring glued to the option while scrolling.
  useEffect(() => {
    if (!guideTarget) {
      setGuideRect(null);
      return;
    }
    const measure = () => {
      const el = document.getElementById(guideTarget);
      if (!el) {
        setGuideRect(null);
        return;
      }
      const r = el.getBoundingClientRect();
      setGuideRect({ top: r.top, left: r.left, width: r.width, height: r.height });
    };
    let raf = 0;
    let last = "";
    const loop = () => {
      const el = document.getElementById(guideTarget);
      if (el) {
        const r = el.getBoundingClientRect();
        const top = r.top + window.scrollY;
        const left = r.left + window.scrollX;
        const key = `${Math.round(top)}|${Math.round(left)}|${Math.round(r.width)}|${Math.round(r.height)}`;
        if (key !== last) {
          last = key;
          setGuideRect({ top, left, width: r.width, height: r.height });
        }
      }
      raf = window.requestAnimationFrame(loop);
    };
    raf = window.requestAnimationFrame(loop);
    return () => window.cancelAnimationFrame(raf);
  }, [guideTarget, stage]);

  /** Submitted screenshots in a beautiful grid, one per token. */
  const screenshotGrid =
    batch.length > 0 ? (
      <div
        className="mt-3 grid gap-1.5"
        style={{
          gridTemplateColumns: `repeat(${Math.min(batch.length, 4)}, minmax(0, 1fr))`,
        }}
      >
        {batch.map((e) => (
          <figure
            key={e.id}
            className="relative overflow-hidden rounded-xl border border-white/15 bg-black/30"
          >
            {e.screenshot ? (
              <img
                src={e.screenshot}
                alt={`${e.tokenName} স্ক্রিনশট`}
                className="aspect-[4/3] w-full object-cover object-top"
              />
            ) : (
              <span className="flex aspect-[4/3] w-full items-center justify-center text-[var(--dim)]">
                <ImageIcon className="h-5 w-5" />
              </span>
            )}
            <figcaption className="num absolute inset-x-0 bottom-0 truncate bg-black/65 px-1.5 py-0.5 text-[10px] font-bold leading-tight text-white">
              {e.tokenName} · {fmtCoins(e.coins)}
            </figcaption>
          </figure>
        ))}
      </div>
    ) : null;

  /** Save first (screenshot + manual coins), play the 3D math reveal,
   *  then show the futuristic card. */
  async function handleSubmit() {
    setFormError("");
    if (submitWindow(new Date()).status === "closed") {
      setFormError("জমা বন্ধ আছে — রাত ১২টার পর আবার জমা দিতে পারবেন।");
      return;
    }
    if (coins <= 0) {
      setFormError("কত কয়েন করেছেন, সেই সংখ্যাটা লিখুন।");
      return;
    }
    if (!image) {
      setFormError("স্ক্রিনশটটা জমা দিন।");
      return;
    }
    if (!selectedToken) {
      setFormError("টোকেন নেম লিখুন।");
      return;
    }
    if (!isBdMobile(profile.number)) {
      setFormError("সঠিক ১১ ডিজিটের বিকাশ নম্বর দিন (01 দিয়ে শুরু)।");
      return;
    }
    await doSubmit();
  }

  async function doSubmit() {
    setStage("calculating");
    const started = Date.now();
    try {
      const result = await submit.mutateAsync();
      const wait = Math.max(0, 1700 - (Date.now() - started));
      window.setTimeout(() => {
        if (result.ok) {
          setSubmissionId(result.id);
          setSavedAmount(result.amountTaka);
          // This token joins today's combined request; the card and
          // the WhatsApp message always show the running total.
          setBatch((prev) => [
            ...prev.filter((e) => e.id !== result.id),
            {
              id: result.id,
              tokenName: selectedToken,
              coins,
              amountTaka: result.amountTaka,
              screenshot: image?.previewUrl,
            },
          ]);
          setStage("card");
        } else {
          setStage("entry");
          setFormError(submitErrorMessage(result.code));
        }
      }, wait);
    } catch {
      setStage("entry");
      setFormError("জমা দেওয়া যায়নি। ইন্টারনেট সংযোগ দেখে আবার চেষ্টা করুন।");
    }
  }

  /**
   * Card edits save first, then WhatsApp opens with ONE combined
   * request: every token submitted today, listed separately, with the
   * total coins and total Taka added together.
   */
  async function handleSendRequest() {
    if (sendInFlightRef.current) return;
    setFormError("");
    if (!selectedToken) {
      setFormError("টোকেন নেম লিখুন।");
      return;
    }
    if (!isBdMobile(profile.number)) {
      setFormError("সঠিক ১১ ডিজিটের বিকাশ নম্বর দিন (01 দিয়ে শুরু)।");
      return;
    }
    // A single-token user may still rename the token on the card.
    const entries: BatchEntry[] =
      batch.length > 0
        ? batch.map((e) =>
            !multiToken && e.id === submissionId
              ? { ...e, tokenName: selectedToken }
              : e,
          )
        : submissionId
          ? [
              {
                id: submissionId,
                tokenName: selectedToken,
                coins,
                amountTaka: savedAmount || liveAmount,
              },
            ]
          : [];
    if (entries.length === 0) {
      setFormError("আগে কয়েন জমা দিন।");
      return;
    }
    sendInFlightRef.current = true;
    setSending(true);
    try {
      // Safety check + stale-batch prune FIRST. Entries removed by
      // the admin, already paid, or no longer owned are dropped
      // from the batch and localStorage with a Bengali notice, so
      // one stale entry can never deadlock Send for the valid
      // entries — and pruned entries never reach WhatsApp or the
      // combined total.
      if (!profile.accountId) {
        setFormError(submitErrorMessage("account_required"));
        return;
      }
      const verified = await api.verifySubmissionsForSend({
        accountId: profile.accountId,
        accountToken: profile.accountToken,
        submissionIds: entries.map((e) => e.id),
      });
      if (!verified.ok) {
        setFormError(submitErrorMessage(verified.code));
        return;
      }
      const partition = applyBatchPrune(entries, verified.validIds);
      const prunedAll: BatchEntry[] = [...partition.pruned];
      let remaining = partition.kept;
      if (remaining.length === 0) {
        clearStuckCard(prunedAll);
        return;
      }
      // A replacement screenshot only applies if its entry survived.
      const effectiveCardImage = remaining.some((e) => e.id === submissionId)
        ? cardImage
        : null;
      // Then save card edits (bKash number on every entry, a renamed
      // single token, and a replaced screenshot on the latest
      // entry) — WhatsApp opens only after pruning and every save
      // pass. An entry removed between verification and save is
      // pruned the same way instead of blocking the rest.
      const afterSaves: BatchEntry[] = [];
      for (const entry of remaining) {
        const result = await updateDetails.mutateAsync({
          id: entry.id,
          tokenName: entry.tokenName,
          replacement: entry.id === submissionId ? effectiveCardImage : null,
        });
        if (!result.ok) {
          if (result.code === "not_found") {
            prunedAll.push(entry);
            continue;
          }
          if (prunedAll.length > partition.pruned.length) {
            const stillValid = [
              ...afterSaves,
              ...remaining.slice(remaining.indexOf(entry)),
            ];
            setBatch(stillValid);
            persistBatch(profile.accountId, stillValid);
            setBatchNotice(prunedBatchNotice(prunedAll, stillValid.length));
          }
          setFormError(submitErrorMessage(result.code));
          // A blocked replacement is dropped — the old screenshot stays.
          if (result.code === "duplicate" || result.code === "image_too_large") {
            setCardImage(null);
          }
          return;
        }
        afterSaves.push(entry);
      }
      remaining = afterSaves;
      if (remaining.length === 0) {
        clearStuckCard(prunedAll);
        return;
      }
      if (prunedAll.length > partition.pruned.length) {
        setBatchNotice(prunedBatchNotice(prunedAll, remaining.length));
        if (
          submissionId &&
          prunedAll.some((e) => e.id === submissionId)
        ) {
          setCardImage(null);
          setSubmissionId(remaining[remaining.length - 1]?.id ?? null);
        }
      }
      if (effectiveCardImage && remaining.some((e) => e.id === submissionId)) {
        setImage(effectiveCardImage);
        setCardImage(null);
      }
      setBatch(remaining);
      persistBatch(profile.accountId, remaining);
      window.open(whatsappUrl(remaining), "_blank", "noopener");
      setStage("sent");
    } catch {
      setFormError("পাঠানো যায়নি। ইন্টারনেট সংযোগ দেখে আবার চেষ্টা করুন।");
    } finally {
      sendInFlightRef.current = false;
      setSending(false);
    }
  }

  function reset() {
    setStage("entry");
    setCoinsText("");
    setImage(null);
    setCardImage(null);
    setSubmissionId(null);
    setSavedAmount(0);
    setBatch([]);
    setAddingToken(false);
    setNewTokenText("");
    setFormError("");
    setBatchNotice("");
  }

  /** Secret admin entry: press and hold the logo until the lock appears. */
  function startLogoHold(e: PointerEvent<HTMLButtonElement>) {
    try {
      (e.currentTarget as HTMLElement).setPointerCapture?.(e.pointerId);
    } catch {
      // Pointer capture is a nicety only.
    }
    cancelLogoHold();
    setHoldingLogo(true);
    holdTimerRef.current = window.setTimeout(() => {
      holdTimerRef.current = null;
      setHoldingLogo(false);
      try {
        navigator.vibrate?.(40);
      } catch {
        // Vibration is a nicety only.
      }
      setAdminOpen(true);
    }, 3000);
  }

  function cancelLogoHold() {
    if (holdTimerRef.current !== null) {
      window.clearTimeout(holdTimerRef.current);
      holdTimerRef.current = null;
    }
    setHoldingLogo(false);
  }

  const countdownText =
    secondsLeft === null
      ? null
      : `${bnNum(Math.floor(secondsLeft / 3600))} ঘণ্টা ${bnNum(
          Math.floor((secondsLeft % 3600) / 60),
        )} মিনিট`;

  const infoPoints = [
    {
      icon: Clock3,
      title: "রাত ৮টার মধ্যে পেমেন্ট",
      text: countdownText
        ? `আজকের পেমেন্টের আর বাকি ${countdownText}।`
        : "আজকের রিকোয়েস্টের পেমেন্ট রাত ৮টার মধ্যে।",
    },
    {
      icon: Coins,
      title: "রেট নির্দিষ্ট",
      text: "1,000 কয়েন = ৳10 — কেউ বদলাতে পারবে না।",
    },
    {
      icon: Camera,
      title: "কয়েন লিখুন, স্ক্রিনশট দিন",
      text: "কত কয়েন করেছেন নিজে লিখুন, সাথে History স্ক্রিনশটটা জমা দিন।",
    },
    {
      icon: AlertTriangle,
      title: "একই স্ক্রিনশট দুইবার নয়",
      text: "একই স্ক্রিনশট আবার দিলে পেমেন্ট হবে না।",
    },
    {
      icon: Layers,
      title: "একাধিক টোকেন?",
      text: "এক অ্যাকাউন্টে অনেক টোকেন যোগ করা যায়। টোকেন সিলেক্ট করে আলাদা আলাদা জমা দিন।",
    },
    {
      icon: MessageCircle,
      title: "Send Payment Request",
      text: "সব টোকেনের কয়েন যোগ করে একসাথে রিকোয়েস্ট অ্যাডমিনের হোয়াটসঅ্যাপে যাবে।",
    },
  ];

  /** Bengali notice when stale batch entries were pruned. */
  const batchNoticeBox = batchNotice ? (
    <p className="pop-in mt-4 rounded-xl border border-amber-400/50 bg-amber-400/10 px-4 py-3 font-semibold text-amber-200">
      {batchNotice}
    </p>
  ) : null;

  /** Per-token breakdown of today's combined request (2+ entries). */
  const breakdownList =
    batch.length > 1 ? (
      <ul className="mt-4 space-y-2" aria-label="টোকেন অনুযায়ী হিসাব">
        {batch.map((e) => (
          <li
            key={e.id}
            className="pop-in flex items-center gap-2.5 rounded-2xl border border-white/10 bg-black/25 px-3.5 py-2.5"
          >
            <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-[var(--wa)]/15">
              <Check className="h-4.5 w-4.5 text-emerald-300" />
            </span>
            <span className="min-w-0 flex-1 truncate font-bold">{e.tokenName}</span>
            <span className="num shrink-0 text-sm font-semibold text-[var(--dim)]">
              {fmtCoins(e.coins)} কয়েন
            </span>
            <span className="num accent-text shrink-0 font-bold">
              ৳{fmtTaka(e.amountTaka)}
            </span>
          </li>
        ))}
        <li className="num flex items-center justify-between rounded-2xl border border-[var(--accent)]/40 bg-[var(--accent)]/10 px-3.5 py-2.5 font-bold">
          <span>মোট ({bnNum(batch.length)}টি টোকেন)</span>
          <span>
            {fmtCoins(batchCoins)} কয়েন ={" "}
            <span className="accent-text">৳{fmtTaka(batchAmount)}</span>
          </span>
        </li>
      </ul>
    ) : null;

  /** Inline "add a token" form on the entry screen. */
  const addTokenForm = addingToken ? (
    <div className="pop-in mt-3 rounded-2xl border border-dashed border-[var(--accent)]/50 bg-[var(--accent)]/8 p-3">
      <label
        htmlFor="new-token"
        className="flex items-center gap-1.5 text-sm font-bold"
      >
        <Plus className="h-4 w-4 text-[var(--accent)]" />
        নতুন টোকেনের নাম লিখুন
      </label>
      <div className="mt-2 flex gap-2">
        <TokenNameField
          id="new-token"
          value={newTokenText}
          onChange={setNewTokenText}
          onEnter={() => void handleAddToken()}
          placeholder="শুধু সংখ্যা লিখুন — যেমন ৫"
          className="field w-full"
          names={directoryNames}
          autoFocus
        />
        <button
          type="button"
          onClick={() => void handleAddToken()}
          disabled={savingToken}
          className="flex shrink-0 items-center gap-1.5 rounded-2xl bg-[var(--accent)] px-4 font-bold text-[var(--on-accent)] transition disabled:opacity-60"
        >
          {savingToken ? (
            <Loader2 className="h-5 w-5 animate-spin" />
          ) : (
            <Check className="h-5 w-5" />
          )}
          যোগ করুন
        </button>
      </div>
      <button
        type="button"
        onClick={() => {
          setAddingToken(false);
          setNewTokenText("");
        }}
        className="mt-2 text-xs font-semibold text-[var(--dim)] underline-offset-2 hover:underline"
      >
        বাতিল
      </button>
    </div>
  ) : null;

  /** "Submit another token" — keeps today's running total. */
  const anotherTokenButton = (
    <button
      type="button"
      id="another-token"
      onClick={() => submitAnotherToken(remainingTokens.length === 0)}
      className="pop-in mt-4 flex w-full items-center justify-center gap-2 rounded-2xl border-2 border-[var(--accent)]/60 bg-[var(--accent)]/10 px-5 py-3 text-base font-bold text-[var(--accent)] transition active:scale-[0.99] sm:py-3.5 sm:text-lg"
    >
      <Layers className="h-5 w-5 shrink-0" />
      {remainingTokens.length > 0
        ? `আরেকটি টোকেনের কয়েন জমা দিন (${bnNum(remainingTokens.length)}টি বাকি)`
        : "আরেকটি টোকেন যোগ করে জমা দিন"}
    </button>
  );

  const registerForm = (
    <section aria-label="অ্যাকাউন্ট তৈরি করুন" className="panel enter-in enter-2 p-4 sm:p-7">
      <span className="flex h-11 w-11 items-center justify-center rounded-2xl bg-[var(--accent)]/15 sm:h-14 sm:w-14">
        <User className="h-6 w-6 text-[var(--accent)] sm:h-7 sm:w-7" />
      </span>
      <h2 className="mt-2 text-lg font-bold sm:text-2xl">
        {editingAccount ? "তথ্য বদলান" : "অ্যাকাউন্ট তৈরি করুন"}
      </h2>
      <p className="mt-0.5 text-xs text-[var(--dim)] sm:text-sm">
        এই তথ্যগুলো একবারই দিতে হবে, অ্যাকাউন্টে সেভ থাকবে।
      </p>

      <label htmlFor="account-name" className="mt-4 block text-xs font-bold text-[var(--dim)] sm:text-sm">
        আপনার নাম
      </label>
      <input
        id="account-name"
        name="name" maxLength={60}
        value={draft.name}
        onChange={(e) => setDraft((d) => ({ ...d, name: e.target.value }))}
        placeholder="যেমন: রহিম উদ্দিন"
        autoComplete="name"
        className="field field-compact mt-1"
      />

      <span className="mt-3 flex items-center justify-between gap-2 sm:mt-4">
        <label htmlFor="account-token-0" className="block text-xs font-bold text-[var(--dim)] sm:text-sm">
          টোকেন নেম{draft.tokens.length > 1 ? ` (${bnNum(draft.tokens.length)}টি)` : ""}
        </label>
        <span className="text-[11px] font-semibold text-[var(--dim)]">
          শুধু সংখ্যা লিখলেই নাম আসবে
        </span>
      </span>
      <div className="mt-1 space-y-2">
        {draft.tokens.map((token, i) => (
          <div key={i} className="pop-in flex items-center gap-2">
            <span className="num flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-[var(--accent)]/15 text-sm font-bold text-[var(--accent)]">
              {bnNum(i + 1)}
            </span>
            <TokenNameField
              id={`account-token-${i}`}
              value={token}
              onChange={(value) =>
                setDraft((d) => ({
                  ...d,
                  tokens: d.tokens.map((t, j) => (j === i ? value : t)),
                }))
              }
              placeholder="শুধু সংখ্যা লিখুন — যেমন ৫"
              className="field field-compact w-full"
              names={directoryNames}
            />
            {draft.tokens.length > 1 && (
              <button
                type="button"
                aria-label={`${token || "টোকেন"} বাদ দিন`}
                onClick={() =>
                  setDraft((d) => ({
                    ...d,
                    tokens: d.tokens.filter((_, j) => j !== i),
                  }))
                }
                className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full border border-[var(--border)] text-[var(--dim)] transition hover:text-rose-300"
              >
                <X className="h-4 w-4" />
              </button>
            )}
          </div>
        ))}
      </div>
      {draft.tokens.length < 20 && (
        <button
          type="button"
          onClick={() => setDraft((d) => ({ ...d, tokens: [...d.tokens, ""] }))}
          className="mt-2.5 flex w-full items-center justify-center gap-1.5 rounded-2xl border border-dashed border-[var(--accent)]/50 bg-[var(--accent)]/8 px-4 py-2.5 text-sm font-bold text-[var(--accent)] transition active:scale-[0.99]"
        >
          <Plus className="h-4 w-4" />
          আরেকটি টোকেন যোগ করুন
        </button>
      )}

      <label htmlFor="account-number" className="mt-3 block text-xs font-bold text-[var(--dim)] sm:mt-4 sm:text-sm">
        বিকাশ নম্বর
      </label>
      <input
        id="account-number"
        name="payoutNumber" maxLength={20}
        value={draft.number}
        onChange={(e) => setDraft((d) => ({ ...d, number: e.target.value }))}
        placeholder="01XXXXXXXXX"
        inputMode="tel"
        autoComplete="tel"
        className="field field-compact num mt-1 tracking-wider"
      />

      {accountError && (
        <p className="pop-in mt-3 rounded-xl border border-[var(--danger)]/50 bg-[var(--danger)]/10 px-4 py-3 font-semibold text-rose-200">
          {accountError}
        </p>
      )}
      <button
        type="button"
        id="create-account"
        onClick={handleAccountSave}
        disabled={saveAccount.isPending}
        className="mt-4 flex w-full items-center justify-center gap-2 rounded-2xl bg-[var(--accent)] px-5 py-2.5 text-base font-bold text-[var(--on-accent)] shadow-[0_14px_34px_rgba(56,189,248,0.35)] transition disabled:opacity-60 sm:py-4 sm:text-lg"
      >
        {saveAccount.isPending ? (
          <Loader2 className="h-5 w-5 animate-spin sm:h-6 sm:w-6" />
        ) : (
          <Check className="h-5 w-5 sm:h-6 sm:w-6" />
        )}
        {editingAccount ? "সেভ করুন" : "অ্যাকাউন্ট তৈরি করুন"}
      </button>
      {editingAccount && (
        <button
          type="button"
          onClick={() => setEditingAccount(false)}
          className="mt-3 w-full rounded-full border border-[var(--border)] px-4 py-2 font-semibold"
        >
          বাতিল
        </button>
      )}
    </section>
  );

  const mainPanel = (
    <section aria-label="কয়েন জমা দিন" className="enter-in enter-2">
      <input
        ref={fileInputRef}
        type="file"
        accept="image/*"
        onChange={onFileChange}
        aria-label="স্ক্রিনশট আপলোড করুন"
        className="hidden"
      />

      {/* Last-hour countdown: only the time left, highlighted. Shows
          from 2 PM Dhaka until submissions close at 3 PM. */}
      {windowState.status === "countdown" && (
        <div className="countdown-pill num mx-auto mb-4 flex w-fit items-center gap-2 rounded-full bg-gradient-to-r from-[#ffdf6b] via-[#ffc93c] to-[#ff9d00] px-4 py-2 text-base font-bold text-[#5b3a00] sm:text-lg">
          <span className="h-2.5 w-2.5 shrink-0 animate-pulse rounded-full bg-[#b45309]" />
          {bnNum(Math.floor(windowState.msUntilClose / 60000))}:
          {bnNum(
            String(Math.floor((windowState.msUntilClose % 60000) / 1000)).padStart(
              2,
              "0",
            ),
          )}{" "}
          বাকি
        </div>
      )}

      {stage === "sent" ? (
        <div className="panel pop-in p-5 text-center sm:p-8">
          <svg viewBox="0 0 52 52" className="mx-auto h-16 w-16" aria-hidden="true">
            <circle cx="26" cy="26" r="24" fill="none" stroke="var(--wa)" strokeWidth="3" />
            <path
              className="check-draw"
              fill="none"
              stroke="var(--wa)"
              strokeWidth="4"
              strokeLinecap="round"
              strokeLinejoin="round"
              d="M14 27l8 8 16-17"
            />
          </svg>
          <h2 className="mt-2 text-xl font-bold sm:text-2xl">Send Successful ✓</h2>
          <p className="accent-text mt-1 flex items-center justify-center gap-1.5 text-lg font-bold">
            <Clock3 className="h-5 w-5" />
            রাত ৮টার মধ্যে পেমেন্ট পাবেন
          </p>
          <p className="num mt-1 text-sm text-[var(--dim)]">
            {batch.length > 0
              ? `${fmtCoins(batchCoins)} কয়েন = ৳${fmtTaka(batchAmount)}`
              : `${fmtCoins(coins)} কয়েন = ৳${fmtTaka(savedAmount || liveAmount)}`}{" "}
            · বিকাশ {normalizeNumber(profile.number)}
          </p>
          {breakdownList && <div className="text-left">{breakdownList}</div>}
          <a
            href={whatsappUrl()}
            target="_blank"
            rel="noreferrer"
            className="ring-pulse mt-5 flex w-full items-center justify-center gap-2 rounded-2xl bg-[var(--wa)] px-5 py-3.5 text-lg font-bold text-white"
          >
            <MessageCircle className="h-6 w-6" />
            অ্যাডমিনকে হোয়াটসঅ্যাপে পাঠান
          </a>
          <button
            type="button"
            onClick={reset}
            className="mt-3 inline-flex items-center gap-2 rounded-full border border-[var(--border)] px-4 py-2 font-semibold"
          >
            <RotateCcw className="h-4 w-4" /> আরেকটি রিকোয়েস্ট পাঠান
          </button>
        </div>
      ) : stage === "calculating" ? (
        <div
          className="panel math-stage overflow-hidden p-5 text-center sm:p-10"
          aria-live="polite"
        >
          <p className="math-flip text-sm font-bold text-[var(--dim)]">
            {multiToken ? (
              <>
                <span className="accent-text">{selectedToken}</span>-এর কয়েন
              </>
            ) : (
              "আপনার কয়েন"
            )}
          </p>
          <p className="math-flip num mt-1 text-[clamp(1.9rem,10vw,3.75rem)] font-bold leading-tight">
            {fmtCoins(coins)}
            <span className="ml-2 text-2xl text-[var(--dim)]">কয়েন</span>
          </p>
          <p className="math-flip math-flip-2 num mx-auto mt-5 flex max-w-[420px] flex-wrap items-center justify-center gap-x-2 gap-y-1 rounded-2xl border border-[var(--border)] bg-black/25 px-4 py-3 text-lg font-semibold">
            <span>{fmtCoins(coins)} কয়েন</span>
            <span className="accent-text">× ৳10 / 1,000</span>
            <span>=</span>
            <span className="accent-text font-bold">৳{fmtTaka(liveAmount)}</span>
          </p>
          <div className="math-flip math-flip-3 mt-5">
            <p className="text-sm font-bold text-[var(--dim)]">
              {batch.length > 0
                ? "এই টোকেনের প্রাপ্য অ্যামাউন্ট"
                : "আপনার প্রাপ্য অ্যামাউন্ট"}
            </p>
            <p className="accent-text amount-glow num text-[clamp(2.4rem,13vw,4.5rem)] font-bold leading-tight">
              ৳
              <CountUp
                value={liveAmount}
                delay={650}
                duration={900}
                format={(n) => fmtTaka(Math.round(n * 100) / 100)}
              />
            </p>
          </div>
          <div className="shimmer-line mx-auto mt-6 h-1.5 max-w-[320px] rounded-full" />
        </div>
      ) : stage === "card" ? (
        <div>
          <input
            ref={cardFileInputRef}
            type="file"
            accept="image/*"
            onChange={onCardFileChange}
            aria-label="স্ক্রিনশট বদলান"
            className="hidden"
          />
          <div id="result-card" className="holo-card pop-in p-4 sm:p-5">
            <div className="relative z-10">
              <div className="flex items-start justify-between gap-3">
                <div className="min-w-0">
                  <p className="text-sm font-bold text-[var(--dim)]">
                    {batch.length > 1
                      ? `মোট প্রাপ্য অ্যামাউন্ট (${bnNum(batch.length)}টি টোকেন)`
                      : "প্রাপ্য অ্যামাউন্ট"}
                  </p>
                  <p className="accent-text amount-glow num text-[clamp(1.7rem,9vw,2.6rem)] font-bold leading-tight">
                    ৳
                    <CountUp
                      value={batch.length > 0 ? batchAmount : savedAmount || liveAmount}
                      format={(n) => fmtTaka(Math.round(n * 100) / 100)}
                    />
                  </p>
                  <p className="num mt-1 flex items-center gap-1.5 font-semibold text-[var(--dim)]">
                    <Coins className="h-4 w-4 text-[var(--gold)]" />
                    {fmtCoins(batch.length > 0 ? batchCoins : coins)} কয়েন × ৳10 / 1,000
                  </p>
                </div>
                {(image || cardImage) && (
                  <span className="flex shrink-0 flex-col items-center gap-1">
                    <img
                      src={cardImage?.previewUrl ?? image?.previewUrl}
                      alt="জমা দেওয়া স্ক্রিনশট"
                      className="h-16 w-10 rounded-lg border border-white/25 object-cover object-top"
                    />
                    <button
                      type="button"
                      onClick={() => cardFileInputRef.current?.click()}
                      className="text-[11px] font-bold leading-none text-[var(--accent)] underline-offset-2 hover:underline"
                    >
                      {cardImage ? "নতুন ✓ · বদলান" : "বদলান"}
                    </button>
                  </span>
                )}
              </div>

              {breakdownList}
              {screenshotGrid}
              {multiToken && remainingTokens.length > 0 && (
                <p className="num mt-2 truncate rounded-xl border border-amber-400/40 bg-amber-400/10 px-3 py-1.5 text-xs font-bold text-amber-200">
                  বাকি {bnNum(remainingTokens.length)}টি: {remainingTokens.join(", ")}
                </p>
              )}

              <label
                htmlFor="card-number"
                className="mt-3 flex items-center gap-1 text-xs font-bold text-[var(--dim)]"
              >
                <Wallet className="h-4 w-4 text-pink-300" /> বিকাশ নম্বর
                <Pencil className="h-3.5 w-3.5" />
              </label>
              <input
                id="card-number"
                name="payoutNumber" maxLength={20}
                value={profile.number}
                onChange={(e) =>
                  setProfile((p) => ({ ...p, number: e.target.value }))
                }
                placeholder="01XXXXXXXXX"
                inputMode="tel"
                autoComplete="tel"
                className="field num mt-1 !py-2 tracking-wider"
              />
              <p className="mt-2 flex items-center gap-1.5 text-xs font-bold text-[var(--wa)]">
                <BadgeCheck className="h-4 w-4" />
                জমা হয়েছে ✓ রাত ৮টায় পেমেন্ট
              </p>
            </div>
          </div>

          {formError && (
            <p className="pop-in mt-4 rounded-xl border border-[var(--danger)]/50 bg-[var(--danger)]/10 px-4 py-3 font-semibold text-rose-200">
              {formError}
            </p>
          )}

          {batchNoticeBox}

          {remainingTokens.length > 0 && anotherTokenButton}

          <button
            type="button"
            id="send-request"
            onClick={() => void handleSendRequest()}
            disabled={sending}
            className={`pop-in pop-in-2 mt-4 flex w-full items-center justify-center gap-2 rounded-2xl bg-[var(--wa)] px-5 py-3 text-lg font-bold text-white shadow-[0_16px_38px_rgba(34,197,94,0.4)] sm:py-4 transition disabled:opacity-70 ${
              sending ? "send-glow" : ""
            }`}
          >
            {sending ? (
              <Loader2 className="h-6 w-6 animate-spin" />
            ) : (
              <Send className="h-6 w-6" />
            )}
            {sending ? "পাঠানো হচ্ছে…" : "Send Payment Request"}
          </button>
          {remainingTokens.length === 0 && anotherTokenButton}
        </div>
      ) : windowState.status === "closed" ? (
        <div className="panel pop-in p-5 text-center sm:p-8">
          <Clock3 className="mx-auto h-10 w-10 text-[var(--dim)]" />
          <p className="mt-3 text-xl font-bold sm:text-2xl">জমা বন্ধ আছে</p>
          <p className="mt-1 font-semibold text-[var(--dim)]">
            রাত ১২টায় আবার খুলবে
          </p>
        </div>
      ) : (
        <div className="panel p-4 sm:p-7">
          {/* Today's running total while submitting token by token. */}
          {batch.length > 0 && (
            <div className="pop-in mb-4 rounded-2xl border border-[var(--wa)]/40 bg-[var(--wa)]/10 p-3.5">
              <p className="num flex flex-wrap items-center gap-x-2 gap-y-1 font-bold">
                <BadgeCheck className="h-5 w-5 shrink-0 text-emerald-300" />
                আজ জমা হয়েছে: {bnNum(batch.length)}টি টোকেন
                <span className="text-[var(--dim)]">·</span>
                {fmtCoins(batchCoins)} কয়েন
                <span className="accent-text">= ৳{fmtTaka(batchAmount)}</span>
              </p>
              <ul className="num mt-2 space-y-1 text-sm font-semibold text-[var(--dim)]">
                {batch.map((e) => (
                  <li key={e.id} className="flex items-center gap-1.5">
                    <Check className="h-3.5 w-3.5 shrink-0 text-emerald-300" />
                    <span className="min-w-0 truncate">{e.tokenName}</span>
                    <span className="ml-auto shrink-0">
                      {fmtCoins(e.coins)} কয়েন · ৳{fmtTaka(e.amountTaka)}
                    </span>
                  </li>
                ))}
              </ul>
              <button
                type="button"
                onClick={() => setStage("card")}
                className="mt-3 flex w-full items-center justify-center gap-2 rounded-2xl bg-[var(--wa)] px-4 py-2.5 font-bold text-white transition active:scale-[0.99]"
              >
                <Send className="h-4.5 w-4.5" />
                সব মিলিয়ে পেমেন্ট রিকোয়েস্ট পাঠান
              </button>
            </div>
          )}


          {/* Step buttons: coin -> screenshot -> submit, in order. */}
          <div className="mb-4 flex items-center gap-1.5" aria-label="ধাপসমূহ">
            {[
              ...(multiToken
                ? [{ id: "token-selector", label: "টোকেন", done: tokenChosen }]
                : []),
              { id: "coins", label: "কয়েন", done: coins > 0 && coinsSettled },
              { id: "screenshot", label: "স্ক্রিনশট", done: Boolean(image) },
              { id: "submit", label: "জমা দিন", done: false },
            ].map((step, i, arr) => {
              const active = guideTarget === step.id;
              return (
                <span key={step.id} className="flex min-w-0 flex-1 items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => {
                      if (step.id === "token-selector") setWizardStep("token");
                      else if (step.id === "coins") setWizardStep("coins");
                      else if (coins > 0) setWizardStep("screenshot");
                      else setWizardStep(multiToken && !tokenChosen ? "token" : "coins");
                      window.setTimeout(
                        () =>
                          document
                            .getElementById(step.id === "submit" ? "screenshot" : step.id)
                            ?.scrollIntoView({ behavior: "auto", block: "center" }),
                        60,
                      );
                    }}
                    className={`flex w-full min-w-0 items-center justify-center gap-1 truncate rounded-full px-2 py-2 text-sm font-bold transition ${
                      active
                        ? "bg-sky-400 text-white shadow-[0_10px_24px_rgba(56,189,248,0.55)]"
                        : step.done
                          ? "bg-emerald-400/20 text-emerald-300"
                          : "bg-white/8 text-[var(--dim)]"
                    }`}
                  >
                    {step.done && !active ? "✓ " : `${bnNum(i + 1)}. `}
                    {step.label}
                  </button>
                  {i < arr.length - 1 && (
                    <span className="shrink-0 font-bold text-[var(--dim)]">›</span>
                  )}
                </span>
              );
            })}
          </div>

          {/* Token selector — only when the user holds more than one
              token. A single-token user never sees a select option. */}
          {multiToken && wizardStep === "token" && (
            <div className="mb-4 wizard-in">
              <p className="flex items-center gap-1.5 text-sm font-bold text-[var(--dim)]">
                <Layers className="h-4 w-4 text-[var(--accent)]" />
                কোন টোকেনের কয়েন জমা দিচ্ছেন?
                <span className="num ml-auto rounded-full bg-[var(--accent)]/15 px-2 py-0.5 text-xs font-bold text-[var(--accent)]">
                  {bnNum(profile.tokenNames.length)}টি টোকেন
                </span>
              </p>
              <div
                id="token-selector"
                className="mt-2 grid grid-cols-2 gap-2 sm:grid-cols-3"
                role="radiogroup"
                aria-label="টোকেন সিলেক্ট করুন"
              >
                {profile.tokenNames.map((token) => {
                  const done = submittedFor(token);
                  const doneCoins = done.reduce((sum, e) => sum + e.coins, 0);
                  const isSelected =
                    token.toLowerCase() === selectedToken.toLowerCase();
                  return (
                    <button
                      key={token}
                      type="button"
                      role="radio"
                      aria-checked={isSelected}
                      onClick={() => {
                        setProfile((p) => ({ ...p, selectedToken: token })); setTokenChosen(true); setWizardStep("coins");
                        setFormError("");
                      }}
                      className={`token-chip ${isSelected ? "token-chip-selected" : ""}`}
                    >
                      <span className="flex items-center gap-1.5">
                        <KeyRound
                          className={`h-4 w-4 shrink-0 ${isSelected ? "text-[var(--accent)]" : "text-[var(--dim)]"}`}
                        />
                        <span className="min-w-0 flex-1 truncate text-left font-bold">
                          {token}
                        </span>
                        {isSelected && (
                          <span className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-[var(--accent)] text-[var(--on-accent)]">
                            <Check className="h-3.5 w-3.5" />
                          </span>
                        )}
                      </span>
                      <span
                        className={`num mt-1 block text-left text-xs font-semibold ${done.length > 0 ? "text-emerald-300" : "text-[var(--dim)]"}`}
                      >
                        {done.length > 0
                          ? `✓ ${fmtCoins(doneCoins)} কয়েন জমা হয়েছে`
                          : "জমা বাকি"}
                      </span>
                    </button>
                  );
                })}
                {!addingToken && profile.tokenNames.length < 20 && (
                  <button
                    type="button"
                    onClick={() => setAddingToken(true)}
                    className="flex min-h-[62px] flex-col items-center justify-center gap-1 rounded-2xl border border-dashed border-[var(--accent)]/50 bg-[var(--accent)]/8 px-3 py-2.5 font-bold text-[var(--accent)] transition active:scale-[0.98]"
                  >
                    <Plus className="h-5 w-5" />
                    <span className="text-sm">নতুন টোকেন</span>
                  </button>
                )}
              </div>
              {addTokenForm}
            </div>
          )}

          {!multiToken && addTokenForm && wizardStep === "coins" && <div className="mb-4">{addTokenForm}</div>}

          {wizardStep === "coins" && (
          <div className="wizard-in">
          <label
            htmlFor="coins"
            className="flex items-center gap-1.5 text-sm font-bold text-[var(--dim)]"
          >
            <Coins className="h-4 w-4 text-[var(--gold)]" />
            {multiToken ? (
              <>
                <span className="accent-text max-w-[45%] truncate">{selectedToken}</span>
                -এ কত কয়েন করেছেন?
              </>
            ) : (
              "কত কয়েন করেছেন?"
            )}
          </label>
          <input
            id="coins"
            name="coins"
            type="text"
            inputMode="numeric"
            autoComplete="off"
            value={coinsText}
            onChange={(e) =>
              setCoinsText(e.target.value.replace(/[^\d]/g, "").slice(0, 9))
            }
            placeholder="যেমন: 17696"
            aria-label="কয়েনের সংখ্যা লিখুন"
            className="field num mt-1.5 py-4 text-center text-2xl font-bold tracking-wide sm:text-3xl"
          />

          <div className="mt-4 min-h-[92px] text-center" aria-live="polite">
            {coins > 0 ? (
              <>
                <p key={coinsText} className="digit-pop num text-[clamp(1.7rem,9vw,3rem)] font-bold leading-tight">
                  {fmtCoins(coins)}
                  <span className="ml-2 text-xl text-[var(--dim)]">কয়েন</span>
                </p>
                <p className="num mt-1 text-lg font-semibold text-[var(--dim)]">
                  × ৳10 / 1,000 ={" "}
                  <span className="accent-text amount-glow text-2xl font-bold">
                    ৳{fmtTaka(liveAmount)}
                  </span>
                </p>
                {batch.length > 0 && (
                  <p className="num pop-in mt-1 text-sm font-bold text-emerald-300">
                    আগের জমাসহ মোট হবে {fmtCoins(batchCoins + coins)} কয়েন = ৳
                    {fmtTaka(Math.round((batchAmount + liveAmount) * 100) / 100)}
                  </p>
                )}
              </>
            ) : (
              <p className="pt-3 text-[var(--dim)]">
                কয়েনের সংখ্যা লিখলেই প্রাপ্য টাকা এখানে দেখা যাবে
                <span className="num mt-1 block text-sm">1,000 কয়েন = ৳10</span>
              </p>
            )}
          </div>

          <button
            type="button"
            disabled={coins <= 0}
            onClick={() => setWizardStep("screenshot")}
            className="mt-2 flex w-full items-center justify-center gap-2 rounded-2xl bg-[var(--accent)] px-5 py-3.5 text-lg font-bold text-[var(--on-accent)] shadow-[0_14px_34px_rgba(56,189,248,0.35)] transition active:scale-[0.99] disabled:opacity-40"
          >
            জমা দিন ›
          </button>
          </div>
          )}

          {wizardStep === "screenshot" && (
          <div className="wizard-in">
          <p className="num mb-3 text-center font-bold">
            {fmtCoins(coins)} কয়েন = <span className="accent-text">৳{fmtTaka(liveAmount)}</span>
            <button type="button" onClick={() => setWizardStep("coins")} className="ml-2 text-xs font-bold text-[var(--accent)] underline-offset-2 hover:underline">বদলান</button>
          </p>
          <button
            type="button"
            id="screenshot"
            onClick={() => fileInputRef.current?.click()}
            onDragOver={(e) => {
              e.preventDefault();
              setDragOver(true);
            }}
            onDragLeave={() => setDragOver(false)}
            onDrop={onDrop}
            className={`upload-zone flex w-full items-center gap-3 px-4 py-3 text-left ${
              dragOver ? "drag-over" : ""
            }`}
          >
            {image ? (
              <img
                src={image.previewUrl}
                alt="জমা দেওয়ার স্ক্রিনশট"
                className="h-14 w-9 shrink-0 rounded-md border border-white/25 object-cover object-top"
              />
            ) : (
              <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full bg-[var(--accent)] text-[var(--on-accent)]">
                <ImageUp className="h-5 w-5" />
              </span>
            )}
            <span className="min-w-0 flex-1">
              <span className="flex items-center gap-1.5 font-bold leading-tight">
                <span className="min-w-0 truncate">
                  {image
                    ? "স্ক্রিনশট দেওয়া হয়েছে"
                    : multiToken
                      ? `${selectedToken}-এর স্ক্রিনশট জমা দিন`
                      : "স্ক্রিনশট জমা দিন"}
                </span>
                {image && <Check className="h-4 w-4 shrink-0 text-[var(--wa)]" />}
              </span>
              <span className="mt-0.5 block text-sm text-[var(--dim)]">
                {image ? "বদলাতে ট্যাপ করুন" : "History পেজের স্ক্রিনশট · ট্যাপ করুন"}
              </span>
            </span>
          </button>

          {formError && (
            <p className="pop-in mt-4 rounded-xl border border-[var(--danger)]/50 bg-[var(--danger)]/10 px-4 py-3 font-semibold text-rose-200">
              {formError}
            </p>
          )}

          {batchNoticeBox}

          <button
            type="button"
            id="submit"
            onClick={() => void handleSubmit()}
            className="mt-4 flex w-full items-center justify-center gap-2 rounded-2xl bg-[var(--accent)] px-5 py-3 text-lg font-bold text-[var(--on-accent)] shadow-[0_14px_34px_rgba(56,189,248,0.35)] transition active:scale-[0.99] sm:py-4"
          >
            <Sparkles className="h-6 w-6 shrink-0" />
            <span className="min-w-0 truncate">
              {multiToken ? `${selectedToken}-এর কয়েন জমা দিন` : "জমা দিন"}
            </span>
          </button>
          </div>
          )}
          <p className="mt-3 flex items-center justify-between gap-3">
            {!multiToken && !addingToken ? (
              <button
                type="button"
                onClick={() => setAddingToken(true)}
                className="flex items-center gap-1 text-xs font-bold text-[var(--accent)] underline-offset-2 hover:underline"
              >
                <Plus className="h-3.5 w-3.5" />
                আরেকটি টোকেন যোগ করুন
              </button>
            ) : (
              <span />
            )}
            <span className="flex items-center gap-3">
              <button
                type="button"
                onClick={openAccountEdit}
                className="text-xs font-semibold text-[var(--dim)] underline-offset-2 hover:underline"
              >
                প্রোফাইল · টোকেন অ্যাড করুন
              </button>
            </span>
          </p>
        </div>
      )}
    </section>
  );

  return (
    <div className="bg-scene bg-grid min-h-screen w-full max-w-full overflow-x-clip">

      <header className="relative mx-auto flex w-full max-w-5xl items-center justify-between gap-2 px-3 pt-3 sm:gap-3 sm:px-6 sm:pt-4">
        <div className="enter-in py-2 sm:py-3">
          <button
            type="button"
            aria-label="Get Payment"
            onPointerDown={startLogoHold}
            onPointerUp={cancelLogoHold}
            onLostPointerCapture={cancelLogoHold}
            onPointerCancel={cancelLogoHold}
            onContextMenu={(e) => e.preventDefault()}
            className="touch-none flex select-none items-center gap-2 rounded-2xl [-webkit-touch-callout:none] sm:gap-2.5"
          >
            <span
              className={`relative h-10 w-10 overflow-hidden rounded-2xl shadow-[0_10px_26px_rgba(56,189,248,0.4)] transition-transform duration-300 sm:h-12 sm:w-12 ${
                holdingLogo ? "scale-110" : ""
              }`}
            >
              <span className="flex h-full w-full items-center justify-center bg-gradient-to-br from-sky-300 via-sky-400 to-sky-600"><Heart className="logo-fly h-6 w-6 fill-white text-white sm:h-7 sm:w-7" /></span>
              {holdingLogo && (
                <span className="hold-bar absolute bottom-0 left-0 h-1 bg-white/90" />
              )}
            </span>
            <span className="whitespace-nowrap text-base font-bold tracking-tight sm:text-xl">Get Payment</span>
          </button>
        </div>
        <span className="flex items-center gap-2">
          <button
            type="button"
            onClick={toggleGuide}
            aria-label={guideOn ? "গাইডলাইন ভয়েস বন্ধ করুন" : "গাইডলাইন ভয়েস চালু করুন"}
            title={guideOn ? "গাইডলাইন ভয়েস বন্ধ করুন" : "গাইডলাইন ভয়েস চালু করুন"}
            className={`flex h-9 shrink-0 items-center justify-center gap-1 rounded-full border px-2.5 text-xs font-bold transition active:scale-95 ${
              guideOn
                ? "border-[var(--accent)]/60 bg-[var(--accent)]/15 text-[var(--accent)]"
                : "border-[var(--border)] bg-black/25 text-[var(--dim)]"
            }`}
          >
            {guideOn ? <Volume2 className="h-4.5 w-4.5" /> : <VolumeX className="h-4.5 w-4.5" />} ভয়েস
          </button>
        <p className="enter-in enter-1 num flex items-center gap-1.5 whitespace-nowrap rounded-full border border-[var(--border)] bg-black/25 px-2.5 py-1.5 text-xs font-bold sm:gap-2 sm:px-3.5 sm:text-sm">
          <span className="h-2 w-2 animate-pulse rounded-full bg-[var(--wa)]" />
          1000 কয়েন / ৳10
        </p>
        </span>
      </header>

      <main className="relative mx-auto w-full min-w-0 max-w-5xl px-3 pb-10 sm:px-6 sm:pb-14">
        {!FIREBASE_CONFIGURED && (
          <p className="mt-4 rounded-2xl border border-amber-400/50 bg-amber-500/10 px-4 py-3 text-center font-bold text-amber-200">
            Firebase সেটআপ হয়নি — Vercel-এ VITE_FIREBASE_* এনভায়রনমেন্ট
            ভ্যারিয়েবল বসাতে হবে, তারপর সাইটটি কাজ করবে।
          </p>
        )}
        {/* Mobile: core flow first. Desktop: split hero + panel design. */}
        <div className="mt-2 grid min-w-0 items-start gap-5 lg:mt-8 lg:grid-cols-2 lg:gap-8">
          <div className="hidden lg:block">
            <div className="enter-in enter-1 relative pt-6">
              <div className="relative mb-8 h-28 w-28" aria-hidden="true">
                <span className="coin-float absolute inset-0 flex items-center justify-center rounded-full bg-gradient-to-br from-[#ffe27a] via-[var(--gold)] to-[#d98a00] shadow-[0_22px_50px_rgba(255,201,60,0.4)]">
                  <Coins className="h-14 w-14 text-[#6b4a00]" />
                </span>
                <span className="orbit absolute left-1/2 top-1/2 -ml-2.5 -mt-2.5 h-5 w-5 rounded-full bg-[var(--cyan)] shadow-[0_0_18px_rgba(34,211,238,0.9)]" />
              </div>
              <h1 className="text-4xl font-bold leading-[1.15] sm:text-5xl">
                কয়েন লিখুন,
                <br />
                স্ক্রিনশট দিন,
                <br />
                <span className="accent-text amount-glow">রাত ৮টায় টাকা নিন</span>
              </h1>
              <p className="mt-4 max-w-md text-base text-[var(--dim)] sm:text-lg">
                কত কয়েন করেছেন নিজে লিখুন, History স্ক্রিনশটটা জমা দিন।
                একাধিক টোকেন থাকলে টোকেন সিলেক্ট করে আলাদা আলাদা জমা দিন —
                শেষে সব যোগ করে একসাথে পেমেন্ট রিকোয়েস্ট যাবে।
              </p>
              <ol className="mt-8 space-y-3">
                {[
                  "টোকেন সিলেক্ট করে কয়েনের সংখ্যা লিখুন",
                  "প্রতিটি টোকেনের History স্ক্রিনশট জমা দিন",
                  "Send Payment Request চাপুন — মোট হিসাব হোয়াটসঅ্যাপে যাবে",
                ].map((step, i) => (
                  <li
                    key={step}
                    className="enter-in flex items-center gap-3 font-semibold"
                    style={{ animationDelay: `${0.2 + i * 0.12}s` }}
                  >
                    <span className="num flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-[var(--accent)]/15 font-bold text-[var(--accent)]">
                      {i + 1}
                    </span>
                    {step}
                  </li>
                ))}
              </ol>
            </div>
          </div>

          <div className="mx-auto w-full min-w-0 max-w-xl lg:mx-0 lg:max-w-none">
            {!hasAccount || editingAccount ? registerForm : mainPanel}
          </div>
        </div>

        <LivePaymentBoard />

        <section aria-label="জেনে নিন" className="mt-10 lg:mt-16">
          <h2 className="text-lg font-bold">জেনে নিন</h2>
          <ul className="mt-3 grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
            {infoPoints.map((point, i) => (
              <li
                key={point.title}
                className="bullet-in flex gap-3 rounded-2xl border border-[var(--border)] bg-[var(--surface)]/80 p-4"
                style={{ animationDelay: `${i * 110}ms` }}
              >
                <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-[var(--accent)]/12">
                  <point.icon className="h-5 w-5 text-[var(--accent)]" />
                </span>
                <span>
                  <span className="block font-bold leading-snug">{point.title}</span>
                  <span className="mt-0.5 block text-sm leading-snug text-[var(--dim)]">
                    {point.text}
                  </span>
                </span>
              </li>
            ))}
          </ul>
        </section>
      </main>

      {/* Guideline highlight only — no popup, no dimming. */}
      {guideRect && guideTarget && (
        <>
          <div
            aria-hidden="true"
            className="guide-ring-soft pointer-events-none absolute z-[60] rounded-[22px]"
            style={{
              top: guideRect.top - 6,
              left: guideRect.left - 6,
              width: guideRect.width + 12,
              height: guideRect.height + 12,
            }}
          />
          {guideLabel && (
            <div
              aria-hidden="true"
              className="pop-in pointer-events-none absolute z-[61] max-w-[92vw] -translate-x-1/2 whitespace-nowrap rounded-full border border-[var(--accent)]/60 bg-[#0b1233]/95 px-3 py-1 text-center text-xs font-bold text-[var(--accent)] shadow-[0_8px_24px_rgba(56,189,248,0.3)] backdrop-blur"
              style={{
                top: Math.max(8, guideRect.top - 42),
                left: Math.min(
                  Math.max(guideRect.left + guideRect.width / 2, 120),
                  window.innerWidth - 120,
                ),
              }}
            >
              {guideLabel}
            </div>
          )}
        </>
      )}

      {adminOpen && <AdminPanel onClose={() => setAdminOpen(false)} />}
    </div>
  );
}
