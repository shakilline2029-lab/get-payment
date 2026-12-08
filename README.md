# Get Payment

Coin-redemption web app: users register once (name, bKash number, Token Name,
WhatsApp number), type how many coins they earned, attach their History
screenshot as proof, and send a payment request to the admin on WhatsApp
(01902-078035). Fixed rate: **1,000 coins = ৳10**. Payment promised by 8 PM
the same day.

Admin panel: long-press the logo, enter the 6-digit PIN. It shows the week's
submissions (Saturday–Friday, Asia/Dhaka) with screenshots, token names and
bKash numbers (click to copy), marks paid, and copies sheet-ready rows for the
daily Google Sheet record.

## Source layout

- `client/` — React + TypeScript front end (`client/src/App.tsx`)
- `server/` — server actions (`server/src/actions.ts`, schema in
  `server/src/schema.ts`)
- `drizzle/` — SQL migrations for the submissions/accounts data model
- `space.json` — app metadata (name, slug, entry point)

## Current status

This source was built as a Hatch TypeScript space: the server actions use the
Hatch space runtime (`@hatch/space-sdk`, its database and blob storage), so
this snapshot **does not run on Vercel as-is**. The live deployment target is
Vercel + Firebase (Firestore + Anonymous Auth); that port — replacing the
Hatch runtime data layer with Firebase and Vercel serverless functions — is
still to be done before the Vercel deployment can serve the app.

## Deploy (target)

1. Port the server actions to Vercel functions backed by Firebase.
2. Set the Firebase web config as Vercel environment variables
   (`VITE_FIREBASE_API_KEY`, `VITE_FIREBASE_AUTH_DOMAIN`,
   `VITE_FIREBASE_PROJECT_ID`, `VITE_FIREBASE_STORAGE_BUCKET`,
   `VITE_FIREBASE_MESSAGING_SENDER_ID`, `VITE_FIREBASE_APP_ID`,
   `VITE_FIREBASE_MEASUREMENT_ID`).
3. Import this repository in Vercel and deploy.
