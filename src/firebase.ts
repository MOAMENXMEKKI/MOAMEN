import { Capacitor } from '@capacitor/core';
import { FirebaseAuthentication } from '@capacitor-firebase/authentication';
import { initializeApp } from 'firebase/app';
import {
  getAuth,
  getRedirectResult,
  GoogleAuthProvider,
  onAuthStateChanged,
  signInWithCredential,
  signInWithPopup,
  signInWithRedirect,
  signOut,
  User,
} from 'firebase/auth';
import { getFirestore } from 'firebase/firestore';
import firebaseConfig from '../firebase-applet-config.json';

const app = initializeApp(firebaseConfig);
export const db = getFirestore(app, firebaseConfig.firestoreDatabaseId);
export const auth = getAuth(app);

export interface BackupAuthUser {
  uid: string;
  email: string | null;
  displayName: string | null;
}

export function toBackupAuthUser(user: User | null): BackupAuthUser | null {
  if (!user) return null;
  return {
    uid: user.uid,
    email: user.email || null,
    displayName: user.displayName || null,
  };
}

export function isNativeCapacitorPlatform(): boolean {
  return Capacitor.isNativePlatform();
}

export function subscribeBackupAuthState(
  onChange: (user: BackupAuthUser | null) => void
): () => void {
  return onAuthStateChanged(auth, (user) => {
    onChange(toBackupAuthUser(user));
  });
}

function createGoogleProvider(forceSelectAccount: boolean): GoogleAuthProvider {
  const provider = new GoogleAuthProvider();
  provider.addScope('email');
  provider.addScope('profile');
  if (forceSelectAccount) {
    provider.setCustomParameters({ prompt: 'select_account' });
  }
  return provider;
}

function getErrorCode(err: unknown): string {
  if (err && typeof err === 'object' && 'code' in err && typeof (err as { code?: unknown }).code === 'string') {
    return (err as { code: string }).code;
  }
  return '';
}

function getErrorMessage(err: unknown): string {
  if (err instanceof Error) return err.message;
  if (err && typeof err === 'object' && 'message' in err && typeof (err as { message?: unknown }).message === 'string') {
    return (err as { message: string }).message;
  }
  return String(err ?? '');
}

function isUserCancelledError(err: unknown): boolean {
  const code = getErrorCode(err).toLowerCase();
  const msg = getErrorMessage(err).toLowerCase();
  return (
    code === 'auth/popup-closed-by-user' ||
    code === 'auth/cancelled-popup-request' ||
    code === 'auth/user-cancelled' ||
    msg.includes('canceled') ||
    msg.includes('cancelled') ||
    msg.includes('popup-closed-by-user') ||
    msg.includes('getcredentialcancellationexception')
  );
}

function shouldFallbackToLegacyGoogleSignIn(err: unknown): boolean {
  if (isUserCancelledError(err)) return false;
  const msg = getErrorMessage(err).toLowerCase();
  return (
    msg.includes('nocredential') ||
    msg.includes('no credentials available') ||
    msg.includes('getcredentialunsupportedexception') ||
    msg.includes('getcredentialproviderconfigurationexception') ||
    msg.includes('credentialmanager')
  );
}

function shouldFallbackToWebRedirect(err: unknown): boolean {
  const code = getErrorCode(err).toLowerCase();
  const msg = getErrorMessage(err).toLowerCase();
  return (
    code === 'auth/popup-blocked' ||
    code === 'auth/operation-not-supported-in-this-environment' ||
    code === 'auth/web-storage-unsupported' ||
    msg.includes('popup-blocked') ||
    msg.includes('operation-not-supported-in-this-environment')
  );
}

export async function completeWebGoogleRedirectSignIn(): Promise<BackupAuthUser | null> {
  if (Capacitor.isNativePlatform()) {
    return toBackupAuthUser(auth.currentUser);
  }
  try {
    const result = await getRedirectResult(auth);
    return toBackupAuthUser(result?.user || null);
  } catch (err) {
    console.error('[Moamen Auth] Google redirect result failed:', err);
    throw err;
  }
}

export async function signInWithGoogleForBackup(
  forceSelectAccount = false
): Promise<BackupAuthUser | null> {
  if (Capacitor.isNativePlatform()) {
    if (forceSelectAccount) {
      await FirebaseAuthentication.signOut().catch((err) => {
        console.warn('[Moamen Auth] Native signOut before account switch:', err);
      });
    }

    let nativeResult;
    try {
      nativeResult = await FirebaseAuthentication.signInWithGoogle({
        skipNativeAuth: true,
        useCredentialManager: true,
      });
    } catch (err) {
      console.error('[Moamen Auth] Native CredentialManager Google Sign-In failed:', err);
      if (!shouldFallbackToLegacyGoogleSignIn(err)) {
        throw err;
      }
      try {
        nativeResult = await FirebaseAuthentication.signInWithGoogle({
          skipNativeAuth: true,
          useCredentialManager: false,
        });
      } catch (fallbackErr) {
        console.error('[Moamen Auth] Native legacy Google Sign-In failed:', fallbackErr);
        throw fallbackErr;
      }
    }

    const idToken = nativeResult?.credential?.idToken;
    if (!idToken) {
      const tokenErr = new Error('auth/missing-id-token: Google sign-in did not return an ID token.');
      console.error('[Moamen Auth] Native Google Sign-In missing idToken:', nativeResult);
      throw tokenErr;
    }

    try {
      const credential = GoogleAuthProvider.credential(idToken);
      const userCred = await signInWithCredential(auth, credential);
      return toBackupAuthUser(userCred.user);
    } catch (err) {
      console.error('[Moamen Auth] Firebase signInWithCredential failed:', err);
      throw err;
    }
  }

  // Web: prefer signInWithPopup and fall back to signInWithRedirect when popups are blocked/unsupported
  const provider = createGoogleProvider(forceSelectAccount);
  try {
    const userCred = await signInWithPopup(auth, provider);
    return toBackupAuthUser(userCred.user);
  } catch (err) {
    console.error('[Moamen Auth] Web signInWithPopup failed:', err);
    if (shouldFallbackToWebRedirect(err)) {
      try {
        await signInWithRedirect(auth, provider);
        return null;
      } catch (redirectErr) {
        console.error('[Moamen Auth] Web signInWithRedirect fallback failed:', redirectErr);
        throw redirectErr;
      }
    }
    throw err;
  }
}

export async function signOutGoogleBackup(): Promise<void> {
  if (Capacitor.isNativePlatform()) {
    await FirebaseAuthentication.signOut().catch((err) => {
      console.error('[Moamen Auth] Native FirebaseAuthentication.signOut failed:', err);
    });
  }
  try {
    await signOut(auth);
  } catch (err) {
    console.error('[Moamen Auth] Firebase auth signOut failed:', err);
    throw err;
  }
}

export enum OperationType {
  CREATE = 'create',
  UPDATE = 'update',
  DELETE = 'delete',
  LIST = 'list',
  GET = 'get',
  WRITE = 'write',
}

export interface FirestoreErrorInfo {
  error: string;
  code?: string;
  operationType: OperationType;
  path: string | null;
  authInfo: {
    userId?: string | null;
    email?: string | null;
    emailVerified?: boolean | null;
    isAnonymous?: boolean | null;
    tenantId?: string | null;
    providerInfo?: {
      providerId?: string | null;
      email?: string | null;
    }[];
  };
}

export function handleFirestoreError(
  error: unknown,
  operationType: OperationType,
  path: string | null
): never {
  const errCode = getErrorCode(error) || undefined;
  const errMessage = getErrorMessage(error);
  const errInfo: FirestoreErrorInfo = {
    error: errMessage,
    ...(errCode ? { code: errCode } : {}),
    authInfo: {
      userId: auth.currentUser?.uid,
      email: auth.currentUser?.email,
      emailVerified: auth.currentUser?.emailVerified,
      isAnonymous: auth.currentUser?.isAnonymous,
      tenantId: auth.currentUser?.tenantId,
      providerInfo:
        auth.currentUser?.providerData?.map((provider) => ({
          providerId: provider.providerId,
          email: provider.email,
        })) || [],
    },
    operationType,
    path,
  };
  console.error('Firestore Error:', errCode || '', errMessage, error, JSON.stringify(errInfo));
  throw new Error(JSON.stringify(errInfo));
}
