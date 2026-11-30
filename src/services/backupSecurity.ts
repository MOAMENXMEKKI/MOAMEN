import { Preferences } from '@capacitor/preferences';

export type BackupAuthMethod = 'email' | 'phone' | 'google';

export interface ValidationSuccess<T = string> {
  ok: true;
  value: T;
}

export interface ValidationFailure {
  ok: false;
  error: string;
}

export type ValidationResult<T = string> = ValidationSuccess<T> | ValidationFailure;

export interface PreferencesStorageAdapter {
  get(options: { key: string }): Promise<{ value: string | null }>;
  set(options: { key: string; value: string }): Promise<void>;
  remove(options: { key: string }): Promise<void>;
}

export interface QueuedBackupRecord {
  uid: string;
  queuedAt: string;
  authSource: 'js' | 'native';
  payload: unknown;
}

export interface OfflinePinVerifierRecord {
  uid: string;
  salt: string;
  hash: string;
  updatedAt: string;
}

export const PENDING_BACKUP_PREFS_KEY = 'moamen_pending_backup_v1';
export const OFFLINE_PIN_META_PREFS_KEY = 'moamen_pin_verifier_v1';

const DEFAULT_PREFS_ADAPTER: PreferencesStorageAdapter = {
  get: (opts) => Preferences.get(opts),
  set: (opts) => Preferences.set(opts),
  remove: (opts) => Preferences.remove(opts),
};

export function normalizeDigits(raw: string): string {
  return String(raw ?? '')
    .replace(/[٠-٩]/g, (d) => String(d.charCodeAt(0) - 0x0660))
    .replace(/[۰-۹]/g, (d) => String(d.charCodeAt(0) - 0x06f0));
}

export function validateEmailInput(raw: string): ValidationResult {
  const trimmed = String(raw ?? '').trim();
  if (!trimmed) {
    return { ok: false, error: 'الرجاء كتابة البريد الإلكتروني' };
  }
  const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
  if (!emailRegex.test(trimmed)) {
    return { ok: false, error: 'البريد الإلكتروني غير صحيح' };
  }
  return { ok: true, value: trimmed.toLowerCase() };
}

export function validatePasswordInput(raw: string): ValidationResult {
  const pwd = String(raw ?? '');
  if (!pwd.trim()) {
    return { ok: false, error: 'الرجاء كتابة كلمة المرور' };
  }
  if (pwd.length < 6) {
    return { ok: false, error: 'كلمة المرور يجب أن تكون 6 أحرف على الأقل' };
  }
  return { ok: true, value: pwd };
}

export function validatePhonePasswordInput(raw: string): ValidationResult {
  const pwd = normalizeDigits(String(raw ?? ''));
  if (!pwd.trim()) {
    return { ok: false, error: 'الرجاء كتابة كلمة المرور أو الكود' };
  }
  if (pwd.length < 6) {
    return { ok: false, error: 'الكود أو كلمة المرور يجب أن يكون 6 أحرف أو أرقام على الأقل' };
  }
  return { ok: true, value: pwd };
}

export function phoneNumberToAuthEmail(phoneE164: string): string {
  const digits = String(phoneE164 ?? '').replace(/\D/g, '');
  return `phone.${digits}@phone.moamen.app`;
}

export function extractPhoneFromAuthEmail(email: string | null | undefined): string | null {
  if (!email) return null;
  const match = email.trim().match(/^phone\.(\d{8,15})@phone\.moamen\.app$/i);
  return match ? `+${match[1]}` : null;
}

export function normalizeAndValidatePhone(raw: string): ValidationResult {
  const trimmed = normalizeDigits(String(raw ?? '')).trim();
  if (!trimmed) {
    return { ok: false, error: 'الرجاء كتابة رقم الهاتف' };
  }

  let cleaned = trimmed.replace(/[\s\-().]/g, '');
  if (cleaned.startsWith('00')) {
    cleaned = `+${cleaned.slice(2)}`;
  }

  // Normalize Egyptian mobile numbers: 010/011/012/015xxxxxxxx -> +201xxxxxxxxx
  if (/^01[0125]\d{8}$/.test(cleaned)) {
    cleaned = `+20${cleaned.slice(1)}`;
  } else if (/^201[0125]\d{8}$/.test(cleaned)) {
    cleaned = `+${cleaned}`;
  }

  if (!/^\+[1-9]\d{7,14}$/.test(cleaned)) {
    return { ok: false, error: 'رقم الهاتف غير صحيح' };
  }
  return { ok: true, value: cleaned };
}

export function validateOtpInput(raw: string): ValidationResult {
  const normalized = normalizeDigits(String(raw ?? '')).trim();
  if (!normalized) {
    return { ok: false, error: 'الرجاء كتابة الكود' };
  }
  const digitsOnly = normalized.replace(/\s+/g, '');
  if (!/^\d{4,8}$/.test(digitsOnly)) {
    return { ok: false, error: 'كود التحقق غير صحيح' };
  }
  return { ok: true, value: digitsOnly };
}

export function validatePinInput(raw: string): ValidationResult {
  const normalized = normalizeDigits(String(raw ?? '')).trim();
  if (!/^\d{4,6}$/.test(normalized)) {
    return { ok: false, error: 'الرقم السري يجب أن يكون من 4 إلى 6 أرقام' };
  }
  return { ok: true, value: normalized };
}

function bytesToHex(bytes: Uint8Array): string {
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

export function generatePinSalt(): string {
  const buf = new Uint8Array(16);
  globalThis.crypto.getRandomValues(buf);
  return bytesToHex(buf);
}

export async function hashPinWithSalt(pin: string, salt: string): Promise<string> {
  const cleanPin = normalizeDigits(pin).trim();
  const data = new TextEncoder().encode(`${salt}:${cleanPin}`);
  const digest = await globalThis.crypto.subtle.digest('SHA-256', data);
  return bytesToHex(new Uint8Array(digest));
}

function constantTimeEqual(a: string, b: string): boolean {
  if (a.length !== b.length || a.length === 0) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return diff === 0;
}

export async function verifyPinHash(
  pin: string,
  salt: string,
  expectedHash: string
): Promise<boolean> {
  if (!salt || !expectedHash) return false;
  const computed = await hashPinWithSalt(pin, salt);
  return constantTimeEqual(computed.toLowerCase(), expectedHash.toLowerCase());
}

export function parseBackupErrorDetails(err: unknown): { code: string; message: string } {
  const rawCode =
    err &&
    typeof err === 'object' &&
    'code' in err &&
    (typeof (err as { code?: unknown }).code === 'string' ||
      typeof (err as { code?: unknown }).code === 'number')
      ? String((err as { code: unknown }).code).trim()
      : '';

  const rawMsg =
    err instanceof Error
      ? err.message
      : err && typeof err === 'object' && 'message' in err && typeof (err as { message?: unknown }).message === 'string'
      ? (err as { message: string }).message
      : String(err ?? '');

  if (rawMsg.startsWith('{')) {
    try {
      const parsed = JSON.parse(rawMsg) as { code?: unknown; error?: unknown; status?: unknown };
      const parsedCode =
        typeof parsed.code === 'string' && parsed.code
          ? parsed.code
          : typeof parsed.status === 'string' && parsed.status
          ? parsed.status
          : rawCode;
      const parsedMsg = typeof parsed.error === 'string' ? parsed.error : rawMsg;
      return { code: parsedCode, message: parsedMsg };
    } catch {
      // Fall through to raw message
    }
  }

  let derivedCode = rawCode;
  if (!derivedCode) {
    const authMatch = rawMsg.match(/(auth\/[a-z0-9-]+|firestore\/[a-z0-9-]+|ERROR_[A-Z0-9_]+)/i);
    if (authMatch) {
      derivedCode = authMatch[1];
    } else {
      const playMatch = rawMsg.match(/\b(10|7|8|12500|12501|12502)\s*:/);
      if (playMatch) {
        derivedCode = playMatch[1];
      }
    }
  } else {
    const cleanTrailing = derivedCode.match(/^(auth\/[a-z0-9-]+|firestore\/[a-z0-9-]+)(?=[:\s]|$)/i);
    if (cleanTrailing) {
      derivedCode = cleanTrailing[1];
    } else {
      const numOnly = derivedCode.match(/^(\d+):?$/);
      if (numOnly) {
        derivedCode = numOnly[1];
      }
    }
  }

  return { code: derivedCode, message: rawMsg };
}

export function isNetworkTransportFailure(err: unknown): boolean {
  const { code, message } = parseBackupErrorDetails(err);
  const codeLower = code.toLowerCase();
  const msgLower = message.toLowerCase();
  return (
    codeLower === 'unavailable' ||
    codeLower === 'firestore/unavailable' ||
    codeLower === 'auth/network-request-failed' ||
    codeLower === 'network-error' ||
    msgLower.includes('auth/network-request-failed') ||
    msgLower.includes('network-request-failed') ||
    msgLower.includes('failed to fetch') ||
    msgLower.includes('networkerror') ||
    msgLower.includes('network error') ||
    msgLower.includes('net::err_') ||
    msgLower.includes('could not reach cloud firestore backend') ||
    msgLower.includes('client is offline') ||
    msgLower.includes('load failed') ||
    msgLower.includes('timeout')
  );
}

export function mapBackupError(err: unknown, isAr = true): string {
  console.error('[Moamen Backup Error]', err);
  const { code, message } = parseBackupErrorDetails(err);
  const codeLower = code.toLowerCase();
  const msgLower = message.toLowerCase();
  const displayCode = code || 'unknown-error';

  if (
    codeLower === 'auth/firebase-not-configured' ||
    msgLower.includes('firebase-not-configured') ||
    msgLower.includes('new_firebase_')
  ) {
    return isAr
      ? `إعدادات Firebase الجديدة غير مكتملة (${displayCode})`
      : `New Firebase configuration is incomplete (${displayCode})`;
  }

  if (
    msgLower.includes('has-been-suspended') ||
    msgLower.includes('has been suspended') ||
    (msgLower.includes('consumer') && msgLower.includes('suspended'))
  ) {
    return isAr
      ? `مشروع Firebase معطّل (${displayCode})`
      : `Firebase project is suspended (${displayCode})`;
  }

  if (
    codeLower === '10' ||
    codeLower === '12500' ||
    msgLower.includes('developer_error') ||
    /\b10\s*:/.test(msgLower)
  ) {
    return isAr
      ? `خطأ إعداد Google Sign-In: تحقق من SHA-1 و Web Client ID (${displayCode})`
      : `Google Sign-In config error: check SHA-1 and Web Client ID (${displayCode})`;
  }

  if (
    codeLower === 'auth/billing-not-enabled' ||
    msgLower.includes('billing_not_enabled') ||
    msgLower.includes('not allowed to use phone auth')
  ) {
    return isAr
      ? `رسائل SMS للهاتف تتطلب تفعيل خطة Blaze في Firebase أو إضافة رقم اختبار (${displayCode})`
      : `Phone SMS requires Firebase Blaze plan or test phone numbers (${displayCode})`;
  }

  if (
    codeLower === 'auth/sms-region-restricted' ||
    msgLower.includes('sms unable to be sent until this region') ||
    (msgLower.includes('region') && msgLower.includes('sms'))
  ) {
    return isAr
      ? `إرسال SMS لمصر (+20) مغلق في Firebase: فعّله من Authentication ← Settings ← SMS region policy (${displayCode})`
      : `SMS sending to this region is restricted in Firebase settings (${displayCode})`;
  }

  if (codeLower === 'auth/quota-exceeded' || msgLower.includes('quota')) {
    return isAr
      ? `تم تجاوز حد رسائل SMS اليومي في Firebase (${displayCode})`
      : `Firebase SMS quota exceeded (${displayCode})`;
  }

  if (
    codeLower === 'auth/phone-verification-failed' ||
    msgLower.includes('phone-verification-failed')
  ) {
    const cleanReason = message.replace(/\s+/g, ' ').trim().slice(0, 120);
    if (cleanReason && cleanReason.toLowerCase() !== 'phone verification failed') {
      return isAr
        ? `تعذر التحقق من الهاتف: ${cleanReason} (${displayCode})`
        : `Phone verification failed: ${cleanReason} (${displayCode})`;
    }
    return isAr
      ? `تعذر التحقق من الهاتف: تحقق من تفعيل Phone و SHA-256 و Play Integrity (${displayCode})`
      : `Phone verification failed: check Phone Auth and SHA-256 (${displayCode})`;
  }

  if (
    codeLower === 'auth/popup-closed-by-user' ||
    codeLower === 'auth/cancelled-popup-request' ||
    codeLower === 'auth/user-cancelled' ||
    codeLower === '12501' ||
    msgLower.includes('getcredentialcancellationexception') ||
    msgLower.includes('popup-closed-by-user') ||
    msgLower.includes('canceled') ||
    msgLower.includes('cancelled')
  ) {
    return isAr
      ? `تم إلغاء العملية (${displayCode})`
      : `Action was cancelled (${displayCode})`;
  }

  if (codeLower === 'auth/not-signed-in' || msgLower.includes('auth/not-signed-in')) {
    return isAr
      ? `يرجى تسجيل الدخول أولاً (${displayCode})`
      : `Please sign in first (${displayCode})`;
  }

  if (codeLower === 'auth/invalid-email' || msgLower.includes('invalid-email')) {
    return isAr
      ? `البريد الإلكتروني غير صحيح (${displayCode})`
      : `Invalid email address (${displayCode})`;
  }

  if (
    codeLower === 'auth/invalid-phone-credentials' ||
    msgLower.includes('invalid-phone-credentials')
  ) {
    return isAr
      ? `رقم الهاتف أو الكود غير صحيح (${displayCode})`
      : `Incorrect phone number or password (${displayCode})`;
  }

  if (
    codeLower === 'auth/phone-already-in-use' ||
    msgLower.includes('phone-already-in-use')
  ) {
    return isAr
      ? `رقم الهاتف مسجل بالفعل — استخدم تسجيل الدخول (${displayCode})`
      : `Phone number already registered — try signing in (${displayCode})`;
  }

  if (
    codeLower === 'auth/user-not-found' ||
    codeLower === 'auth/wrong-password' ||
    codeLower === 'auth/invalid-credential' ||
    codeLower === 'auth/invalid-login-credentials' ||
    msgLower.includes('invalid-credential') ||
    msgLower.includes('wrong-password') ||
    msgLower.includes('user-not-found')
  ) {
    return isAr
      ? `البريد الإلكتروني أو كلمة المرور غير صحيحة (${displayCode})`
      : `Incorrect email or password (${displayCode})`;
  }

  if (codeLower === 'auth/email-already-in-use' || msgLower.includes('email-already-in-use')) {
    return isAr
      ? `هذا البريد مسجل بالفعل — استخدم تسجيل الدخول (${displayCode})`
      : `Email already registered — try signing in (${displayCode})`;
  }

  if (codeLower === 'auth/weak-password' || msgLower.includes('weak-password')) {
    return isAr
      ? `كلمة المرور ضعيفة (6 أحرف على الأقل) (${displayCode})`
      : `Password is too weak (${displayCode})`;
  }

  if (codeLower === 'auth/invalid-phone-number' || msgLower.includes('invalid-phone-number')) {
    return isAr
      ? `رقم الهاتف غير صحيح (${displayCode})`
      : `Invalid phone number (${displayCode})`;
  }

  if (
    codeLower === 'auth/invalid-verification-code' ||
    codeLower === 'error_invalid_verification_code' ||
    msgLower.includes('invalid-verification-code')
  ) {
    return isAr
      ? `كود التحقق غير صحيح (${displayCode})`
      : `Invalid verification code (${displayCode})`;
  }

  if (
    codeLower === 'auth/code-expired' ||
    codeLower === 'auth/session-expired' ||
    msgLower.includes('code-expired') ||
    msgLower.includes('session-expired')
  ) {
    return isAr
      ? `انتهت صلاحية الكود، أعد إرسال كود جديد (${displayCode})`
      : `Verification code expired (${displayCode})`;
  }

  if (
    codeLower === 'auth/too-many-requests' ||
    codeLower === 'error_too_many_requests' ||
    msgLower.includes('too-many-requests')
  ) {
    return isAr
      ? `محاولات كثيرة، انتظر قليلاً ثم أعد المحاولة (${displayCode})`
      : `Too many requests, retry later (${displayCode})`;
  }

  if (
    codeLower === 'auth/operation-not-allowed' ||
    msgLower.includes('operation-not-allowed')
  ) {
    return isAr
      ? `طريقة الدخول غير مفعّلة في Firebase (${displayCode})`
      : `Sign-in method disabled in Firebase (${displayCode})`;
  }

  if (
    codeLower === 'auth/captcha-check-failed' ||
    codeLower === 'auth/missing-client-identifier' ||
    codeLower === 'auth/app-not-authorized' ||
    msgLower.includes('sha-1') ||
    msgLower.includes('sha1') ||
    msgLower.includes('sha-256') ||
    msgLower.includes('sha256') ||
    msgLower.includes('play_integrity') ||
    msgLower.includes('play integrity') ||
    msgLower.includes('app-not-authorized') ||
    msgLower.includes('captcha-check-failed')
  ) {
    const cleanReason = message.replace(/\s+/g, ' ').trim().slice(0, 110);
    return isAr
      ? `تعذر التحقق من تطبيق Android (SHA-256 / Play Integrity): ${cleanReason || 'تحقق من بصمات التطبيق في Firebase'} (${displayCode})`
      : `App verification failed (SHA-256 / Play Integrity): ${cleanReason || 'check Firebase fingerprints'} (${displayCode})`;
  }

  if (
    codeLower === 'permission-denied' ||
    codeLower === 'firestore/permission-denied' ||
    codeLower === 'auth/permission-denied' ||
    msgLower.includes('missing or insufficient permissions') ||
    msgLower.includes('permission-denied')
  ) {
    return isAr
      ? `فشل الحفظ (${displayCode})`
      : `Permission denied (${displayCode})`;
  }

  if (
    codeLower === 'unauthenticated' ||
    codeLower === 'firestore/unauthenticated' ||
    msgLower.includes('unauthenticated')
  ) {
    return isAr
      ? `انتهت جلسة الدخول، يرجى تسجيل الدخول مجدداً (${displayCode})`
      : `Session expired, please sign in again (${displayCode})`;
  }

  if (isNetworkTransportFailure(err)) {
    return isAr
      ? `فشل الاتصال بالخادم (${displayCode})`
      : `Network request failed (${displayCode})`;
  }

  const conciseDetail =
    code || (message ? message.replace(/\s+/g, ' ').trim().slice(0, 72) : 'unknown-error');
  return isAr ? `فشل العملية (${conciseDetail})` : `Operation failed (${conciseDetail})`;
}

export async function saveQueuedBackupToPreferences(
  record: QueuedBackupRecord,
  storage: PreferencesStorageAdapter = DEFAULT_PREFS_ADAPTER
): Promise<void> {
  await storage.set({
    key: PENDING_BACKUP_PREFS_KEY,
    value: JSON.stringify(record),
  });
}

export async function getQueuedBackupFromPreferences(
  storage: PreferencesStorageAdapter = DEFAULT_PREFS_ADAPTER
): Promise<QueuedBackupRecord | null> {
  try {
    const res = await storage.get({ key: PENDING_BACKUP_PREFS_KEY });
    if (!res.value) return null;
    const parsed = JSON.parse(res.value) as Partial<QueuedBackupRecord>;
    if (!parsed || typeof parsed.uid !== 'string' || !parsed.payload) return null;
    return {
      uid: parsed.uid,
      queuedAt: typeof parsed.queuedAt === 'string' ? parsed.queuedAt : new Date().toISOString(),
      authSource: parsed.authSource === 'native' ? 'native' : 'js',
      payload: parsed.payload,
    };
  } catch (err) {
    console.error('[Moamen Backup] Failed reading queued backup from Preferences:', err);
    return null;
  }
}

export async function clearQueuedBackupFromPreferences(
  storage: PreferencesStorageAdapter = DEFAULT_PREFS_ADAPTER
): Promise<void> {
  await storage.remove({ key: PENDING_BACKUP_PREFS_KEY });
}

export async function cachePinVerifierForOffline(
  uid: string,
  salt: string,
  hash: string,
  storage: PreferencesStorageAdapter = DEFAULT_PREFS_ADAPTER
): Promise<void> {
  const payload: OfflinePinVerifierRecord = {
    uid,
    salt,
    hash,
    updatedAt: new Date().toISOString(),
  };
  await storage.set({
    key: OFFLINE_PIN_META_PREFS_KEY,
    value: JSON.stringify(payload),
  });
}

export async function getCachedPinVerifierForOffline(
  uid: string,
  storage: PreferencesStorageAdapter = DEFAULT_PREFS_ADAPTER
): Promise<{ salt: string; hash: string } | null> {
  try {
    const res = await storage.get({ key: OFFLINE_PIN_META_PREFS_KEY });
    if (!res.value) return null;
    const parsed = JSON.parse(res.value) as Partial<OfflinePinVerifierRecord>;
    if (!parsed || parsed.uid !== uid || !parsed.salt || !parsed.hash) return null;
    return { salt: parsed.salt, hash: parsed.hash };
  } catch {
    return null;
  }
}

export async function clearCachedPinVerifier(
  storage: PreferencesStorageAdapter = DEFAULT_PREFS_ADAPTER
): Promise<void> {
  await storage.remove({ key: OFFLINE_PIN_META_PREFS_KEY });
}
