import { Capacitor, PluginListenerHandle } from '@capacitor/core';
import {
  FirebaseAuthentication,
  User as NativeFirebaseUser,
} from '@capacitor-firebase/authentication';
import { initializeApp } from 'firebase/app';
import {
  ConfirmationResult,
  createUserWithEmailAndPassword,
  getAuth,
  getRedirectResult,
  GoogleAuthProvider,
  onAuthStateChanged,
  RecaptchaVerifier,
  signInWithCredential,
  signInWithEmailAndPassword,
  signInWithPhoneNumber,
  signInWithPopup,
  signInWithRedirect,
  signOut,
  User,
} from 'firebase/auth';
import { getFirestore } from 'firebase/firestore';
import firebaseConfig from '../firebase-applet-config.json';
import {
  extractPhoneFromAuthEmail,
  phoneNumberToAuthEmail,
} from './services/backupSecurity';

const resolvedDatabaseId =
  firebaseConfig.firestoreDatabaseId &&
  !firebaseConfig.firestoreDatabaseId.startsWith('NEW_FIREBASE_')
    ? firebaseConfig.firestoreDatabaseId
    : '(default)';

const app = initializeApp(firebaseConfig);
export const db = getFirestore(app, resolvedDatabaseId);
export const auth = getAuth(app);

function isPlaceholderValue(val: unknown): boolean {
  return typeof val !== 'string' || !val.trim() || val.trim().startsWith('NEW_FIREBASE_');
}

export function isFirebaseConfigured(): boolean {
  return (
    !isPlaceholderValue(firebaseConfig.projectId) &&
    !isPlaceholderValue(firebaseConfig.apiKey) &&
    !isPlaceholderValue(firebaseConfig.appId)
  );
}

export function assertFirebaseConfigured(): void {
  if (!isFirebaseConfigured()) {
    const err = new Error(
      'New Firebase configuration is incomplete. Replace NEW_FIREBASE_* placeholders in firebase-applet-config.json and google-services.json.'
    ) as Error & { code: string };
    err.code = 'auth/firebase-not-configured';
    throw err;
  }
}

export interface BackupAuthUser {
  uid: string;
  email: string | null;
  phoneNumber: string | null;
  displayName: string | null;
  providerId: string | null;
  authSource: 'js' | 'native';
}

export interface PhoneOtpSession {
  mode: 'native' | 'web';
  phoneNumber: string;
  verificationId?: string;
  confirmationResult?: ConfirmationResult;
  autoVerifiedUser?: BackupAuthUser | null;
}

export function toBackupAuthUser(user: User | null): BackupAuthUser | null {
  if (!user) return null;
  const syntheticPhone = extractPhoneFromAuthEmail(user.email);
  if (syntheticPhone) {
    return {
      uid: user.uid,
      email: null,
      phoneNumber: syntheticPhone,
      displayName: user.displayName || null,
      providerId: 'phone',
      authSource: 'js',
    };
  }
  const primaryProvider = user.providerData?.[0]?.providerId || null;
  return {
    uid: user.uid,
    email: user.email || null,
    phoneNumber: user.phoneNumber || null,
    displayName: user.displayName || null,
    providerId: primaryProvider,
    authSource: 'js',
  };
}

export function nativeToBackupAuthUser(
  user: NativeFirebaseUser | null | undefined
): BackupAuthUser | null {
  if (!user || !user.uid) return null;
  const primaryProvider = user.providerData?.[0]?.providerId || (user.phoneNumber ? 'phone' : null);
  return {
    uid: user.uid,
    email: user.email || null,
    phoneNumber: user.phoneNumber || null,
    displayName: user.displayName || null,
    providerId: primaryProvider,
    authSource: 'native',
  };
}

export function isNativeCapacitorPlatform(): boolean {
  return Capacitor.isNativePlatform();
}

export function subscribeBackupAuthState(
  onChange: (user: BackupAuthUser | null) => void
): () => void {
  let active = true;
  let jsUser: BackupAuthUser | null = toBackupAuthUser(auth.currentUser);
  let nativeUser: BackupAuthUser | null = null;
  let nativeListener: PluginListenerHandle | null = null;

  const emitResolved = () => {
    if (!active) return;
    onChange(jsUser || nativeUser || null);
  };

  const unsubJs = onAuthStateChanged(auth, (user) => {
    jsUser = toBackupAuthUser(user);
    emitResolved();
  });

  if (Capacitor.isNativePlatform() && isFirebaseConfigured()) {
    FirebaseAuthentication.getCurrentUser()
      .then((res) => {
        nativeUser = nativeToBackupAuthUser(res.user);
        emitResolved();
      })
      .catch((err) => {
        console.error('[Moamen Auth] Native getCurrentUser failed:', err);
      });

    FirebaseAuthentication.addListener('authStateChange', (event) => {
      nativeUser = nativeToBackupAuthUser(event.user);
      emitResolved();
    })
      .then((handle) => {
        if (!active) {
          void handle.remove();
        } else {
          nativeListener = handle;
        }
      })
      .catch((err) => {
        console.error('[Moamen Auth] Native authStateChange listener failed:', err);
      });
  }

  return () => {
    active = false;
    unsubJs();
    if (nativeListener) {
      void nativeListener.remove().catch(() => {});
    }
  };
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

function createCodedError(code: string, message: string): Error & { code: string } {
  const err = new Error(message) as Error & { code: string };
  err.code = code;
  return err;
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

export async function signInWithBackupEmailPassword(
  email: string,
  password: string
): Promise<BackupAuthUser> {
  assertFirebaseConfigured();
  if (Capacitor.isNativePlatform()) {
    await FirebaseAuthentication.signOut().catch(() => {});
  }
  const cred = await signInWithEmailAndPassword(auth, email, password);
  const mapped = toBackupAuthUser(cred.user);
  if (!mapped) throw createCodedError('auth/not-signed-in', 'No user returned after email sign-in');
  return mapped;
}

export async function signUpWithBackupEmailPassword(
  email: string,
  password: string
): Promise<BackupAuthUser> {
  assertFirebaseConfigured();
  if (Capacitor.isNativePlatform()) {
    await FirebaseAuthentication.signOut().catch(() => {});
  }
  const cred = await createUserWithEmailAndPassword(auth, email, password);
  const mapped = toBackupAuthUser(cred.user);
  if (!mapped) throw createCodedError('auth/not-signed-in', 'No user returned after sign-up');
  return mapped;
}

function mapPhonePasswordAuthError(err: unknown): never {
  const code = getErrorCode(err).toLowerCase();
  const msg = getErrorMessage(err);
  if (code === 'auth/email-already-in-use' || msg.toLowerCase().includes('email-already-in-use')) {
    throw createCodedError('auth/phone-already-in-use', msg);
  }
  if (
    code === 'auth/user-not-found' ||
    code === 'auth/wrong-password' ||
    code === 'auth/invalid-credential' ||
    code === 'auth/invalid-login-credentials'
  ) {
    throw createCodedError('auth/invalid-phone-credentials', msg);
  }
  throw err;
}

export async function signInWithBackupPhonePassword(
  phoneE164: string,
  password: string
): Promise<BackupAuthUser> {
  assertFirebaseConfigured();
  if (Capacitor.isNativePlatform()) {
    await FirebaseAuthentication.signOut().catch(() => {});
  }
  const syntheticEmail = phoneNumberToAuthEmail(phoneE164);
  try {
    const cred = await signInWithEmailAndPassword(auth, syntheticEmail, password);
    const mapped = toBackupAuthUser(cred.user);
    if (!mapped) throw createCodedError('auth/not-signed-in', 'No user returned after phone sign-in');
    return mapped;
  } catch (err) {
    mapPhonePasswordAuthError(err);
  }
}

export async function signUpWithBackupPhonePassword(
  phoneE164: string,
  password: string
): Promise<BackupAuthUser> {
  assertFirebaseConfigured();
  if (Capacitor.isNativePlatform()) {
    await FirebaseAuthentication.signOut().catch(() => {});
  }
  const syntheticEmail = phoneNumberToAuthEmail(phoneE164);
  try {
    const cred = await createUserWithEmailAndPassword(auth, syntheticEmail, password);
    const mapped = toBackupAuthUser(cred.user);
    if (!mapped) throw createCodedError('auth/not-signed-in', 'No user returned after phone sign-up');
    return mapped;
  } catch (err) {
    mapPhonePasswordAuthError(err);
  }
}

let activeWebRecaptcha: RecaptchaVerifier | null = null;

function clearWebRecaptcha(): void {
  if (activeWebRecaptcha) {
    try {
      activeWebRecaptcha.clear();
    } catch {
      // Ignore clear error
    }
    activeWebRecaptcha = null;
  }
}

export async function sendPhoneOtpForBackup(
  phoneE164: string,
  recaptchaContainerId = 'moamen-phone-recaptcha'
): Promise<PhoneOtpSession> {
  assertFirebaseConfigured();
  if (Capacitor.isNativePlatform()) {
    // Prevent mixed JS/Native sessions when switching to native Phone Auth
    if (auth.currentUser) {
      await signOut(auth).catch(() => {});
    }

    return new Promise<PhoneOtpSession>((resolve, reject) => {
      let settled = false;
      const handles: PluginListenerHandle[] = [];
      let timerId: ReturnType<typeof setTimeout> | null = null;

      const cleanup = () => {
        if (timerId !== null) {
          clearTimeout(timerId);
          timerId = null;
        }
        for (const h of handles) {
          void h.remove().catch(() => {});
        }
        handles.length = 0;
      };

      const finishResolve = (session: PhoneOtpSession) => {
        if (settled) return;
        settled = true;
        cleanup();
        resolve(session);
      };

      const finishReject = (err: unknown) => {
        if (settled) return;
        settled = true;
        cleanup();
        reject(err);
      };

      timerId = setTimeout(() => {
        finishReject(createCodedError('auth/timeout', 'Phone verification timed out.'));
      }, 60_000);

      (async () => {
        try {
          handles.push(
            await FirebaseAuthentication.addListener('phoneCodeSent', (event) => {
              finishResolve({
                mode: 'native',
                phoneNumber: phoneE164,
                verificationId: event.verificationId,
              });
            })
          );

          handles.push(
            await FirebaseAuthentication.addListener('phoneVerificationCompleted', (event) => {
              const autoUser = nativeToBackupAuthUser(event.user);
              if (autoUser) {
                finishResolve({
                  mode: 'native',
                  phoneNumber: phoneE164,
                  autoVerifiedUser: autoUser,
                });
              }
            })
          );

          handles.push(
            await FirebaseAuthentication.addListener('phoneVerificationFailed', (event) => {
              const rawMsg = event?.message || 'Phone verification failed';
              const lower = rawMsg.toLowerCase();
              const inferredCode =
                lower.includes('billing_not_enabled') ||
                lower.includes('billing') ||
                lower.includes('not allowed to use phone auth')
                  ? 'auth/billing-not-enabled'
                  : lower.includes('region') ||
                    lower.includes('geographical') ||
                    lower.includes('sms unable to be sent')
                  ? 'auth/sms-region-restricted'
                  : lower.includes('quota')
                  ? 'auth/quota-exceeded'
                  : lower.includes('too many')
                  ? 'auth/too-many-requests'
                  : lower.includes('invalid') && lower.includes('phone')
                  ? 'auth/invalid-phone-number'
                  : lower.includes('app identifier') ||
                    lower.includes('play_integrity') ||
                    lower.includes('play integrity') ||
                    lower.includes('invalid-app-credential') ||
                    lower.includes('invalid app credential') ||
                    lower.includes('recaptcha') ||
                    lower.includes('captcha')
                  ? 'auth/captcha-check-failed'
                  : lower.includes('not authorized') || lower.includes('sha') || lower.includes('17028')
                  ? 'auth/app-not-authorized'
                  : lower.includes('network')
                  ? 'auth/network-request-failed'
                  : 'auth/phone-verification-failed';
              finishReject(createCodedError(inferredCode, rawMsg));
            })
          );

          await FirebaseAuthentication.signInWithPhoneNumber({
            phoneNumber: phoneE164,
          });
        } catch (err) {
          finishReject(err);
        }
      })();
    });
  }

  // Web fallback: invisible reCAPTCHA + signInWithPhoneNumber
  clearWebRecaptcha();
  const container =
    typeof document !== 'undefined' ? document.getElementById(recaptchaContainerId) : null;
  if (!container) {
    throw createCodedError(
      'auth/recaptcha-container-missing',
      `Missing reCAPTCHA container #${recaptchaContainerId}`
    );
  }

  try {
    activeWebRecaptcha = new RecaptchaVerifier(auth, container, {
      size: 'invisible',
    });
    const confirmationResult = await signInWithPhoneNumber(auth, phoneE164, activeWebRecaptcha);
    return {
      mode: 'web',
      phoneNumber: phoneE164,
      confirmationResult,
    };
  } catch (err) {
    clearWebRecaptcha();
    throw err;
  }
}

export async function verifyPhoneOtpForBackup(
  session: PhoneOtpSession,
  otpCode: string
): Promise<BackupAuthUser> {
  if (session.autoVerifiedUser) {
    return session.autoVerifiedUser;
  }

  if (session.mode === 'native') {
    if (!session.verificationId) {
      throw createCodedError('auth/missing-verification-id', 'Missing verificationId for OTP.');
    }
    const result = await FirebaseAuthentication.confirmVerificationCode({
      verificationId: session.verificationId,
      verificationCode: otpCode,
    });
    const mapped = nativeToBackupAuthUser(result.user);
    if (!mapped) {
      const current = await FirebaseAuthentication.getCurrentUser().catch(() => ({ user: null }));
      const fallbackUser = nativeToBackupAuthUser(current.user);
      if (fallbackUser) return fallbackUser;
      throw createCodedError('auth/not-signed-in', 'Native phone sign-in returned no user.');
    }
    return mapped;
  }

  if (!session.confirmationResult) {
    throw createCodedError('auth/missing-confirmation-result', 'Missing web OTP confirmation.');
  }
  const cred = await session.confirmationResult.confirm(otpCode);
  clearWebRecaptcha();
  const mapped = toBackupAuthUser(cred.user);
  if (!mapped) {
    throw createCodedError('auth/not-signed-in', 'Phone sign-in returned no user.');
  }
  return mapped;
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
  assertFirebaseConfigured();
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
      const tokenErr = createCodedError(
        'auth/missing-id-token',
        'Google sign-in did not return an ID token.'
      );
      console.error('[Moamen Auth] Native Google Sign-In missing idToken:', nativeResult);
      throw tokenErr;
    }

    try {
      const credential = GoogleAuthProvider.credential(idToken);
      const userCred = await signInWithCredential(auth, credential);
      const mapped = toBackupAuthUser(userCred.user);
      if (!mapped) throw createCodedError('auth/not-signed-in', 'Google signInWithCredential returned null');
      return mapped;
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

export async function getBackupIdToken(uid: string, forceRefresh = false): Promise<string> {
  if (auth.currentUser && auth.currentUser.uid === uid) {
    return auth.currentUser.getIdToken(forceRefresh);
  }
  if (Capacitor.isNativePlatform()) {
    const current = await FirebaseAuthentication.getCurrentUser().catch(() => ({ user: null }));
    if (current.user?.uid === uid) {
      const res = await FirebaseAuthentication.getIdToken({ forceRefresh });
      if (res.token) return res.token;
    }
  }
  throw createCodedError('auth/not-signed-in', 'Active session not found for user');
}

export async function signOutBackupAuth(): Promise<void> {
  clearWebRecaptcha();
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

export const signOutGoogleBackup = signOutBackupAuth;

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
  const thrown = new Error(JSON.stringify(errInfo)) as Error & { code?: string };
  if (errCode) {
    thrown.code = errCode;
  }
  throw thrown;
}
