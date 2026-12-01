import { ChangeEvent, FormEvent, useEffect, useRef, useState } from 'react';
import {
  CheckCircle2,
  CloudCheck,
  Clock,
  Eye,
  EyeOff,
  KeyRound,
  Lock,
  LogOut,
  Mail,
  Phone,
  RefreshCw,
  ShieldCheck,
  WifiOff,
} from 'lucide-react';
import { IconStyleId } from '../data/customization';
import { AppLanguage, ThemeConfig } from '../data/themes';
import { BackupAuthUser } from '../firebase';
import {
  BackupAuthMethod,
  mapBackupError,
  normalizeAndValidatePhone,
  QueuedBackupRecord,
  validateEmailInput,
  validatePasswordInput,
  validatePhonePasswordInput,
  validatePinInput,
} from '../services/backupSecurity';
import { exportFullBackupJSON } from '../services/debtService';
import { DebtRecord, exportDebtsToCSV, UserProfile, WalletRecord } from '../types/debt';
import { AppIcon } from './AppIcon';

interface BackupFilesPanelProps {
  backupUser: BackupAuthUser | null;
  rememberedMethod: BackupAuthMethod;
  autoBackupEnabled: boolean;
  lastBackupAt: string | null;
  backupBusy: boolean;
  pinConfigured: boolean | null;
  pendingQueuedBackup: QueuedBackupRecord | null;
  profile: UserProfile;
  debts: DebtRecord[];
  wallets: WalletRecord[];
  theme: ThemeConfig;
  lang: AppLanguage;
  settingsIconStyle: IconStyleId;
  onToast: (msg: string) => void;
  onRememberMethod: (method: BackupAuthMethod) => void;
  onEmailSignIn: (email: string, password: string) => Promise<{ restored: boolean }>;
  onEmailSignUp: (email: string, password: string) => Promise<{ restored: boolean }>;
  onPhoneSignIn: (phoneE164: string, password: string) => Promise<{ restored: boolean }>;
  onPhoneSignUp: (phoneE164: string, password: string) => Promise<{ restored: boolean }>;
  onSignInWithGoogle: () => Promise<{ email: string | null; restored: boolean } | null>;
  onSwitchAccount: () => Promise<void>;
  onSignOut: () => Promise<void>;
  onCreatePin: (newPin: string) => Promise<void>;
  onVerifyPin: (pin: string) => Promise<boolean>;
  onChangePin: (currentPin: string, newPin: string) => Promise<boolean>;
  onToggleAutoBackup: (enabled: boolean) => void;
  onBackupNow: () => Promise<{ status: 'synced' | 'queued'; message: string }>;
  onRestoreFromCloud: () => Promise<boolean>;
  onRestoreJsonFile: (
    rawJsonText: string
  ) => Promise<{ importedDebts: number; importedWallets: number }>;
}

function formatBackupTime(iso: string | null, lang: AppLanguage): string | null {
  if (!iso) return null;
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return null;
  return new Intl.DateTimeFormat(lang === 'ar' ? 'ar-EG' : 'en-US', {
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  }).format(date);
}

export function BackupFilesPanel({
  backupUser,
  rememberedMethod,
  autoBackupEnabled,
  lastBackupAt,
  backupBusy,
  pinConfigured,
  pendingQueuedBackup,
  profile,
  debts,
  wallets,
  theme,
  lang,
  settingsIconStyle,
  onToast,
  onRememberMethod,
  onEmailSignIn,
  onEmailSignUp,
  onPhoneSignIn,
  onPhoneSignUp,
  onSignInWithGoogle,
  onSwitchAccount,
  onSignOut,
  onCreatePin,
  onVerifyPin,
  onChangePin,
  onToggleAutoBackup,
  onBackupNow,
  onRestoreFromCloud,
  onRestoreJsonFile,
}: BackupFilesPanelProps) {
  const isAr = lang === 'ar';
  const [authMethod, setAuthMethod] = useState<BackupAuthMethod>(rememberedMethod || 'email');
  const [emailMode, setEmailMode] = useState<'signin' | 'signup'>('signin');
  const [emailInput, setEmailInput] = useState('');
  const [passwordInput, setPasswordInput] = useState('');
  const [showPassword, setShowPassword] = useState(false);

  const [phoneMode, setPhoneMode] = useState<'signin' | 'signup'>('signin');
  const [phoneInput, setPhoneInput] = useState('');
  const [phonePasswordInput, setPhonePasswordInput] = useState('');
  const [showPhonePassword, setShowPhonePassword] = useState(false);

  const [authBusy, setAuthBusy] = useState(false);
  const [backupError, setBackupError] = useState<string | null>(null);
  const [backupInfo, setBackupInfo] = useState<string | null>(null);

  // First-time mandatory PIN creation
  const [newPinInput, setNewPinInput] = useState('');
  const [confirmPinInput, setConfirmPinInput] = useState('');
  const [pinBusy, setPinBusy] = useState(false);

  // Action PIN gate ('backup' | 'restore')
  const [pendingAction, setPendingAction] = useState<'backup' | 'restore' | null>(null);
  const [actionPinInput, setActionPinInput] = useState('');

  // Change PIN form
  const [changePinOpen, setChangePinOpen] = useState(false);
  const [currentPinInput, setCurrentPinInput] = useState('');
  const [nextPinInput, setNextPinInput] = useState('');
  const [nextPinConfirmInput, setNextPinConfirmInput] = useState('');

  // File export / restore state
  const [exportingFile, setExportingFile] = useState(false);
  const [restoringFile, setRestoringFile] = useState(false);
  const [restoreMsg, setRestoreMsg] = useState<string | null>(null);
  const backupInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    setAuthMethod(rememberedMethod || 'email');
  }, [rememberedMethod]);

  useEffect(() => {
    // Reset transient sub-forms when user changes
    setPendingAction(null);
    setActionPinInput('');
    setChangePinOpen(false);
    setCurrentPinInput('');
    setNextPinInput('');
    setNextPinConfirmInput('');
    setNewPinInput('');
    setConfirmPinInput('');
    setPhonePasswordInput('');
  }, [backupUser?.uid]);

  const formattedLastBackup = formatBackupTime(lastBackupAt, lang);
  const formattedQueuedAt = pendingQueuedBackup
    ? formatBackupTime(pendingQueuedBackup.queuedAt, lang)
    : null;

  const accountDisplay =
    backupUser?.email || backupUser?.phoneNumber || backupUser?.displayName || backupUser?.uid || '';
  const accountProviderBadge =
    backupUser?.providerId === 'phone' || (!backupUser?.email && backupUser?.phoneNumber)
      ? isAr
        ? 'رقم الهاتف'
        : 'Phone'
      : backupUser?.providerId === 'google.com'
      ? 'Google'
      : isAr
      ? 'البريد الإلكتروني'
      : 'Email';

  function selectAuthMethod(method: BackupAuthMethod) {
    setAuthMethod(method);
    setBackupError(null);
    setBackupInfo(null);
    onRememberMethod(method);
  }

  async function handleEmailSubmit(e: FormEvent) {
    e.preventDefault();
    setBackupError(null);
    setBackupInfo(null);

    const emailCheck = validateEmailInput(emailInput);
    if (!emailCheck.ok) {
      setBackupError(emailCheck.error);
      return;
    }
    const pwdCheck = validatePasswordInput(passwordInput);
    if (!pwdCheck.ok) {
      setBackupError(pwdCheck.error);
      return;
    }

    setAuthBusy(true);
    try {
      onRememberMethod('email');
      const res =
        emailMode === 'signup'
          ? await onEmailSignUp(emailCheck.value, pwdCheck.value)
          : await onEmailSignIn(emailCheck.value, pwdCheck.value);
      setPasswordInput('');
      onToast(
        res.restored
          ? isAr
            ? 'تم تسجيل الدخول واستعادة النسخة السحابية'
            : 'Signed in & cloud backup restored'
          : isAr
          ? 'تم تسجيل الدخول بنجاح'
          : 'Signed in successfully'
      );
    } catch (err) {
      setBackupError(mapBackupError(err, isAr));
    } finally {
      setAuthBusy(false);
    }
  }

  async function handlePhoneSubmit(e: FormEvent) {
    e.preventDefault();
    setBackupError(null);
    setBackupInfo(null);

    const phoneCheck = normalizeAndValidatePhone(phoneInput);
    if (!phoneCheck.ok) {
      setBackupError(phoneCheck.error);
      return;
    }
    const pwdCheck = validatePhonePasswordInput(phonePasswordInput);
    if (!pwdCheck.ok) {
      setBackupError(pwdCheck.error);
      return;
    }

    setAuthBusy(true);
    try {
      onRememberMethod('phone');
      const res =
        phoneMode === 'signup'
          ? await onPhoneSignUp(phoneCheck.value, pwdCheck.value)
          : await onPhoneSignIn(phoneCheck.value, pwdCheck.value);
      setPhonePasswordInput('');
      onToast(
        res.restored
          ? isAr
            ? 'تم تسجيل الدخول برقم الهاتف واستعادة النسخة'
            : 'Signed in with phone & backup restored'
          : isAr
          ? 'تم تسجيل الدخول برقم الهاتف بنجاح'
          : 'Signed in with phone successfully'
      );
    } catch (err) {
      setBackupError(mapBackupError(err, isAr));
    } finally {
      setAuthBusy(false);
    }
  }

  async function handleGoogleClick() {
    setBackupError(null);
    setBackupInfo(null);
    setAuthBusy(true);
    try {
      onRememberMethod('google');
      const res = await onSignInWithGoogle();
      if (!res) return;
      onToast(
        res.restored
          ? isAr
            ? `تمت استعادة النسخة الاحتياطية لـ ${res.email || ''}`
            : `Backup restored for ${res.email || ''}`
          : isAr
          ? `تم تسجيل الدخول بحساب Google`
          : `Signed in with Google`
      );
    } catch (err) {
      setBackupError(mapBackupError(err, isAr));
    } finally {
      setAuthBusy(false);
    }
  }

  async function handleSwitchClick() {
    setBackupError(null);
    setBackupInfo(null);
    setAuthBusy(true);
    try {
      await onSwitchAccount();
      onToast(isAr ? 'اختر الحساب المطلوب' : 'Select account');
    } catch (err) {
      setBackupError(mapBackupError(err, isAr));
    } finally {
      setAuthBusy(false);
    }
  }

  async function handleSignOutClick() {
    setBackupError(null);
    setBackupInfo(null);
    setAuthBusy(true);
    try {
      await onSignOut();
      onToast(isAr ? 'تم تسجيل الخروج من حساب النسخ الاحتياطي' : 'Signed out');
    } catch (err) {
      setBackupError(mapBackupError(err, isAr));
    } finally {
      setAuthBusy(false);
    }
  }

  async function handleCreatePinSubmit(e: FormEvent) {
    e.preventDefault();
    setBackupError(null);
    setBackupInfo(null);

    const pinCheck = validatePinInput(newPinInput);
    if (!pinCheck.ok) {
      setBackupError(pinCheck.error);
      return;
    }
    const confirmCheck = validatePinInput(confirmPinInput);
    if (!confirmCheck.ok) {
      setBackupError(confirmCheck.error);
      return;
    }
    if (pinCheck.value !== confirmCheck.value) {
      setBackupError(isAr ? 'الرقمان السريان غير متطابقين' : 'PINs do not match');
      return;
    }

    setPinBusy(true);
    try {
      await onCreatePin(pinCheck.value);
      setNewPinInput('');
      setConfirmPinInput('');
      setBackupInfo(
        isAr
          ? 'تم حفظ الرقم السري بنجاح. يمكنك الآن حفظ واستعادة نسخك بأمان.'
          : 'Secret PIN saved securely.'
      );
      onToast(isAr ? 'تم تفعيل حماية الرقم السري' : 'Secret PIN enabled');
    } catch (err) {
      setBackupError(mapBackupError(err, isAr));
    } finally {
      setPinBusy(false);
    }
  }

  function requestProtectedAction(action: 'backup' | 'restore') {
    setBackupError(null);
    setBackupInfo(null);
    if (!pinConfigured) {
      setBackupError(
        isAr
          ? 'يجب إنشاء الرقم السري (4 إلى 6 أرقام) أولاً قبل النسخ أو الاستعادة'
          : 'Create your 4-6 digit secret PIN first'
      );
      return;
    }
    setPendingAction(action);
    setActionPinInput('');
  }

  async function handleConfirmPinAction(e: FormEvent) {
    e.preventDefault();
    if (!pendingAction) return;
    setBackupError(null);
    setBackupInfo(null);

    const pinCheck = validatePinInput(actionPinInput);
    if (!pinCheck.ok) {
      setBackupError(pinCheck.error);
      return;
    }

    setPinBusy(true);
    try {
      const valid = await onVerifyPin(pinCheck.value);
      if (!valid) {
        setBackupError(isAr ? 'الرقم السري غير صحيح' : 'Incorrect secret PIN');
        return;
      }

      const actionToRun = pendingAction;
      setPendingAction(null);
      setActionPinInput('');

      if (actionToRun === 'backup') {
        const result = await onBackupNow();
        if (result.status === 'queued') {
          setBackupInfo(result.message);
        } else {
          setBackupInfo(result.message);
          onToast(result.message);
        }
      } else {
        const found = await onRestoreFromCloud();
        if (found) {
          onToast(isAr ? 'تمت استعادة النسخة الاحتياطية بنجاح' : 'Backup restored successfully');
        } else {
          setBackupError(
            isAr
              ? 'لا توجد نسخة احتياطية محفوظة لهذا الحساب حتى الآن.'
              : 'No saved cloud backup found yet for this account.'
          );
        }
      }
    } catch (err) {
      setBackupError(mapBackupError(err, isAr));
    } finally {
      setPinBusy(false);
    }
  }

  async function handleChangePinSubmit(e: FormEvent) {
    e.preventDefault();
    setBackupError(null);
    setBackupInfo(null);

    const curCheck = validatePinInput(currentPinInput);
    if (!curCheck.ok) {
      setBackupError(curCheck.error);
      return;
    }
    const nextCheck = validatePinInput(nextPinInput);
    if (!nextCheck.ok) {
      setBackupError(nextCheck.error);
      return;
    }
    if (nextCheck.value !== nextPinConfirmInput.trim()) {
      setBackupError(isAr ? 'الرقمان السريان غير متطابقين' : 'New PINs do not match');
      return;
    }

    setPinBusy(true);
    try {
      const updated = await onChangePin(curCheck.value, nextCheck.value);
      if (!updated) {
        setBackupError(isAr ? 'الرقم السري الحالي غير صحيح' : 'Current PIN is incorrect');
        return;
      }
      setChangePinOpen(false);
      setCurrentPinInput('');
      setNextPinInput('');
      setNextPinConfirmInput('');
      onToast(isAr ? 'تم تغيير الرقم السري بنجاح' : 'PIN updated successfully');
    } catch (err) {
      setBackupError(mapBackupError(err, isAr));
    } finally {
      setPinBusy(false);
    }
  }

  async function handleExportLocalJson() {
    setExportingFile(true);
    setBackupError(null);
    setRestoreMsg(null);
    try {
      await exportFullBackupJSON(profile, debts, wallets);
      const okMsg = isAr ? 'تم حفظ الملف' : 'File saved';
      setRestoreMsg(okMsg);
      onToast(okMsg);
    } catch (err) {
      const mapped = mapBackupError(err, isAr);
      setBackupError(mapped);
      setRestoreMsg(mapped);
    } finally {
      setExportingFile(false);
    }
  }

  async function handleBackupFileChange(e: ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file) return;
    setRestoringFile(true);
    setRestoreMsg(null);
    try {
      const text = await file.text();
      const res = await onRestoreJsonFile(text);
      setRestoreMsg(
        isAr
          ? `تم استرجاع ${res.importedDebts} معاملة و ${res.importedWallets} محفظة بنجاح.`
          : `Restored ${res.importedDebts} entries and ${res.importedWallets} wallets.`
      );
    } catch (err) {
      setRestoreMsg(err instanceof Error ? err.message : 'تعذر قراءة الملف.');
    } finally {
      setRestoringFile(false);
      e.target.value = '';
    }
  }

  return (
    <section className="space-y-3">
      {backupError && (
        <div
          role="alert"
          className="bg-red-50 dark:bg-red-950/60 border border-red-200 dark:border-red-900 text-red-700 dark:text-red-300 text-xs rounded-xl p-3 font-medium"
        >
          {backupError}
        </div>
      )}

      {backupInfo && (
        <div
          role="status"
          className="bg-emerald-50 dark:bg-emerald-950/50 border border-emerald-200 dark:border-emerald-900 text-emerald-800 dark:text-emerald-200 text-xs rounded-xl p-3 font-medium flex items-start gap-2"
        >
          <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5 text-emerald-600 dark:text-emerald-400" />
          <span>{backupInfo}</span>
        </div>
      )}

      {backupUser ? (
        <div className="space-y-3">
          {/* Active signed-in account header */}
          <div className="bg-emerald-50/70 dark:bg-emerald-950/40 border border-emerald-200/80 dark:border-emerald-900 rounded-2xl p-3.5 space-y-2.5">
            <div className="flex items-start gap-3">
              <CloudCheck className="w-5 h-5 text-emerald-600 dark:text-emerald-400 shrink-0 mt-0.5" />
              <div className="min-w-0 flex-1 space-y-1">
                <div className="flex items-center gap-1.5 flex-wrap">
                  <span className="text-xs font-semibold text-slate-900 dark:text-slate-100">
                    {isAr ? 'النسخ الاحتياطي مفعّل على:' : 'Cloud Backup Active For:'}
                  </span>
                  <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-white/90 dark:bg-slate-900/70 text-emerald-700 dark:text-emerald-300 border border-emerald-200/80 dark:border-emerald-800">
                    {accountProviderBadge}
                  </span>
                  {pinConfigured && (
                    <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-bold bg-emerald-600 text-white">
                      <ShieldCheck className="w-3 h-3" />
                      <span>{isAr ? 'محمي برمز سري' : 'PIN Protected'}</span>
                    </span>
                  )}
                </div>

                <p
                  className="text-xs font-bold text-slate-700 dark:text-slate-200 truncate flex items-center gap-1.5"
                  dir="ltr"
                >
                  {backupUser.phoneNumber && !backupUser.email ? (
                    <Phone className="w-3.5 h-3.5 text-emerald-600 shrink-0" />
                  ) : (
                    <Mail className="w-3.5 h-3.5 text-emerald-600 shrink-0" />
                  )}
                  <span className="truncate">{accountDisplay}</span>
                </p>

                {formattedLastBackup && (
                  <p className="text-[10.5px] text-emerald-700 dark:text-emerald-300">
                    {isAr ? `آخر نسخة احتياطية: ${formattedLastBackup}` : `Last backup: ${formattedLastBackup}`}
                  </p>
                )}
              </div>
            </div>

            <div className="grid grid-cols-2 gap-2 pt-1">
              <button
                type="button"
                disabled={authBusy || backupBusy || pinBusy}
                onClick={handleSwitchClick}
                className="min-h-[38px] px-2.5 py-1.5 text-[11px] font-semibold text-emerald-700 dark:text-emerald-300 bg-white/90 dark:bg-slate-900/70 border border-emerald-200 dark:border-emerald-800 rounded-xl flex items-center justify-center gap-1.5 cursor-pointer disabled:opacity-50"
              >
                <RefreshCw className="w-3.5 h-3.5 shrink-0" />
                <span>{isAr ? 'تغيير الحساب' : 'Change account'}</span>
              </button>

              <button
                type="button"
                disabled={authBusy || backupBusy || pinBusy}
                onClick={handleSignOutClick}
                className="min-h-[38px] px-2.5 py-1.5 text-[11px] font-semibold text-red-600 dark:text-red-400 bg-white/90 dark:bg-slate-900/70 border border-red-200 dark:border-red-900/70 rounded-xl flex items-center justify-center gap-1.5 cursor-pointer disabled:opacity-50"
              >
                <LogOut className="w-3.5 h-3.5 shrink-0" />
                <span>{isAr ? 'تسجيل الخروج' : 'Sign out'}</span>
              </button>
            </div>
          </div>

          {/* Offline Queued Backup Indicator */}
          {pendingQueuedBackup && pendingQueuedBackup.uid === backupUser.uid && (
            <div className="bg-amber-50 dark:bg-amber-950/40 border border-amber-200 dark:border-amber-800 rounded-2xl p-3 flex items-start gap-2.5 text-xs text-amber-900 dark:text-amber-200">
              <WifiOff className="w-4 h-4 text-amber-600 dark:text-amber-400 shrink-0 mt-0.5" />
              <div className="space-y-0.5 min-w-0">
                <p className="font-bold">
                  {isAr
                    ? 'نسخة محفوظة محلياً بانتظار الإنترنت'
                    : 'Backup saved offline — waiting for network'}
                </p>
                <p className="text-[11px] opacity-85 flex items-center gap-1">
                  <Clock className="w-3 h-3 shrink-0" />
                  <span>
                    {isAr
                      ? `سيتم الرفع تلقائياً فور عودة الشبكة${formattedQueuedAt ? ` (${formattedQueuedAt})` : ''}`
                      : `Will upload automatically once online${formattedQueuedAt ? ` (${formattedQueuedAt})` : ''}`}
                  </span>
                </p>
              </div>
            </div>
          )}

          {/* Mandatory PIN creation gate on first sign-in */}
          {pinConfigured === null ? (
            <div className="bg-slate-50 dark:bg-slate-800/60 border border-slate-200/80 dark:border-slate-700 rounded-2xl p-4 text-center text-xs text-slate-500">
              {isAr ? 'جاري التحقق من إعدادات الحماية...' : 'Checking security settings...'}
            </div>
          ) : pinConfigured === false ? (
            <form
              onSubmit={handleCreatePinSubmit}
              className="bg-amber-50/80 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-800 rounded-2xl p-4 space-y-3"
            >
              <div className="flex items-start gap-2.5">
                <Lock className="w-5 h-5 text-amber-600 dark:text-amber-400 shrink-0 mt-0.5" />
                <div className="space-y-0.5">
                  <h4 className="text-xs font-bold text-slate-900 dark:text-white">
                    {isAr ? 'تعيين الرقم السري للنسخة الاحتياطية (إجباري)' : 'Set Backup Secret PIN (Required)'}
                  </h4>
                  <p className="text-[11px] text-slate-600 dark:text-slate-300 leading-relaxed">
                    {isAr
                      ? 'أنشئ رقماً سرياً من 4 إلى 6 أرقام. كل عملية نسخ احتياطي أو استعادة تتطلب هذا الرقم حتى لا يتمكن أحد غيرك من فتح النسخة.'
                      : 'Create a 4 to 6 digit secret PIN. Every backup and restore requires this PIN.'}
                  </p>
                </div>
              </div>

              <div className="grid grid-cols-2 gap-2">
                <input
                  type="password"
                  inputMode="numeric"
                  maxLength={6}
                  dir="ltr"
                  value={newPinInput}
                  onChange={(e) => {
                    setNewPinInput(e.target.value);
                    if (backupError) setBackupError(null);
                  }}
                  placeholder={isAr ? 'الرقم السري (4-6)' : 'PIN (4-6 digits)'}
                  className="h-10 px-3 text-xs font-mono-num text-center bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-xl"
                />
                <input
                  type="password"
                  inputMode="numeric"
                  maxLength={6}
                  dir="ltr"
                  value={confirmPinInput}
                  onChange={(e) => {
                    setConfirmPinInput(e.target.value);
                    if (backupError) setBackupError(null);
                  }}
                  placeholder={isAr ? 'تأكيد الرقم السري' : 'Confirm PIN'}
                  className="h-10 px-3 text-xs font-mono-num text-center bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-xl"
                />
              </div>

              <button
                type="submit"
                disabled={pinBusy}
                className={`w-full h-10 text-xs font-bold text-white ${theme.accentBg} ${theme.accentBgHover} disabled:opacity-60 rounded-xl cursor-pointer transition-colors`}
              >
                {pinBusy
                  ? isAr
                    ? 'جاري الحفظ...'
                    : 'Saving...'
                  : isAr
                  ? 'حفظ الرقم السري وتفعيل النسخ الاحتياطي'
                  : 'Save Secret PIN & Enable Backup'}
              </button>
            </form>
          ) : (
            <div className="space-y-3">
              {/* Automatic Backup Toggle */}
              <div className="flex items-center justify-between gap-3 bg-slate-50 dark:bg-slate-800/70 rounded-2xl p-3.5">
                <div className="min-w-0">
                  <p className="text-xs font-semibold text-slate-800 dark:text-slate-200">
                    {isAr ? 'النسخ الاحتياطي التلقائي' : 'Automatic Backup'}
                  </p>
                  <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">
                    {isAr
                      ? 'حفظ نسخة احتياطية تلقائياً في حسابك فور أي تعديل'
                      : 'Automatically save backups to your account whenever you make changes'}
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => onToggleAutoBackup(!autoBackupEnabled)}
                  className={`px-3.5 py-1.5 rounded-xl text-xs font-semibold cursor-pointer transition-colors shrink-0 ${
                    autoBackupEnabled
                      ? 'bg-emerald-500 text-white'
                      : 'bg-slate-200 dark:bg-slate-700 text-slate-700 dark:text-slate-300'
                  }`}
                >
                  {autoBackupEnabled ? (isAr ? 'مفعّل' : 'On') : isAr ? 'متوقف' : 'Off'}
                </button>
              </div>

              {/* PIN Prompt when user taps Backup Now or Restore Backup */}
              {pendingAction && (
                <form
                  onSubmit={handleConfirmPinAction}
                  className="bg-slate-50 dark:bg-slate-800/80 border border-slate-200 dark:border-slate-700 rounded-2xl p-3.5 space-y-2.5"
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-xs font-bold text-slate-900 dark:text-white flex items-center gap-1.5">
                      <KeyRound className={`w-4 h-4 ${theme.accentText}`} />
                      <span>
                        {pendingAction === 'backup'
                          ? isAr
                            ? 'أدخل الرقم السري لإتمام النسخ الاحتياطي'
                            : 'Enter Secret PIN to Backup'
                          : isAr
                          ? 'أدخل الرقم السري لاستعادة النسخة'
                          : 'Enter Secret PIN to Restore'}
                      </span>
                    </span>
                    <button
                      type="button"
                      onClick={() => {
                        setPendingAction(null);
                        setActionPinInput('');
                      }}
                      className="text-[11px] font-semibold text-slate-500 hover:text-slate-700 cursor-pointer"
                    >
                      {isAr ? 'إلغاء' : 'Cancel'}
                    </button>
                  </div>

                  <div className="flex items-center gap-2">
                    <input
                      type="password"
                      inputMode="numeric"
                      maxLength={6}
                      autoFocus
                      dir="ltr"
                      value={actionPinInput}
                      onChange={(e) => {
                        setActionPinInput(e.target.value);
                        if (backupError) setBackupError(null);
                      }}
                      placeholder={isAr ? 'الرقم السري (4-6 أرقام)' : 'Secret PIN'}
                      className="flex-1 h-10 px-3 text-xs font-mono-num text-center bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-xl"
                    />
                    <button
                      type="submit"
                      disabled={pinBusy || backupBusy}
                      className={`h-10 px-4 text-xs font-bold text-white ${theme.accentBg} ${theme.accentBgHover} disabled:opacity-60 rounded-xl cursor-pointer shrink-0`}
                    >
                      {pinBusy || backupBusy
                        ? isAr
                          ? 'جاري...'
                          : 'Working...'
                        : isAr
                        ? 'تأكيد'
                        : 'Confirm'}
                    </button>
                  </div>
                </form>
              )}

              {/* Backup Now & Restore Backup buttons */}
              <div className="grid grid-cols-2 gap-2">
                <button
                  type="button"
                  disabled={backupBusy || authBusy || pinBusy}
                  onClick={() => requestProtectedAction('backup')}
                  className={`min-h-[44px] px-3 text-xs font-semibold text-white ${theme.accentBg} ${theme.accentBgHover} disabled:opacity-60 rounded-xl flex items-center justify-center gap-2 cursor-pointer`}
                >
                  <AppIcon
                    kind="ui"
                    name="cloud_backup"
                    styleId={settingsIconStyle}
                    sizePx={18}
                    theme={theme}
                  />
                  <span>
                    {backupBusy
                      ? isAr
                        ? 'جاري الحفظ...'
                        : 'Saving...'
                      : isAr
                      ? 'نسخ احتياطي الآن'
                      : 'Backup Now'}
                  </span>
                </button>

                <button
                  type="button"
                  disabled={backupBusy || authBusy || pinBusy}
                  onClick={() => requestProtectedAction('restore')}
                  className="min-h-[44px] px-3 text-xs font-semibold text-slate-800 dark:text-slate-100 bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 disabled:opacity-60 rounded-xl flex items-center justify-center gap-2 cursor-pointer"
                >
                  <AppIcon
                    kind="ui"
                    name="cloud_restore"
                    styleId={settingsIconStyle}
                    sizePx={18}
                    theme={theme}
                  />
                  <span>{isAr ? 'استعادة النسخة' : 'Restore Backup'}</span>
                </button>
              </div>

              {/* Change Secret PIN trigger & collapsible form */}
              <div className="bg-slate-50/80 dark:bg-slate-800/50 border border-slate-200/70 dark:border-slate-700/70 rounded-2xl p-3 space-y-2.5">
                <button
                  type="button"
                  onClick={() => {
                    setChangePinOpen((v) => !v);
                    setBackupError(null);
                  }}
                  className="w-full flex items-center justify-between text-xs font-semibold text-slate-700 dark:text-slate-200 cursor-pointer"
                >
                  <span className="flex items-center gap-2">
                    <KeyRound className="w-3.5 h-3.5 text-slate-500" />
                    <span>{isAr ? 'تغيير الرقم السري' : 'Change Secret PIN'}</span>
                  </span>
                  <span className={`text-[11px] font-bold ${theme.accentText}`}>
                    {changePinOpen ? (isAr ? 'إخفاء' : 'Hide') : isAr ? 'تعديل' : 'Edit'}
                  </span>
                </button>

                {changePinOpen && (
                  <form onSubmit={handleChangePinSubmit} className="space-y-2 pt-1">
                    <input
                      type="password"
                      inputMode="numeric"
                      maxLength={6}
                      dir="ltr"
                      value={currentPinInput}
                      onChange={(e) => setCurrentPinInput(e.target.value)}
                      placeholder={isAr ? 'الرقم السري الحالي' : 'Current PIN'}
                      className="w-full h-9 px-3 text-xs font-mono-num text-center bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-xl"
                    />
                    <div className="grid grid-cols-2 gap-2">
                      <input
                        type="password"
                        inputMode="numeric"
                        maxLength={6}
                        dir="ltr"
                        value={nextPinInput}
                        onChange={(e) => setNextPinInput(e.target.value)}
                        placeholder={isAr ? 'الرقم الجديد (4-6)' : 'New PIN'}
                        className="h-9 px-3 text-xs font-mono-num text-center bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-xl"
                      />
                      <input
                        type="password"
                        inputMode="numeric"
                        maxLength={6}
                        dir="ltr"
                        value={nextPinConfirmInput}
                        onChange={(e) => setNextPinConfirmInput(e.target.value)}
                        placeholder={isAr ? 'تأكيد الجديد' : 'Confirm New'}
                        className="h-9 px-3 text-xs font-mono-num text-center bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-xl"
                      />
                    </div>
                    <button
                      type="submit"
                      disabled={pinBusy}
                      className={`w-full h-9 text-xs font-bold text-white ${theme.accentBg} ${theme.accentBgHover} disabled:opacity-60 rounded-xl cursor-pointer`}
                    >
                      {pinBusy
                        ? isAr
                          ? 'جاري التحديث...'
                          : 'Updating...'
                        : isAr
                        ? 'تحديث الرقم السري'
                        : 'Update PIN'}
                    </button>
                  </form>
                )}
              </div>
            </div>
          )}
        </div>
      ) : (
        /* Signed-out authentication panel: Email/Password, Phone OTP, Google (remembered) */
        <div className="bg-slate-50 dark:bg-slate-800/60 border border-slate-200/80 dark:border-slate-700/80 rounded-2xl p-4 space-y-3.5">
          <div className="flex items-start gap-3">
            <AppIcon
              kind="ui"
              name="cloud_backup"
              styleId={settingsIconStyle}
              sizePx={30}
              theme={theme}
            />
            <div className="space-y-0.5 flex-1">
              <p className="text-xs font-semibold text-slate-900 dark:text-white">
                {isAr ? 'النسخ الاحتياطي السحابي الآمن' : 'Secure Cloud Backup'}
              </p>
              <p className="text-[11px] text-slate-500 dark:text-slate-400 leading-relaxed">
                {isAr
                  ? 'سجّل الدخول بالبريد الإلكتروني أو برقم الهاتف أو حساب Google، ثم عيّن رقماً سرياً لحماية نسخك الاحتياطية.'
                  : 'Sign in with Email, Phone OTP, or Google, then protect backups with your secret PIN.'}
              </p>
            </div>
          </div>

          {/* Method switcher (remembered) */}
          <div className="grid grid-cols-3 gap-1.5 bg-white dark:bg-slate-900 p-1 rounded-xl border border-slate-200/80 dark:border-slate-700">
            <button
              type="button"
              onClick={() => selectAuthMethod('email')}
              className={`h-9 px-2 rounded-lg text-[11px] font-bold flex items-center justify-center gap-1 cursor-pointer transition-colors ${
                authMethod === 'email'
                  ? `${theme.accentBg} text-white shadow-2xs`
                  : 'text-slate-600 dark:text-slate-300'
              }`}
            >
              <Mail className="w-3.5 h-3.5 shrink-0" />
              <span className="truncate">{isAr ? 'بريد إلكتروني' : 'Email'}</span>
            </button>

            <button
              type="button"
              onClick={() => selectAuthMethod('phone')}
              className={`h-9 px-2 rounded-lg text-[11px] font-bold flex items-center justify-center gap-1 cursor-pointer transition-colors ${
                authMethod === 'phone'
                  ? `${theme.accentBg} text-white shadow-2xs`
                  : 'text-slate-600 dark:text-slate-300'
              }`}
            >
              <Phone className="w-3.5 h-3.5 shrink-0" />
              <span className="truncate">{isAr ? 'رقم الهاتف' : 'Phone'}</span>
            </button>

            <button
              type="button"
              onClick={() => selectAuthMethod('google')}
              className={`h-9 px-2 rounded-lg text-[11px] font-bold flex items-center justify-center gap-1 cursor-pointer transition-colors ${
                authMethod === 'google'
                  ? `${theme.accentBg} text-white shadow-2xs`
                  : 'text-slate-600 dark:text-slate-300'
              }`}
            >
              <span>Google</span>
            </button>
          </div>

          {/* 1. Email & Password Form */}
          {authMethod === 'email' && (
            <form onSubmit={handleEmailSubmit} noValidate className="space-y-2.5">
              <div className="grid grid-cols-2 gap-1.5 bg-slate-200/60 dark:bg-slate-900/60 p-1 rounded-xl">
                <button
                  type="button"
                  onClick={() => {
                    setEmailMode('signin');
                    setBackupError(null);
                  }}
                  className={`h-8 rounded-lg text-[11px] font-bold cursor-pointer transition-all ${
                    emailMode === 'signin'
                      ? 'bg-white dark:bg-slate-800 text-slate-900 dark:text-white shadow-2xs'
                      : 'text-slate-600 dark:text-slate-400'
                  }`}
                >
                  {isAr ? 'تسجيل الدخول' : 'Sign In'}
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setEmailMode('signup');
                    setBackupError(null);
                  }}
                  className={`h-8 rounded-lg text-[11px] font-bold cursor-pointer transition-all ${
                    emailMode === 'signup'
                      ? 'bg-white dark:bg-slate-800 text-slate-900 dark:text-white shadow-2xs'
                      : 'text-slate-600 dark:text-slate-400'
                  }`}
                >
                  {isAr ? 'حساب جديد' : 'Create Account'}
                </button>
              </div>

              <input
                type="email"
                dir="ltr"
                value={emailInput}
                onChange={(e) => {
                  setEmailInput(e.target.value);
                  if (backupError) setBackupError(null);
                }}
                placeholder="name@example.com"
                className="w-full h-10 px-3 text-xs bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-xl"
              />

              <div className="relative">
                <input
                  type={showPassword ? 'text' : 'password'}
                  dir="ltr"
                  value={passwordInput}
                  onChange={(e) => {
                    setPasswordInput(e.target.value);
                    if (backupError) setBackupError(null);
                  }}
                  placeholder={isAr ? 'كلمة المرور (6 أحرف فأكثر)' : 'Password (min 6 chars)'}
                  className="w-full h-10 px-3 pe-10 text-xs bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-xl"
                />
                <button
                  type="button"
                  onClick={() => setShowPassword((v) => !v)}
                  aria-label={showPassword ? 'Hide password' : 'Show password'}
                  className="absolute inset-y-0 end-0 w-10 flex items-center justify-center text-slate-400 hover:text-slate-600 cursor-pointer"
                >
                  {showPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                </button>
              </div>

              <button
                type="submit"
                disabled={authBusy || backupBusy}
                className={`w-full h-11 px-4 text-xs font-bold text-white ${theme.accentBg} ${theme.accentBgHover} disabled:opacity-50 rounded-xl cursor-pointer transition-colors`}
              >
                {authBusy || backupBusy
                  ? isAr
                    ? 'جاري التنفيذ...'
                    : 'Please wait...'
                  : emailMode === 'signup'
                  ? isAr
                    ? 'إنشاء حساب والمتابعة'
                    : 'Create Account'
                  : isAr
                  ? 'دخول بالبريد الإلكتروني'
                  : 'Sign In with Email'}
              </button>
            </form>
          )}

          {/* 2. Phone + Password/Code Form (No SMS needed) */}
          {authMethod === 'phone' && (
            <form onSubmit={handlePhoneSubmit} noValidate className="space-y-2.5">
              <div className="grid grid-cols-2 gap-1.5 bg-slate-200/60 dark:bg-slate-900/60 p-1 rounded-xl">
                <button
                  type="button"
                  onClick={() => {
                    setPhoneMode('signin');
                    setBackupError(null);
                  }}
                  className={`h-8 rounded-lg text-[11px] font-bold cursor-pointer transition-all ${
                    phoneMode === 'signin'
                      ? 'bg-white dark:bg-slate-800 text-slate-900 dark:text-white shadow-2xs'
                      : 'text-slate-600 dark:text-slate-400'
                  }`}
                >
                  {isAr ? 'تسجيل الدخول' : 'Sign In'}
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setPhoneMode('signup');
                    setBackupError(null);
                  }}
                  className={`h-8 rounded-lg text-[11px] font-bold cursor-pointer transition-all ${
                    phoneMode === 'signup'
                      ? 'bg-white dark:bg-slate-800 text-slate-900 dark:text-white shadow-2xs'
                      : 'text-slate-600 dark:text-slate-400'
                  }`}
                >
                  {isAr ? 'حساب جديد' : 'Create Account'}
                </button>
              </div>

              <div className="p-2.5 rounded-xl bg-emerald-50/80 dark:bg-emerald-950/40 border border-emerald-200/70 dark:border-emerald-800/60 text-[11px] text-emerald-800 dark:text-emerald-300 leading-relaxed flex items-start gap-2">
                <ShieldCheck className="w-4 h-4 text-emerald-600 dark:text-emerald-400 shrink-0 mt-0.5" />
                <span>
                  {isAr
                    ? 'تسجيل مباشر برقم الهاتف والرمز السري: يعمل فوراً وبأمان تام دون انتظار رسائل SMS أو مشاكل حجب الشبكات.'
                    : 'Direct phone + secret code backup: Works instantly and securely without SMS carrier delays.'}
                </span>
              </div>

              <input
                type="tel"
                inputMode="tel"
                dir="ltr"
                value={phoneInput}
                onChange={(e) => {
                  setPhoneInput(e.target.value);
                  if (backupError) setBackupError(null);
                }}
                placeholder="01012345678 / +201012345678"
                className="w-full h-10 px-3 text-xs font-mono-num bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-xl"
              />

              <div className="relative">
                <input
                  type={showPhonePassword ? 'text' : 'password'}
                  dir="ltr"
                  value={phonePasswordInput}
                  onChange={(e) => {
                    setPhonePasswordInput(e.target.value);
                    if (backupError) setBackupError(null);
                  }}
                  placeholder={
                    isAr
                      ? 'الرمز السري / كلمة المرور (6 أحرف أو أرقام فأكثر)'
                      : 'Secret Code / Password (min 6 chars)'
                  }
                  className="w-full h-10 px-3 pe-10 text-xs bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-xl"
                />
                <button
                  type="button"
                  onClick={() => setShowPhonePassword((v) => !v)}
                  aria-label={showPhonePassword ? 'Hide password' : 'Show password'}
                  className="absolute inset-y-0 end-0 w-10 flex items-center justify-center text-slate-400 hover:text-slate-600 cursor-pointer"
                >
                  {showPhonePassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                </button>
              </div>

              <button
                type="submit"
                disabled={authBusy || backupBusy}
                className={`w-full h-11 px-4 text-xs font-bold text-white ${theme.accentBg} ${theme.accentBgHover} disabled:opacity-50 rounded-xl cursor-pointer transition-colors`}
              >
                {authBusy || backupBusy
                  ? isAr
                    ? 'جاري التنفيذ...'
                    : 'Please wait...'
                  : phoneMode === 'signup'
                  ? isAr
                    ? 'إنشاء حساب برقم الهاتف وحفظ النسخة'
                    : 'Create Account & Enable Backup'
                  : isAr
                  ? 'دخول برقم الهاتف والرمز السري'
                  : 'Sign In with Phone & Secret Code'}
              </button>

              <details className="text-[11px] text-slate-500 dark:text-slate-400 group cursor-pointer pt-1">
                <summary className="hover:text-slate-700 dark:hover:text-slate-300 font-semibold list-none flex items-center justify-between">
                  <span>{isAr ? 'ℹ️ كيف يعمل التحقق برقم الهاتف؟' : 'ℹ️ How phone backup works'}</span>
                  <span className="text-[10px] text-emerald-600 font-bold group-open:rotate-180 transition-transform">▼</span>
                </summary>
                <p className="mt-1.5 p-2 rounded-lg bg-slate-100 dark:bg-slate-800/80 leading-relaxed text-[10.5px]">
                  {isAr
                    ? 'تم تصميم هذا النظام ليعمل برقم هاتفك ورمزك السري مباشرة لضمان عدم توقف النسخ في حال تأخر أو حظر رسائل SMS من شركات المحمول. في حال تفعيل رسائل SMS عبر Firebase مستقبلاً، يتطلب ذلك ترقية الحساب إلى خطة Blaze وتسجيل بصمات SHA-1 و SHA-256 للتطبيق في Firebase Console.'
                    : 'This system operates with your phone number and secret PIN directly so backup never stalls due to SMS carrier restrictions. For SMS OTP, Firebase requires Blaze plan and SHA certificate registration in Firebase console.'}
                </p>
              </details>
            </form>
          )}

          {/* 3. Optional Google Sign-In */}
          {authMethod === 'google' && (
            <button
              type="button"
              disabled={authBusy || backupBusy}
              onClick={handleGoogleClick}
              className={`w-full h-11 px-4 text-xs font-bold text-white ${theme.accentBg} ${theme.accentBgHover} disabled:opacity-50 rounded-xl flex items-center justify-center gap-2 cursor-pointer transition-colors`}
            >
              <svg className="w-4 h-4 shrink-0" viewBox="0 0 24 24" aria-hidden="true">
                <path
                  fill="currentColor"
                  d="M21.35 11.1h-9.17v2.73h6.51c-.33 3.81-3.5 5.44-6.5 5.44C8.36 19.27 5 16.25 5 12c0-4.1 3.2-7.27 7.2-7.27 3.09 0 4.9 1.97 4.9 1.97L19 4.72S16.56 2 12.1 2C6.42 2 2.03 6.8 2.03 12c0 5.05 4.13 10 10.22 10 5.35 0 9.25-3.67 9.25-9.09 0-1.15-.15-1.81-.15-1.81Z"
                />
              </svg>
              <span>
                {authBusy || backupBusy
                  ? isAr
                    ? 'جاري تسجيل الدخول...'
                    : 'Signing in...'
                  : isAr
                  ? 'تسجيل الدخول بحساب Google'
                  : 'Sign in with Google'}
              </span>
            </button>
          )}
        </div>
      )}

      {restoreMsg && (
        <div className="bg-slate-100 dark:bg-slate-800 text-xs text-slate-800 dark:text-slate-200 rounded-xl p-3">
          {restoreMsg}
        </div>
      )}

      <input
        ref={backupInputRef}
        type="file"
        accept=".json,application/json"
        onChange={handleBackupFileChange}
        className="hidden"
      />

      {/* Local Export / Import / Excel CSV (always kept working) */}
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
        <button
          type="button"
          disabled={exportingFile}
          onClick={() => void handleExportLocalJson()}
          className="min-h-[44px] px-3 text-xs font-semibold text-slate-800 dark:text-slate-100 bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 disabled:opacity-60 rounded-xl flex items-center justify-center gap-2 cursor-pointer"
        >
          <AppIcon
            kind="ui"
            name="export_json"
            styleId={settingsIconStyle}
            sizePx={18}
            theme={theme}
          />
          <span>{exportingFile ? '...' : isAr ? 'تصدير نسخة' : 'Export JSON'}</span>
        </button>

        <button
          type="button"
          disabled={restoringFile}
          onClick={() => backupInputRef.current?.click()}
          className="min-h-[44px] px-3 text-xs font-semibold text-slate-800 dark:text-slate-100 bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 rounded-xl flex items-center justify-center gap-2 cursor-pointer"
        >
          <AppIcon
            kind="ui"
            name="import_json"
            styleId={settingsIconStyle}
            sizePx={18}
            theme={theme}
          />
          <span>{restoringFile ? '...' : isAr ? 'استرجاع ملف' : 'Restore File'}</span>
        </button>

        <button
          type="button"
          onClick={() => exportDebtsToCSV(debts)}
          className="min-h-[44px] px-3 text-xs font-semibold text-slate-800 dark:text-slate-100 bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 rounded-xl flex items-center justify-center gap-2 cursor-pointer"
        >
          <AppIcon
            kind="ui"
            name="excel"
            styleId={settingsIconStyle}
            sizePx={18}
            theme={theme}
          />
          <span>{isAr ? 'ملف Excel' : 'Export CSV'}</span>
        </button>
      </div>
    </section>
  );
}
