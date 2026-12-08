# Get Payment — Vercel-ready build (Firebase)

Coin-redemption payout requests. Users register once (name, bKash number,
Token Name, WhatsApp number), type how many coins they earned manually,
attach the History screenshot as proof, see the amount at the fixed rate
(**1,000 coins = ৳10 — nobody can change it**), then send the request to
the admin on WhatsApp. Payment is promised by 8 PM the same day.

This is a standalone **Vite + React + Firebase** app. It replaces the
earlier Hatch-runtime build: Firestore replaces the SQLite database,
Firebase Anonymous Auth replaces device tokens, and screenshots are stored
as compressed base64 inside the Firestore submission document (Firebase
Storage needs a paid Blaze plan, so it is not used).

## Live deployment

Vercel is Git-connected to this repository, so pushing to `main` triggers
a Vercel build. The build needs the Firebase environment variables below
— without them the site builds but shows a "Firebase সেটআপ হয়নি" banner
and cannot save anything.

## Setup — Firebase environment variables (names only)

In Vercel: Project → Settings → Environment Variables. Set these names
(values come from the Firebase console: Project settings → Your apps →
Web app — send them as **clean text**, never as a screenshot, so every
character is exact):

- `VITE_FIREBASE_API_KEY`
- `VITE_FIREBASE_AUTH_DOMAIN`
- `VITE_FIREBASE_PROJECT_ID`
- `VITE_FIREBASE_STORAGE_BUCKET`
- `VITE_FIREBASE_MESSAGING_SENDER_ID`
- `VITE_FIREBASE_APP_ID`
- `VITE_FIREBASE_MEASUREMENT_ID`

For local development, copy `.env.example` to `.env` and fill the values.
`.env` is git-ignored and must never be committed.

Firebase project requirements (already done in the `get-payment`
project): Firestore Database in **test mode** (publish the rules in
`firestore.rules` before sharing the live link — see below), and
**Anonymous Authentication enabled**.

## Firestore rules — publish before sharing the link

`firestore.rules` is included in this repo. Publish it from the Firebase
console (Firestore → Rules) or with the Firebase CLI
(`firebase deploy --only firestore:rules`).

- Accounts are readable/writable only by the anonymous device that owns
  them (document id == auth uid).
- Submissions can only be *created* for the creator's own account.
- Reads and admin writes (mark paid / delete) are allowed for any
  signed-in device, because the admin panel runs on the owner's phone
  under a different anonymous uid and the admin PIN gate lives in the
  app. This is the known tradeoff of a serverless port: the duplicate
  checks, attempt logging, PIN hash and lockout logic are all preserved,
  but their enforcement now depends on Firestore rules instead of a
  trusted server. For full server-grade admin enforcement, move admin
  actions to Cloud Functions (requires a Blaze plan) in a later step.

## How it works

- **Manual coin entry (primary):** the user types the coin count; the
  screenshot is proof only and is not shown big. A Gemini API setup
  place is reserved in the admin panel for later — it is not needed now.
- **Calculation:** futuristic 3D animation — coins × ৳10 / 1,000 — then a
  card with the receivable amount, coin count and saved bKash number.
  Only the bKash number and Token Name are editable on that card.
  Nagad is kept in the backend account record only and is **never**
  shown as a UI option.
- **Send Payment Request:** saves the card edits first, then opens the
  admin WhatsApp (01902-078035) with the pre-filled formatted request.
- **Anti-cheat (same as the original):** the same screenshot image
  (SHA-256 of its bytes) can never be submitted twice; the same
  day + coin count is blocked for the same account, token name or bKash
  number; 5 failed attempts within an hour for one number blocks
  further tries; every attempt is logged and flagged attempts are shown
  in the admin panel.
- **Screenshot storage tradeoff:** screenshots are downscaled
  progressively (1080px → 720px → 480px) so the submission document
  stays under Firestore's 1 MiB limit. A screenshot that still does
  not fit is rejected with a clear message instead of being lost.
- **Admin panel:** long-press the logo (850 ms) to open the lock
  screen, then the owner's fixed 6-digit PIN (stored only as a salted
  hash in the code; the PIN value itself is nowhere in this repo).
  5 wrong tries lock the panel for 15 minutes. The panel shows
  screenshots, token name and bKash number per user — click the token
  name or bKash number to copy it, click the screenshot to download
  it — plus sheet-ready daily copy (date, name, token name, bKash
  number, coins, amount, WhatsApp, screenshot link) for the Google
  Sheet. The panel keeps one week (Saturday–Friday, Dhaka) together
  and resets every week; accounts stay, so users never re-register.

## Local development

```bash
npm install
cp .env.example .env   # fill the Firebase values
npm run dev            # http://localhost:5173
npm run build          # typecheck + production build into dist/
npm run preview        # serve the production build locally
```

## Legacy files

The repository previously held the Hatch-runtime source (`client/`,
`server/`, `drizzle/`, `space.json`, `bun.lock`, …). Those files are
**not used** by this Vercel build — the app now lives at the repository
root (`src/`, `index.html`, `package.json`) — but they could not be
deleted through the GitHub connector's snapshot push, so they remain in
the repo as history. They can be removed later with a normal git
operation if desired.
