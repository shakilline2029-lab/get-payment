# Data Plan

## Context provenance
- `ওয়েবসাইটের নাম হবে গেট পেমেন্ট` (prior user statement; site name "Get Payment")
- `এক হাজার কয়েনের দাম দশ টাকা` (prior user statement; fixed rate 1000 coins = 10 Taka, shown live, not editable by anyone)
- `শুধু একেবারে উপরেরটা দেখবেন` + follow-up rule (prior user statement; AI extracts ONLY the topmost History entry, verifies its date is today, warns if old, detects same-day duplicate of the same top entry)
- `সেন্ড টু এডমিন` WhatsApp flow with `আসসালামু আলাইকুম`, bold text, emojis, bKash number alone on its own line for long-press copy (prior user statement; admin WhatsApp 01902-078035 → wa.me/8801902078035)
- `রাত আটটার মধ্যে পেমেন্ট পেয়ে যাবে` (prior user statement; payment-by-8-PM promise shown after send)
- `লোগোর পরে তিনবার ক্লিক করলে কে কত কয়েন করেছে সেটা দেখা যাবে এটা সিক্রেট` (prior user statement; hidden admin view via triple-click on logo, never labeled in UI)
- `ইউজারের অ্যাকাউন্ট তৈরি করতে যেন কোন ধরনের বাধা না হয়` + `বিকাশ নগদ নম্বর অটোমেটিক সেভ হয়ে যাবে` (prior user statement; name-only frictionless profile, saved payout number prefilled next time)
- Example screenshot supplied by user: History page, top entry 17,696 coins, INSTAGRAM, 2026-12-07 14:40, Waiting → 176.96 Taka at the fixed rate.

## Tested sources
### Built-in AI vision (ctx.inference.complete with image input) — replaces requested Gemini integration, same capability inside the artifact runtime
**Used by**: `analyzeScreenshot` action
**Test command**: `bun /opt/muse/assets/spaces/ts-runtime/dist/probe-ctx.js < /tmp/probe-coins.ts` with the user's real example screenshot (921x2048 JPEG) as base64 image input, zod schema {readable, coins, platform, entry_datetime, status}
**Sample output**: `{"readable":true,"coins":17696,"platform":"INSTAGRAM","entry_datetime":"2026-12-07 14:40","status":"Waiting"}` — exact match with the known top entry
**Processing**: prompt instructs reading ONLY the topmost entry; server validates coins > 0, parses entry date, compares with today's date in Asia/Dhaka, computes Taka = coins × 10 / 1000 (2 decimals). Client downscales the photo to JPEG (max ~1280px wide) before upload so inference stays fast; original kept only as a blob for admin review.

## Data model (artifact DB stands in for requested Firebase; Google Sheet access was not provided, so admin gets copy/export + delete instead)
- `submissions`: id, user_name, coins, amount_taka, platform, entry_datetime (text as read), entry_date, payout_method (bkash/nagad), payout_number, screenshot_blob_key, status (pending/paid), created_at. Duplicate guard: same payout_number + same entry_datetime + same coins on the same Dhaka date → rejected as duplicate with a clear Bengali message.
- Actions: `analyzeScreenshot` (AI extract + date check, no save), `submitRequest` (save + duplicate check), `listSubmissions` (admin, newest first, with screenshot URLs), `setSubmissionStatus`, `deleteSubmission` (also deletes blob — the user's "clear space after copying to sheet" step), `clearPaid` maybe folded into delete.
- Profile (name + payout number/method) saved in browser localStorage for frictionless return visits; also stored on each submission row.

## Long-term data behavior
- **Refresh policy**: none; submissions are user-entered, admin list refetches on open/action.
- **Growth**: one row + one screenshot blob per submission; admin deletes after paying/copying out.
- **Ordering**: admin list newest first, grouped/labelled by date.
- **Time semantics**: "today" and 8 PM promise computed in Asia/Dhaka; entry date read from screenshot text compared as a calendar date.

## Imagery
Imagery not needed: the only images are user-uploaded screenshots; decoration is CSS/SVG coin motifs and animation, no stock photos.

## Rejected approaches
- **Tried**: literal Firebase + Google Sheet + Gemini API keys.
  **Why rejected**: artifact runtime provides its own DB, blob storage, and AI vision; no Firebase/Sheet credentials were supplied. Same workflow (auto-save on submit, admin reviews 4–5 PM, copies out, deletes to free space) is preserved with artifact storage; WhatsApp deep link carries the payment request exactly as specified.

## Redesign update (2026-12-07)
- User asked to break the previous design: new light mint/emerald colour combination, minimal top with only the core flow, a small clear screenshot-upload zone at the top, and all extra information (8 PM payment, fixed rate, how it works) as short animated bullet points at the bottom.
- Token Name / Token Username is now collected at account creation (name + token name + bKash/Nagad number, saved on device), shown again as a field right after screenshot upload, stored on each submission (`token_name` column), included in the WhatsApp message and the admin list / sheet copy.
- After upload the screenshot breaks into animated slices while AI reads the top entry, then reassembles with the top entry highlighted; coin count, multiplication by the rate, name, editable saved payout number and the WhatsApp button all appear on the same live screen.
- Completion shows a small short confirmation: Send Successful + payment by 8 PM.

## Scan sequence update (2026-12-07)
- User asked: highlight only the top entry that will be taken, remove the other entries, live-scan the highlighted entry, analyse it quickly, extract the coin number, multiply by the rate, then remove the screenshot from that place and show the calculation there instead.
- Implementation: on upload the full screenshot shows briefly with the top entry band (11.5%–26% of image height, matching the supplied History screenshot layout) highlighted and everything else dimmed; then only that entry remains, zoomed in with scan brackets and a live scan beam while AI analyses; when the result arrives the screenshot fades out and the coin count × rate = Taka calculation appears in the same place. Old/unreadable results also replace the screenshot in that place.
- Speed: the client crops the top 45% of the screenshot and sends only that to AI first (full screenshot kept for admin storage; automatic one-time retry with the full image if the crop is unreadable).

## Main screen simplification + security update (2026-12-07)
- Only ONE screenshot button: the big upload zone before upload; after upload it becomes a very small "অন্য স্ক্রিনশট" pill at the side of the Token Name field. No duplicate submit button.
- Name + bKash/Nagad number are collected once at account creation and stored in the database (`accounts` table: id, name, payout_method, payout_number; device keeps the account id). Main screen shows only Token Name + screenshot. After analysis, the saved name and number appear on the same screen (number editable) with Send to Admin below. Calculation result design kept exactly as the user approved (37,716 coins example).
- Send to Admin opens the admin WhatsApp handoff immediately in the same click (pre-filled message), showing "রিকোয়েস্ট অ্যাডমিনের হোয়াটসঅ্যাপে যাচ্ছে…"; the verified save runs in parallel.
- Google Sheet arrangement stays secret: no user-facing mention anywhere; only the PIN-protected admin panel has the copy-for-sheet button.
- Security: submit re-reads the screenshot on the server and must match claimed coins + today's date (client numbers never trusted); obvious editing flagged by AI; same image hash can never be submitted twice by anyone; same entry blocked for same payout number or token name; same entry from a different number is flagged for admin; every analyze/submit attempt is logged (`attempts` table) and flagged attempts are listed in the admin panel; scan/submit rate limits; admin PIN is salted+stretched with 5-try/15-minute lockout (legacy PIN upgraded on next login).

## Manual-entry pivot (2026-12-08)
- Whole design rebuilt: dark futuristic identity, fast staggered entry animation, separate desktop split layout vs mobile single-column flow.
- Manual coin entry replaces AI extraction as primary: user types the coin count (live animated amount at fixed 1000 = ৳10), screenshot is only saved as proof and shown small, never big. `analyzeScreenshot` removed.
- Registration collects name, bKash number, Token Name, and WhatsApp number, saved in `accounts` (token_name, whatsapp_number columns added; nagad_number column exists in backend only, Nagad option never visible in UI).
- After submit: futuristic 3D math reveal, then holographic card (amount, coins, name, WhatsApp — not editable; only bKash number and Token Name editable) with Send Payment Request button below, opening admin WhatsApp 01902-078035 after card edits save.
- Gemini API setup place reserved in the admin panel for later; not needed now, no key collected.
- Duplicate protection kept: same screenshot image never twice; same date+coins blocked for same account/token/number; flagged attempts visible to admin.
- Backend check time is now exactly 3 PM daily for the Google Sheet (date, Token Name, bKash number, receivable amount columns). Sheet access still not shared, so the admin panel copy includes those columns plus coins, name, WhatsApp, and a screenshot-link column — yes, the screenshot can go in the Sheet as a clickable link column. Google Sheet stays secret from users.

## Admin lock, weekly reset + daily sheet record (2026-12-08)
- Admin access changed: long-press (press and hold ~0.85s) the logo to open a lock screen with a numeric keypad; the fixed 6-digit PIN the owner chose (three 1s and three 9s) unlocks it. PIN is stored server-side only as a salted, stretched hash; 5 wrong tries lock for 15 minutes. Triple-click entry removed. PIN never shown to users.
- Admin panel redesigned professionally: week banner, stat cards (weekly submissions/coins, pending count+amount, paid count+amount, reset note), search by name/token/number, filter chips (all/today/pending/paid), submissions grouped by date with per-day totals, per-user cards with screenshot thumbnail + zoom, token name, bKash number with copy, WhatsApp number, coins, amount, status badge, paid toggle and delete.
- Weekly reset: the panel keeps only the current week (Saturday–Friday, Asia/Dhaka) together. When a new week starts, the previous week's submissions, screenshots and attempt log are erased automatically (on admin list and on submit); registered accounts stay. Admin can also reset immediately from the panel after copying out.
- Google Sheet is the permanent daily record: each day's rows copy sheet-ready from the panel ("শিটে নিন" per day, or whole week) in columns তারিখ · নাম · টোকেন নেম · বিকাশ নম্বর · প্রাপ্য কয়েন · প্রাপ্য অ্যামাউন্ট · হোয়াটসঅ্যাপ নম্বর · স্ক্রিনশট লিংক · অবস্থা. Sheet access still not shared, so no automatic write into the Sheet yet — copy/paste from the panel is the path until access is given. Google Sheet stays secret from users.

## Admin per-user one-click actions (2026-12-08)
- Each user's admin card is arranged with three large one-click tiles: Token Name (click copies it), bKash number (click copies it), and screenshot with thumbnail (click downloads the image file, named after the token/name and entry date). Copied/downloaded tiles turn green with a check so the admin sees it worked. A separate "বড় করে দেখুন" button still opens the screenshot large for verification, with a download button there too.
