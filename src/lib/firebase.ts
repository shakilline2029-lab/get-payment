// Firebase setup — config comes ONLY from VITE_FIREBASE_* environment
// variables. No key is ever hard-coded here. If the variables are missing
// (for example a local build without a .env file), the app still builds
// and shows a setup message instead of crashing.
//
// Required variables (names only — values are supplied by the owner as
// clean text and set in Vercel, never committed):
//   VITE_FIREBASE_API_KEY
//   VITE_FIREBASE_AUTH_DOMAIN
//   VITE_FIREBASE_PROJECT_ID
//   VITE_FIREBASE_STORAGE_BUCKET
//   VITE_FIREBASE_MESSAGING_SENDER_ID
//   VITE_FIREBASE_APP_ID
//   VITE_FIREBASE_MEASUREMENT_ID
import { initializeApp, getApps, getApp, type FirebaseApp } from "firebase/app";
import {
  getAuth,
  signInAnonymously,
  type Auth,
} from "firebase/auth";
import { getFirestore, type Firestore } from "firebase/firestore";

const env = import.meta.env;

export const FIREBASE_CONFIGURED = Boolean(
  env.VITE_FIREBASE_API_KEY &&
    env.VITE_FIREBASE_AUTH_DOMAIN &&
    env.VITE_FIREBASE_PROJECT_ID &&
    env.VITE_FIREBASE_APP_ID,
);

let app: FirebaseApp | null = null;
let auth: Auth | null = null;
let db: Firestore | null = null;

export function getFirebase(): { app: FirebaseApp; auth: Auth; db: Firestore } | null {
  if (!FIREBASE_CONFIGURED) return null;
  if (!app) {
    app =
      getApps().length > 0
        ? getApp()
        : initializeApp({
            apiKey: env.VITE_FIREBASE_API_KEY as string,
            authDomain: env.VITE_FIREBASE_AUTH_DOMAIN as string,
            projectId: env.VITE_FIREBASE_PROJECT_ID as string,
            storageBucket: env.VITE_FIREBASE_STORAGE_BUCKET as string,
            messagingSenderId: env.VITE_FIREBASE_MESSAGING_SENDER_ID as string,
            appId: env.VITE_FIREBASE_APP_ID as string,
            measurementId: env.VITE_FIREBASE_MEASUREMENT_ID as string,
          });
    auth = getAuth(app);
    db = getFirestore(app);
  }
  return { app, auth: auth as Auth, db: db as Firestore };
}

/** Signs the device in anonymously (no password, no personal data) and
 *  returns its stable anonymous uid. That uid is the device's identity:
 *  the account document id and the credential that owns submissions. */
let authPromise: Promise<string> | null = null;

export function ensureAuth(): Promise<string> {
  if (authPromise) return authPromise;
  authPromise = (async () => {
    const fb = getFirebase();
    if (!fb) throw new Error("firebase_not_configured");
    if (fb.auth.currentUser) return fb.auth.currentUser.uid;
    const cred = await signInAnonymously(fb.auth);
    return cred.user.uid;
  })().catch((err) => {
    authPromise = null;
    throw err;
  });
  return authPromise;
}

export function requireDb(): Firestore {
  const fb = getFirebase();
  if (!fb) throw new Error("firebase_not_configured");
  return fb.db;
}
