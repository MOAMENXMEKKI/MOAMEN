import { Capacitor } from '@capacitor/core';
import { Directory, Encoding, Filesystem } from '@capacitor/filesystem';
import { Share } from '@capacitor/share';
import {
  collection,
  deleteDoc,
  doc,
  getDoc,
  getDocFromServer,
  getDocs,
  query,
  serverTimestamp,
  setDoc,
  updateDoc,
  where,
  writeBatch,
} from 'firebase/firestore';
import {
  AppIconId,
  AppIconSection,
  AppPageKey,
  AvatarRingColor,
  AvatarRingStyle,
  DEFAULT_NAV_ICONS,
  IconSize,
  IconStyleId,
  NavIconKey,
  NavIconsConfig,
  normalizeAppIconId,
  normalizeIconStyle,
  normalizeSectionIconStyle,
  PageCustomSettings,
  PageScaleChoice,
  PageSettingsMap,
  PageSizeChoice,
  sanitizeAnyWalletIconId,
  sanitizeNotificationSettings,
  sanitizePersonAlertLevel,
  sanitizeRefreshRateHz,
  sanitizeUiScaleSettings,
  sanitizeWalletIcons,
  sanitizeWalletSummarySettings,
  SectionIconStyleChoice,
  SectionIconStyles,
  StatusFlashColor,
  VALID_APP_PAGES,
  VALID_AVATAR_RING_COLORS,
  VALID_AVATAR_RING_STYLES,
  VALID_ICON_SIZES,
  VALID_NAV_ICON_KEYS,
  VALID_PAGE_SCALES,
  VALID_STATUS_COLORS,
} from '../data/customization';
import { sanitizePageWallpaperChoice, sanitizeWallpaperId } from '../data/wallpapers';
import { AppLanguage, ThemeId, THEMES } from '../data/themes';
import firebaseConfig from '../../firebase-applet-config.json';
import {
  assertFirebaseConfigured,
  auth,
  db,
  getBackupIdToken,
  handleFirestoreError,
  OperationType,
} from '../firebase';
import {
  ChargeInput,
  ChargeRecord,
  compareDueDates,
  CURRENCIES,
  Currency,
  DebtInput,
  DebtRecord,
  deriveDebtStatus,
  FIELD_LIMITS,
  getRemainingAmount,
  HesabatyBackupPayload,
  isBuiltinWalletType,
  PaymentInput,
  PaymentRecord,
  roundMoney,
  UserProfile,
  WalletRecord,
  WalletTransaction,
  WalletTxType,
  WalletType,
} from '../types/debt';
import { ensureAllDefaultWallets, generateLocalId, LocalAppState } from './localStore';

const VALID_THEMES: ThemeId[] = ['mint', 'sky', 'lavender', 'amber', 'dark'];
const VALID_LANGS: AppLanguage[] = ['ar', 'en'];

function sanitizeIconSize(val?: unknown, fallback: IconSize = 'sm'): IconSize {
  return typeof val === 'string' && VALID_ICON_SIZES.includes(val as IconSize)
    ? (val as IconSize)
    : fallback;
}

function sanitizeStatusColor(val?: unknown): StatusFlashColor {
  return typeof val === 'string' && VALID_STATUS_COLORS.includes(val as StatusFlashColor)
    ? (val as StatusFlashColor)
    : 'green';
}

function sanitizeAvatarRingColor(val?: unknown): AvatarRingColor {
  return typeof val === 'string' && VALID_AVATAR_RING_COLORS.includes(val as AvatarRingColor)
    ? (val as AvatarRingColor)
    : 'none';
}

function sanitizeAvatarRingStyle(val?: unknown): AvatarRingStyle {
  return typeof val === 'string' && VALID_AVATAR_RING_STYLES.includes(val as AvatarRingStyle)
    ? (val as AvatarRingStyle)
    : 'solid';
}

function sanitizeIconStyle(val?: unknown): IconStyleId {
  return normalizeIconStyle(val);
}

function sanitizeSectionIconStyles(val?: unknown): SectionIconStyles {
  const raw = (val && typeof val === 'object' ? val : {}) as Record<string, unknown>;
  const sections: AppIconSection[] = ['nav', 'header', 'people', 'wallets', 'settings'];
  const out: SectionIconStyles = {};
  for (const s of sections) {
    const v = raw[s];
    if (typeof v === 'string') {
      out[s] = normalizeSectionIconStyle(v);
    }
  }
  return out;
}

function sanitizePageSettings(val?: unknown): PageSettingsMap {
  const raw = (val && typeof val === 'object' ? val : {}) as Record<string, unknown>;
  const out: PageSettingsMap = {};
  for (const page of VALID_APP_PAGES) {
    const entry = raw[page];
    if (!entry || typeof entry !== 'object') continue;
    const obj = entry as Record<string, unknown>;
    const clean: PageCustomSettings = {};
    if (
      typeof obj.pageScale === 'string' &&
      (obj.pageScale === 'inherit' || VALID_PAGE_SCALES.includes(obj.pageScale as 'compact' | 'normal' | 'large'))
    ) {
      clean.pageScale = obj.pageScale as PageScaleChoice;
    }
    if (
      typeof obj.iconSize === 'string' &&
      (obj.iconSize === 'inherit' || VALID_ICON_SIZES.includes(obj.iconSize as IconSize))
    ) {
      clean.iconSize = obj.iconSize as PageSizeChoice;
    }
    if (
      typeof obj.avatarSize === 'string' &&
      (obj.avatarSize === 'inherit' || VALID_ICON_SIZES.includes(obj.avatarSize as IconSize))
    ) {
      clean.avatarSize = obj.avatarSize as PageSizeChoice;
    }
    if (typeof obj.iconStyle === 'string') {
      clean.iconStyle = normalizeSectionIconStyle(obj.iconStyle);
    }
    if (typeof obj.wallpaperId === 'string') {
      clean.wallpaperId = sanitizePageWallpaperChoice(obj.wallpaperId);
    }
    if (Object.keys(clean).length > 0) {
      out[page as AppPageKey] = clean;
    }
  }
  return out;
}

function sanitizeAppIconId(val?: unknown): AppIconId {
  return normalizeAppIconId(val);
}

function sanitizeNavIcons(val?: unknown): NavIconsConfig {
  const raw = (val && typeof val === 'object' ? val : {}) as Partial<NavIconsConfig>;
  const pick = (k: unknown, fallback: NavIconKey): NavIconKey =>
    typeof k === 'string' && VALID_NAV_ICON_KEYS.includes(k as NavIconKey)
      ? (k as NavIconKey)
      : fallback;
  return {
    receivables: pick(raw.receivables, DEFAULT_NAV_ICONS.receivables),
    payables: pick(raw.payables, DEFAULT_NAV_ICONS.payables),
    wallets: pick(raw.wallets, DEFAULT_NAV_ICONS.wallets),
  };
}

export function normalizeCurrency(c?: string): Currency {
  if (!c) return 'EGP';
  if (c === 'ج.م') return 'EGP';
  if (c === 'ر.س') return 'SAR';
  if (c === 'د.إ') return 'AED';
  if (c === 'د.ك') return 'KWD';
  if (c === '$') return 'USD';
  return (CURRENCIES.includes(c as Currency) ? c : 'EGP') as Currency;
}

export function sanitizeDebtInput(input: DebtInput): DebtInput {
  const debtorName = input.debtorName.trim().slice(0, FIELD_LIMITS.debtorNameMax);
  const debtorPhone = input.debtorPhone.trim().slice(0, FIELD_LIMITS.debtorPhoneMax);
  const avatarId = (input.avatarId || 'boy').slice(0, FIELD_LIMITS.avatarMax);
  const title = input.title.trim().slice(0, FIELD_LIMITS.titleMax) || 'مستحق مالي';
  const notes = input.notes.trim().slice(0, FIELD_LIMITS.notesMax);
  const alertLevel = sanitizePersonAlertLevel(input.alertLevel);
  const alertNote =
    alertLevel === 'none'
      ? ''
      : (input.alertNote || '').trim().slice(0, FIELD_LIMITS.alertNoteMax);
  const totalAmount = Math.min(
    FIELD_LIMITS.maxAmount,
    Math.max(0.01, roundMoney(Number(input.totalAmount) || 0))
  );

  if (!debtorName) throw new Error('يرجى إدخال اسم الشخص.');
  if (totalAmount <= 0) throw new Error('يجب أن يكون المبلغ أكبر من صفر.');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(input.givenDate)) throw new Error('تاريخ البداية غير صالح.');

  const rawDueDate = input.dueDate && String(input.dueDate).trim();
  const cleanDueDate = rawDueDate ? String(rawDueDate).trim() : null;
  if (cleanDueDate && !/^\d{4}-\d{2}-\d{2}$/.test(cleanDueDate)) {
    throw new Error('تاريخ الاستحقاق غير صالح.');
  }

  return {
    ...input,
    debtorName,
    debtorPhone,
    avatarId,
    title,
    notes,
    alertLevel,
    alertNote,
    totalAmount,
    dueDate: cleanDueDate,
    currency: normalizeCurrency(input.currency),
  };
}

function serializeTimestamp(val: unknown): string {
  if (!val) return new Date().toISOString();
  if (typeof val === 'string') return val;
  if (typeof val === 'number') return new Date(val).toISOString();
  const maybeTs = val as { toDate?: () => Date };
  if (typeof maybeTs.toDate === 'function') {
    return maybeTs.toDate().toISOString();
  }
  return new Date().toISOString();
}

function txMillis(val: unknown): number {
  if (typeof val === 'number') return val;
  if (typeof val === 'string') {
    const parsed = Date.parse(val);
    return Number.isFinite(parsed) ? parsed : 0;
  }
  const maybeTs = val as { toMillis?: () => number };
  if (maybeTs && typeof maybeTs.toMillis === 'function') {
    return maybeTs.toMillis();
  }
  return 0;
}

// --- Firestore Cloud Operations ---

const ALLOWED_USER_PROFILE_KEYS = new Set([
  'uid',
  'displayName',
  'avatarUrl',
  'statusActive',
  'statusLabel',
  'statusColor',
  'avatarRingColor',
  'avatarRingStyle',
  'theme',
  'followPhoneTheme',
  'autoAppIconByTheme',
  'language',
  'defaultCurrency',
  'createdAt',
  'updatedAt',
  'iconSize',
  'navIconSize',
  'avatarSize',
  'profileAvatarSize',
  'walletImageSize',
  'iconStyle',
  'sectionIconStyles',
  'pageSettings',
  'navSoundEnabled',
  'appIconId',
  'navIcons',
  'refreshRateHz',
  'notificationSettings',
  'hideAmounts',
  'showPrivacyToggle',
  'hideWalletAmounts',
  'showWalletPrivacyToggle',
  'wallpaperId',
  'walletIcons',
  'walletSummarySettings',
  'uiScaleSettings',
]);

export async function syncProfileToCloud(uid: string, profile: UserProfile): Promise<void> {
  const path = `users/${uid}`;
  const ref = doc(db, 'users', uid);
  const safeTheme = VALID_THEMES.includes(profile.theme) ? profile.theme : 'mint';
  const safeLang = VALID_LANGS.includes(profile.language) ? profile.language : 'ar';
  const safeCurrency = normalizeCurrency(profile.defaultCurrency);
  const cleanFields = {
    displayName: (profile.displayName || 'حسابي').trim().slice(0, FIELD_LIMITS.displayNameMax) || 'حسابي',
    avatarUrl: (profile.avatarUrl || 'boy').slice(0, FIELD_LIMITS.avatarMax),
    statusActive: Boolean(profile.statusActive),
    statusLabel: (profile.statusLabel || '').trim().slice(0, FIELD_LIMITS.statusLabelMax),
    statusColor: sanitizeStatusColor(profile.statusColor),
    avatarRingColor: sanitizeAvatarRingColor(profile.avatarRingColor),
    avatarRingStyle: sanitizeAvatarRingStyle(profile.avatarRingStyle),
    theme: safeTheme,
    followPhoneTheme: Boolean(profile.followPhoneTheme),
    autoAppIconByTheme: Boolean(profile.autoAppIconByTheme),
    language: safeLang,
    defaultCurrency: safeCurrency,
    iconSize: sanitizeIconSize(profile.iconSize, 'sm'),
    navIconSize: sanitizeIconSize(profile.navIconSize ?? profile.iconSize, 'sm'),
    avatarSize: sanitizeIconSize(profile.avatarSize, 'md'),
    profileAvatarSize: sanitizeIconSize(profile.profileAvatarSize ?? profile.avatarSize, 'md'),
    walletImageSize: sanitizeIconSize(profile.walletImageSize ?? profile.avatarSize, 'md'),
    iconStyle: sanitizeIconStyle(profile.iconStyle),
    sectionIconStyles: sanitizeSectionIconStyles(profile.sectionIconStyles),
    pageSettings: sanitizePageSettings(profile.pageSettings),
    navSoundEnabled: profile.navSoundEnabled !== false,
    appIconId: sanitizeAppIconId(profile.appIconId),
    navIcons: sanitizeNavIcons(profile.navIcons),
    refreshRateHz: sanitizeRefreshRateHz(profile.refreshRateHz),
    notificationSettings: sanitizeNotificationSettings(profile.notificationSettings),
    hideAmounts: Boolean(profile.hideAmounts),
    showPrivacyToggle: profile.showPrivacyToggle !== false,
    hideWalletAmounts: Boolean(profile.hideWalletAmounts),
    showWalletPrivacyToggle: profile.showWalletPrivacyToggle !== false,
    wallpaperId: sanitizeWallpaperId(profile.wallpaperId),
    walletIcons: sanitizeWalletIcons(profile.walletIcons),
    walletSummarySettings: sanitizeWalletSummarySettings(profile.walletSummarySettings),
    uiScaleSettings: sanitizeUiScaleSettings(profile.uiScaleSettings),
    updatedAt: serverTimestamp(),
  };
  try {
    const snap = await getDoc(ref);
    if (snap.exists()) {
      const existingData = snap.data() as Record<string, unknown>;
      const hasValidUid = existingData.uid === uid;
      const hasValidCreatedAt = Boolean(
        existingData.createdAt &&
          typeof (existingData.createdAt as { toDate?: unknown }).toDate === 'function'
      );
      const hasUnknownKeys = Object.keys(existingData).some(
        (key) => !ALLOWED_USER_PROFILE_KEYS.has(key)
      );

      if (hasValidUid && hasValidCreatedAt && !hasUnknownKeys) {
        await updateDoc(ref, cleanFields);
      } else {
        await setDoc(ref, {
          uid,
          ...cleanFields,
          createdAt: hasValidCreatedAt ? existingData.createdAt : serverTimestamp(),
        });
      }
    } else {
      await setDoc(ref, {
        uid,
        ...cleanFields,
        createdAt: serverTimestamp(),
      });
    }
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, path);
  }
}

export async function createDebtInCloud(
  uid: string,
  debt: DebtRecord,
  initialPayment?: PaymentRecord
): Promise<void> {
  const debtRef = doc(db, 'debts', debt.id);
  const path = `debts/${debt.id}`;

  const debtPayload = {
    ownerId: uid,
    direction: debt.direction,
    debtorName: debt.debtorName,
    debtorPhone: debt.debtorPhone,
    avatarId: debt.avatarId,
    title: debt.title,
    category: debt.category,
    totalAmount: debt.totalAmount,
    paidAmount: debt.paidAmount,
    currency: normalizeCurrency(debt.currency),
    givenDate: debt.givenDate,
    dueDate: debt.dueDate,
    installmentPlan: debt.installmentPlan,
    status: deriveDebtStatus(debt.totalAmount, debt.paidAmount),
    notes: debt.notes,
    alertLevel: sanitizePersonAlertLevel(debt.alertLevel),
    alertNote: (debt.alertNote || '').trim().slice(0, FIELD_LIMITS.alertNoteMax),
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
  };

  try {
    if (initialPayment && debt.paidAmount > 0) {
      const batch = writeBatch(db);
      batch.set(debtRef, debtPayload);
      const paymentRef = doc(db, 'debts', debt.id, 'payments', initialPayment.id);
      batch.set(paymentRef, {
        ownerId: uid,
        debtId: debt.id,
        amount: initialPayment.amount,
        paymentDate: initialPayment.paymentDate,
        method: initialPayment.method,
        note: initialPayment.note.trim().slice(0, FIELD_LIMITS.paymentNoteMax),
        createdAt: serverTimestamp(),
      });
      await batch.commit();
    } else {
      await setDoc(debtRef, {
        ...debtPayload,
        paidAmount: 0,
        status: 'نشط',
      });
    }
  } catch (err) {
    handleFirestoreError(err, OperationType.CREATE, path);
  }
}

export async function updateDebtDetailsInCloud(
  debtId: string,
  currentPaidAmount: number,
  rawInput: DebtInput
): Promise<void> {
  const input = sanitizeDebtInput(rawInput);
  const nextStatus = deriveDebtStatus(input.totalAmount, currentPaidAmount);
  const path = `debts/${debtId}`;

  try {
    await updateDoc(doc(db, 'debts', debtId), {
      direction: input.direction,
      debtorName: input.debtorName,
      debtorPhone: input.debtorPhone,
      avatarId: input.avatarId,
      title: input.title,
      category: input.category,
      totalAmount: input.totalAmount,
      currency: input.currency,
      givenDate: input.givenDate,
      dueDate: input.dueDate,
      installmentPlan: input.installmentPlan,
      status: nextStatus,
      notes: input.notes,
      alertLevel: sanitizePersonAlertLevel(input.alertLevel),
      alertNote: (input.alertNote || '').trim().slice(0, FIELD_LIMITS.alertNoteMax),
      updatedAt: serverTimestamp(),
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, path);
  }
}

export async function logDebtPaymentInCloud(
  uid: string,
  debt: DebtRecord,
  payment: PaymentRecord,
  newPaidAmount: number
): Promise<void> {
  const newStatus = deriveDebtStatus(debt.totalAmount, newPaidAmount);
  const debtRef = doc(db, 'debts', debt.id);
  const paymentRef = doc(db, 'debts', debt.id, 'payments', payment.id);
  const path = `debts/${debt.id}/payments/${payment.id}`;

  try {
    const batch = writeBatch(db);
    batch.set(paymentRef, {
      ownerId: uid,
      debtId: debt.id,
      amount: payment.amount,
      paymentDate: payment.paymentDate,
      method: payment.method,
      note: payment.note.trim().slice(0, FIELD_LIMITS.paymentNoteMax),
      createdAt: serverTimestamp(),
    });
    batch.update(debtRef, {
      direction: debt.direction || 'receivable',
      avatarId: debt.avatarId || 'man_glasses',
      paidAmount: newPaidAmount,
      status: newStatus,
      updatedAt: serverTimestamp(),
    });
    await batch.commit();
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, path);
  }
}

export async function logDebtChargeInCloud(
  uid: string,
  debt: DebtRecord,
  charge: ChargeRecord,
  newTotal: number
): Promise<void> {
  const newStatus = deriveDebtStatus(newTotal, debt.paidAmount);
  const debtRef = doc(db, 'debts', debt.id);
  const chargeRef = doc(db, 'debts', debt.id, 'charges', charge.id);
  const path = `debts/${debt.id}/charges/${charge.id}`;

  try {
    const batch = writeBatch(db);
    batch.set(chargeRef, {
      ownerId: uid,
      debtId: debt.id,
      amount: charge.amount,
      chargeDate: charge.chargeDate,
      note: charge.note.trim().slice(0, FIELD_LIMITS.paymentNoteMax),
      createdAt: serverTimestamp(),
    });
    batch.update(debtRef, {
      totalAmount: newTotal,
      status: newStatus,
      updatedAt: serverTimestamp(),
    });
    await batch.commit();
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, path);
  }
}

export async function deleteDebtInCloud(uid: string, debtId: string): Promise<void> {
  const path = `debts/${debtId}`;
  try {
    const debtRef = doc(db, 'debts', debtId);
    const snap = await getDoc(debtRef);
    if (!snap.exists()) return;

    const paymentsSnap = await getDocs(
      query(collection(db, 'debts', debtId, 'payments'), where('ownerId', '==', uid))
    );
    const chargesSnap = await getDocs(
      query(collection(db, 'debts', debtId, 'charges'), where('ownerId', '==', uid))
    );
    const batch = writeBatch(db);
    for (const p of paymentsSnap.docs) {
      batch.delete(p.ref);
    }
    for (const c of chargesSnap.docs) {
      batch.delete(c.ref);
    }
    batch.delete(debtRef);
    await batch.commit();
  } catch (err) {
    try {
      await deleteDoc(doc(db, 'debts', debtId));
    } catch {
      handleFirestoreError(err, OperationType.DELETE, path);
    }
  }
}

// --- Wallets Cloud Operations ---

function cloudWalletId(uid: string, type: WalletType): string {
  return `${uid}_${type}`;
}

export async function ensureWalletInCloud(uid: string, wallet: WalletRecord): Promise<void> {
  const wid = cloudWalletId(uid, wallet.walletType);
  const ref = doc(db, 'wallets', wid);
  try {
    const snap = await getDoc(ref);
    if (!snap.exists()) {
      await setDoc(ref, {
        ownerId: uid,
        walletType: wallet.walletType,
        label: wallet.label.slice(0, 60),
        ...(wallet.iconId ? { iconId: sanitizeAnyWalletIconId(wallet.iconId) } : {}),
        balance: Math.max(0, roundMoney(wallet.balance)),
        currency: normalizeCurrency(wallet.currency),
        isHidden: Boolean(wallet.isHidden),
        recentNote: (wallet.recentNote || '').slice(0, FIELD_LIMITS.walletNoteMax),
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    }
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, `wallets/${wid}`);
  }
}

export async function applyWalletTransactionInCloud(
  uid: string,
  wallet: WalletRecord,
  tx: WalletTransaction,
  nextBalance: number
): Promise<void> {
  const wid = cloudWalletId(uid, wallet.walletType);
  await ensureWalletInCloud(uid, wallet);

  const walletRef = doc(db, 'wallets', wid);
  const txRef = doc(db, 'walletTransactions', tx.id);
  const path = `walletTransactions/${tx.id}`;

  try {
    const batch = writeBatch(db);
    batch.update(walletRef, {
      balance: nextBalance,
      currency: normalizeCurrency(wallet.currency),
      recentNote: (tx.note || (tx.type === 'add' ? 'Money added' : 'Money withdrawn')).slice(
        0,
        FIELD_LIMITS.walletNoteMax
      ),
      updatedAt: serverTimestamp(),
    });
    batch.set(txRef, {
      ownerId: uid,
      walletId: wid,
      walletType: wallet.walletType,
      ...(tx.walletLabel ? { walletLabel: tx.walletLabel.slice(0, 60) } : {}),
      type: tx.type,
      amount: tx.amount,
      note: tx.note.slice(0, FIELD_LIMITS.walletNoteMax),
      createdAt: serverTimestamp(),
    });
    await batch.commit();
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, path);
  }
}

export async function syncWalletHiddenInCloud(
  uid: string,
  wallet: WalletRecord,
  isHidden: boolean
): Promise<void> {
  const wid = cloudWalletId(uid, wallet.walletType);
  await ensureWalletInCloud(uid, wallet);
  try {
    await updateDoc(doc(db, 'wallets', wid), {
      isHidden,
      updatedAt: serverTimestamp(),
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, `wallets/${wid}`);
  }
}

export async function deleteWalletTransactionInCloud(
  uid: string,
  txId: string,
  updatedWallet?: WalletRecord
): Promise<void> {
  const txRef = doc(db, 'walletTransactions', txId);
  try {
    const snap = await getDoc(txRef);
    if (snap.exists()) {
      await deleteDoc(txRef);
    }
    if (updatedWallet) {
      const wid = cloudWalletId(uid, updatedWallet.walletType);
      await ensureWalletInCloud(uid, updatedWallet);
      await updateDoc(doc(db, 'wallets', wid), {
        balance: Math.max(0, roundMoney(updatedWallet.balance)),
        currency: normalizeCurrency(updatedWallet.currency),
        recentNote: (updatedWallet.recentNote || '').slice(0, FIELD_LIMITS.walletNoteMax),
        updatedAt: serverTimestamp(),
      });
    }
  } catch (err) {
    handleFirestoreError(err, OperationType.DELETE, `walletTransactions/${txId}`);
  }
}

// --- Full Cloud Backup & Restore ---

export async function pushLocalBackupToCloud(
  uid: string,
  state: LocalAppState
): Promise<void> {
  // 1. Sync user profile
  await syncProfileToCloud(uid, state.profile);

  // 2. Delete any locally deleted debts & wallet transactions from cloud
  for (const deletedId of state.deletedDebtIds) {
    await deleteDebtInCloud(uid, deletedId);
  }
  for (const deletedTxId of state.deletedWalletTxIds || []) {
    await deleteWalletTransactionInCloud(uid, deletedTxId);
  }

  // 3. Fetch existing cloud wallets & transactions
  const existingTxSnap = await getDocs(
    query(collection(db, 'walletTransactions'), where('ownerId', '==', uid))
  );
  const existingTxIds = new Set(existingTxSnap.docs.map((d) => d.id));

  for (const wallet of state.wallets) {
    const wid = cloudWalletId(uid, wallet.walletType);
    const wRef = doc(db, 'wallets', wid);
    const wSnap = await getDoc(wRef);

    const pendingTxs = state.walletTxs
      .filter((tx) => tx.walletType === wallet.walletType && !existingTxIds.has(tx.id))
      .sort((a, b) => txMillis(a.createdAt) - txMillis(b.createdAt));

    if (!wSnap.exists()) {
      // Replay from initial balance if possible so walletTransactions pass atomic balance rules
      let startBal = wallet.balance;
      for (const tx of pendingTxs) {
        startBal =
          tx.type === 'add'
            ? roundMoney(startBal - tx.amount)
            : roundMoney(startBal + tx.amount);
      }

      if (startBal >= 0 && pendingTxs.length > 0) {
        await setDoc(wRef, {
          ownerId: uid,
          walletType: wallet.walletType,
          label: wallet.label.slice(0, 60),
          ...(wallet.iconId ? { iconId: sanitizeAnyWalletIconId(wallet.iconId) } : {}),
          balance: startBal,
          currency: normalizeCurrency(wallet.currency),
          isHidden: Boolean(wallet.isHidden),
          recentNote: '',
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
        let running = startBal;
        for (const tx of pendingTxs) {
          running =
            tx.type === 'add'
              ? roundMoney(running + tx.amount)
              : Math.max(0, roundMoney(running - tx.amount));
          await applyWalletTransactionInCloud(
            uid,
            { ...wallet, balance: running },
            tx,
            running
          );
        }
      } else {
        await setDoc(wRef, {
          ownerId: uid,
          walletType: wallet.walletType,
          label: wallet.label.slice(0, 60),
          ...(wallet.iconId ? { iconId: sanitizeAnyWalletIconId(wallet.iconId) } : {}),
          balance: Math.max(0, roundMoney(wallet.balance)),
          currency: normalizeCurrency(wallet.currency),
          isHidden: Boolean(wallet.isHidden),
          recentNote: (wallet.recentNote || '').slice(0, FIELD_LIMITS.walletNoteMax),
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
      }
    } else {
      const cloudBal = Number((wSnap.data() as WalletRecord).balance || 0);
      let running = cloudBal;
      for (const tx of pendingTxs) {
        if (tx.type === 'withdraw' && tx.amount > running + 0.001) continue;
        running =
          tx.type === 'add'
            ? roundMoney(running + tx.amount)
            : Math.max(0, roundMoney(running - tx.amount));
        await applyWalletTransactionInCloud(
          uid,
          { ...wallet, balance: running },
          tx,
          running
        );
      }
      // Ensure final balance & metadata match local state
      await updateDoc(wRef, {
        ...(wallet.iconId ? { iconId: sanitizeAnyWalletIconId(wallet.iconId) } : {}),
        balance: Math.max(0, roundMoney(wallet.balance)),
        currency: normalizeCurrency(wallet.currency),
        isHidden: Boolean(wallet.isHidden),
        recentNote: (wallet.recentNote || '').slice(0, FIELD_LIMITS.walletNoteMax),
        updatedAt: serverTimestamp(),
      });
    }
  }

  // 4. Sync debts, charges, and payments
  for (const debt of state.debts) {
    const debtRef = doc(db, 'debts', debt.id);
    const snap = await getDoc(debtRef);
    const localCharges = [...(state.chargesByDebt[debt.id] || [])].sort((a, b) =>
      a.chargeDate.localeCompare(b.chargeDate)
    );
    const localPayments = [...(state.paymentsByDebt[debt.id] || [])].sort((a, b) =>
      a.paymentDate.localeCompare(b.paymentDate)
    );

    if (!snap.exists()) {
      const chargesSum = roundMoney(localCharges.reduce((s, c) => s + c.amount, 0));
      const baseTotal = Math.max(0.01, roundMoney(debt.totalAmount - chargesSum));

      const baseDebt: DebtRecord = {
        ...debt,
        ownerId: uid,
        totalAmount: baseTotal,
        paidAmount: 0,
        status: 'نشط',
      };
      await createDebtInCloud(uid, baseDebt);

      let runningTotal = baseTotal;
      for (const ch of localCharges) {
        const nextTotal = roundMoney(runningTotal + ch.amount);
        await logDebtChargeInCloud(
          uid,
          { ...baseDebt, totalAmount: runningTotal, paidAmount: 0 },
          ch,
          nextTotal
        );
        runningTotal = nextTotal;
      }

      let runningPaid = 0;
      for (const pay of localPayments) {
        const remaining = roundMoney(runningTotal - runningPaid);
        if (remaining <= 0) break;
        const amt = Math.min(remaining, roundMoney(pay.amount));
        if (amt <= 0) continue;
        const nextPaid = amt >= remaining - 0.001 ? runningTotal : roundMoney(runningPaid + amt);
        await logDebtPaymentInCloud(
          uid,
          {
            ...baseDebt,
            totalAmount: runningTotal,
            paidAmount: runningPaid,
            status: deriveDebtStatus(runningTotal, runningPaid),
          },
          { ...pay, amount: amt },
          nextPaid
        );
        runningPaid = nextPaid;
      }

      // Handle any paidAmount difference from legacy JSON imports without payment rows
      const missingPaid = roundMoney(debt.paidAmount - runningPaid);
      if (missingPaid > 0.005 && runningPaid < runningTotal) {
        const amt = Math.min(roundMoney(runningTotal - runningPaid), missingPaid);
        const nextPaid =
          amt >= runningTotal - runningPaid - 0.001 ? runningTotal : roundMoney(runningPaid + amt);
        await logDebtPaymentInCloud(
          uid,
          {
            ...baseDebt,
            totalAmount: runningTotal,
            paidAmount: runningPaid,
            status: deriveDebtStatus(runningTotal, runningPaid),
          },
          {
            id: generateLocalId('pay'),
            ownerId: uid,
            debtId: debt.id,
            amount: amt,
            paymentDate: debt.givenDate,
            method: 'نقدي',
            note: 'مزامنة تلقائية',
          },
          nextPaid
        );
      }
    } else {
      const cloudDebt = snap.data() as DebtRecord;
      const cloudChargesSnap = await getDocs(
        query(collection(db, 'debts', debt.id, 'charges'), where('ownerId', '==', uid))
      );
      const cloudChargeIds = new Set(cloudChargesSnap.docs.map((d) => d.id));
      const cloudPaymentsSnap = await getDocs(
        query(collection(db, 'debts', debt.id, 'payments'), where('ownerId', '==', uid))
      );
      const cloudPaymentIds = new Set(cloudPaymentsSnap.docs.map((d) => d.id));

      let runningTotal = Number(cloudDebt.totalAmount || 0);
      let runningPaid = Number(cloudDebt.paidAmount || 0);

      for (const ch of localCharges) {
        if (cloudChargeIds.has(ch.id)) continue;
        const nextTotal = roundMoney(runningTotal + ch.amount);
        await logDebtChargeInCloud(
          uid,
          { ...debt, totalAmount: runningTotal, paidAmount: runningPaid },
          ch,
          nextTotal
        );
        runningTotal = nextTotal;
      }

      for (const pay of localPayments) {
        if (cloudPaymentIds.has(pay.id)) continue;
        const remaining = roundMoney(runningTotal - runningPaid);
        if (remaining <= 0) break;
        const amt = Math.min(remaining, roundMoney(pay.amount));
        if (amt <= 0) continue;
        const nextPaid = amt >= remaining - 0.001 ? runningTotal : roundMoney(runningPaid + amt);
        await logDebtPaymentInCloud(
          uid,
          {
            ...debt,
            totalAmount: runningTotal,
            paidAmount: runningPaid,
            status: deriveDebtStatus(runningTotal, runningPaid),
          },
          { ...pay, amount: amt },
          nextPaid
        );
        runningPaid = nextPaid;
      }

      // Sync edited metadata if debt is not settled in cloud
      if (deriveDebtStatus(runningTotal, runningPaid) !== 'محصل') {
        const targetTotal = Math.max(runningPaid, debt.totalAmount);
        await updateDebtDetailsInCloud(debt.id, runningPaid, {
          direction: debt.direction,
          debtorName: debt.debtorName,
          debtorPhone: debt.debtorPhone,
          avatarId: debt.avatarId,
          title: debt.title,
          category: debt.category,
          totalAmount: targetTotal,
          currency: normalizeCurrency(debt.currency),
          givenDate: debt.givenDate,
          dueDate: debt.dueDate,
          installmentPlan: debt.installmentPlan,
          notes: debt.notes,
          alertLevel: debt.alertLevel,
          alertNote: debt.alertNote,
        });
      }
    }
  }
}

export async function pullCloudBackup(uid: string): Promise<{
  hasCloudData: boolean;
  profile?: UserProfile;
  debts: DebtRecord[];
  paymentsByDebt: Record<string, PaymentRecord[]>;
  chargesByDebt: Record<string, ChargeRecord[]>;
  wallets: WalletRecord[];
  walletTxs: WalletTransaction[];
}> {
  const userSnap = await getDoc(doc(db, 'users', uid));
  let profile: UserProfile | undefined;
  if (userSnap.exists()) {
    const raw = userSnap.data() as Partial<UserProfile>;
    profile = {
      uid,
      displayName: (raw.displayName || 'حسابي').slice(0, FIELD_LIMITS.displayNameMax),
      avatarUrl: raw.avatarUrl || 'boy',
      statusActive: typeof raw.statusActive === 'boolean' ? raw.statusActive : true,
      statusLabel: typeof raw.statusLabel === 'string' ? raw.statusLabel : 'نشط الآن',
      statusColor: sanitizeStatusColor(raw.statusColor),
      avatarRingColor: sanitizeAvatarRingColor(raw.avatarRingColor),
      avatarRingStyle: sanitizeAvatarRingStyle(raw.avatarRingStyle),
      theme: raw.theme && VALID_THEMES.includes(raw.theme) ? raw.theme : 'mint',
      followPhoneTheme: Boolean(raw.followPhoneTheme),
      autoAppIconByTheme: Boolean(raw.autoAppIconByTheme),
      language: raw.language && VALID_LANGS.includes(raw.language) ? raw.language : 'ar',
      defaultCurrency: normalizeCurrency(raw.defaultCurrency),
      iconSize: sanitizeIconSize(raw.iconSize, 'sm'),
      navIconSize: sanitizeIconSize(raw.navIconSize ?? raw.iconSize, 'sm'),
      avatarSize: sanitizeIconSize(raw.avatarSize, 'md'),
      profileAvatarSize: sanitizeIconSize(raw.profileAvatarSize ?? raw.avatarSize, 'md'),
      walletImageSize: sanitizeIconSize(raw.walletImageSize ?? raw.avatarSize, 'md'),
      iconStyle: sanitizeIconStyle(raw.iconStyle),
      sectionIconStyles: sanitizeSectionIconStyles(raw.sectionIconStyles),
      pageSettings: sanitizePageSettings(raw.pageSettings),
      navSoundEnabled: typeof raw.navSoundEnabled === 'boolean' ? raw.navSoundEnabled : true,
      appIconId: sanitizeAppIconId(raw.appIconId),
      navIcons: sanitizeNavIcons(raw.navIcons),
      refreshRateHz: sanitizeRefreshRateHz(raw.refreshRateHz),
      notificationSettings: sanitizeNotificationSettings(raw.notificationSettings),
      hideAmounts: Boolean(raw.hideAmounts),
      showPrivacyToggle: typeof raw.showPrivacyToggle === 'boolean' ? raw.showPrivacyToggle : true,
      hideWalletAmounts: Boolean(raw.hideWalletAmounts),
      showWalletPrivacyToggle:
        typeof raw.showWalletPrivacyToggle === 'boolean' ? raw.showWalletPrivacyToggle : true,
      wallpaperId: sanitizeWallpaperId(raw.wallpaperId),
      walletIcons: sanitizeWalletIcons(raw.walletIcons),
    };
  }

  const debtsSnap = await getDocs(
    query(collection(db, 'debts'), where('ownerId', '==', uid))
  );
  const debts: DebtRecord[] = debtsSnap.docs
    .map((d) => {
      const raw = d.data() as Partial<DebtRecord>;
      return {
        id: d.id,
        ownerId: uid,
        direction: (raw.direction === 'payable' ? 'payable' : 'receivable') as DebtRecord['direction'],
        debtorName: raw.debtorName || '',
        debtorPhone: raw.debtorPhone || '',
        avatarId: raw.avatarId || 'man_glasses',
        title: raw.title || '',
        category: raw.category || 'سلفة شخصية',
        totalAmount: Number(raw.totalAmount || 0),
        paidAmount: Number(raw.paidAmount || 0),
        currency: normalizeCurrency(raw.currency),
        givenDate: raw.givenDate || '',
        dueDate: raw.dueDate || '',
        installmentPlan: raw.installmentPlan || 'دفعة واحدة',
        status: raw.status || 'نشط',
        notes: raw.notes || '',
        alertLevel: sanitizePersonAlertLevel(raw.alertLevel),
        alertNote: String(raw.alertNote || '').slice(0, FIELD_LIMITS.alertNoteMax),
      };
    })
    .sort((a, b) => a.dueDate.localeCompare(b.dueDate));

  const paymentsByDebt: Record<string, PaymentRecord[]> = {};
  const chargesByDebt: Record<string, ChargeRecord[]> = {};

  for (const debt of debts) {
    const [paySnap, chSnap] = await Promise.all([
      getDocs(query(collection(db, 'debts', debt.id, 'payments'), where('ownerId', '==', uid))),
      getDocs(query(collection(db, 'debts', debt.id, 'charges'), where('ownerId', '==', uid))),
    ]);

    paymentsByDebt[debt.id] = paySnap.docs
      .map((d) => {
        const raw = d.data() as Omit<PaymentRecord, 'id'>;
        return {
          ...raw,
          id: d.id,
          createdAt: serializeTimestamp(raw.createdAt),
        };
      })
      .sort((a, b) => b.paymentDate.localeCompare(a.paymentDate));

    chargesByDebt[debt.id] = chSnap.docs
      .map((d) => {
        const raw = d.data() as Omit<ChargeRecord, 'id'>;
        return {
          ...raw,
          id: d.id,
          createdAt: serializeTimestamp(raw.createdAt),
        };
      })
      .sort((a, b) => b.chargeDate.localeCompare(a.chargeDate));
  }

  const walletsSnap = await getDocs(
    query(collection(db, 'wallets'), where('ownerId', '==', uid))
  );
  const rawWallets: WalletRecord[] = walletsSnap.docs.map((d) => {
    const raw = d.data() as Omit<WalletRecord, 'id'>;
    return {
      ...raw,
      id: `wallet_${raw.walletType}`,
      currency: normalizeCurrency(raw.currency),
    };
  });

  const wallets = ensureAllDefaultWallets(
    rawWallets,
    profile?.defaultCurrency || 'EGP'
  );

  const txSnap = await getDocs(
    query(collection(db, 'walletTransactions'), where('ownerId', '==', uid))
  );
  const walletTxs: WalletTransaction[] = txSnap.docs
    .map((d) => {
      const raw = d.data() as Omit<WalletTransaction, 'id'>;
      return {
        ...raw,
        id: d.id,
        walletId: `wallet_${raw.walletType}`,
        createdAt: serializeTimestamp(raw.createdAt),
      };
    })
    .sort((a, b) => txMillis(b.createdAt) - txMillis(a.createdAt));

  const hasCloudData =
    userSnap.exists() ||
    debts.length > 0 ||
    rawWallets.some((w) => w.balance > 0 || w.isHidden) ||
    walletTxs.length > 0;

  return {
    hasCloudData,
    profile,
    debts,
    paymentsByDebt,
    chargesByDebt,
    wallets,
    walletTxs,
  };
}

// --- Full JSON Backup & Restore (Works Locally & Offline) ---

export interface NativeBackupExportAdapter {
  isNativePlatform(): boolean;
  saveViaNativeMediaStore?(
    fileName: string,
    content: string
  ): Promise<{ uri: string; shareUri: string } | null>;
  writeDocumentsFile(fileName: string, content: string): Promise<{ uri: string }>;
  writeDataFile?(fileName: string, content: string): Promise<{ uri: string }>;
  writeCacheFile?(fileName: string, content: string): Promise<{ uri: string }>;
  shareFile(options: { title: string; url: string; dialogTitle: string }): Promise<void>;
}

const DEFAULT_NATIVE_EXPORT_ADAPTER: NativeBackupExportAdapter = {
  isNativePlatform: () => Capacitor.isNativePlatform(),
  saveViaNativeMediaStore: async (fileName: string, content: string) => {
    try {
      const win = typeof window !== 'undefined' ? (window as unknown as Record<string, unknown>) : null;
      const bridge = (win?.MoamenNative || win?.MoamenNativeBridge) as
        | { saveDocumentFile?: (name: string, body: string) => string }
        | undefined;
      if (!bridge?.saveDocumentFile) return null;
      const raw = bridge.saveDocumentFile(fileName, content);
      const parsed = JSON.parse(raw) as {
        ok?: boolean;
        documentsUri?: string;
        shareUri?: string;
        uri?: string;
      };
      if (parsed?.ok) {
        return {
          uri: parsed.uri || parsed.documentsUri || parsed.shareUri || '',
          shareUri: parsed.shareUri || parsed.uri || '',
        };
      }
      return null;
    } catch {
      return null;
    }
  },
  writeDocumentsFile: async (fileName: string, content: string) => {
    const res = await Filesystem.writeFile({
      path: fileName,
      data: content,
      directory: Directory.Documents,
      encoding: Encoding.UTF8,
      recursive: true,
    });
    return { uri: res.uri };
  },
  writeDataFile: async (fileName: string, content: string) => {
    const res = await Filesystem.writeFile({
      path: fileName,
      data: content,
      directory: Directory.Data,
      encoding: Encoding.UTF8,
      recursive: true,
    });
    return { uri: res.uri };
  },
  writeCacheFile: async (fileName: string, content: string) => {
    const res = await Filesystem.writeFile({
      path: fileName,
      data: content,
      directory: Directory.Cache,
      encoding: Encoding.UTF8,
      recursive: true,
    });
    return { uri: res.uri };
  },
  shareFile: async ({ title, url, dialogTitle }) => {
    await Share.share({
      title,
      files: url.startsWith('file:') ? [url] : undefined,
      url: url.startsWith('file:') ? undefined : url,
      dialogTitle,
    });
  },
};

export interface ExportBackupResult {
  fileName: string;
  uri?: string;
  platform: 'native' | 'web';
}

export async function exportFullBackupJSON(
  profile: UserProfile,
  debts: DebtRecord[],
  wallets: WalletRecord[],
  adapter: NativeBackupExportAdapter = DEFAULT_NATIVE_EXPORT_ADAPTER
): Promise<ExportBackupResult> {
  const payload: HesabatyBackupPayload = {
    version: 1,
    exportedAt: new Date().toISOString(),
    profile: {
      displayName: profile.displayName,
      avatarUrl: profile.avatarUrl,
      statusActive: profile.statusActive,
      statusLabel: profile.statusLabel,
      statusColor: sanitizeStatusColor(profile.statusColor),
      avatarRingColor: sanitizeAvatarRingColor(profile.avatarRingColor),
      avatarRingStyle: sanitizeAvatarRingStyle(profile.avatarRingStyle),
      theme: profile.theme,
      followPhoneTheme: Boolean(profile.followPhoneTheme),
      autoAppIconByTheme: Boolean(profile.autoAppIconByTheme),
      language: profile.language,
      defaultCurrency: profile.defaultCurrency,
      iconSize: sanitizeIconSize(profile.iconSize, 'sm'),
      navIconSize: sanitizeIconSize(profile.navIconSize ?? profile.iconSize, 'sm'),
      avatarSize: sanitizeIconSize(profile.avatarSize, 'md'),
      profileAvatarSize: sanitizeIconSize(profile.profileAvatarSize ?? profile.avatarSize, 'md'),
      walletImageSize: sanitizeIconSize(profile.walletImageSize ?? profile.avatarSize, 'md'),
      iconStyle: sanitizeIconStyle(profile.iconStyle),
      sectionIconStyles: sanitizeSectionIconStyles(profile.sectionIconStyles),
      pageSettings: sanitizePageSettings(profile.pageSettings),
      navSoundEnabled: profile.navSoundEnabled !== false,
      appIconId: sanitizeAppIconId(profile.appIconId),
      navIcons: sanitizeNavIcons(profile.navIcons),
      refreshRateHz: sanitizeRefreshRateHz(profile.refreshRateHz),
      notificationSettings: sanitizeNotificationSettings(profile.notificationSettings),
      hideAmounts: Boolean(profile.hideAmounts),
      showPrivacyToggle: profile.showPrivacyToggle !== false,
      hideWalletAmounts: Boolean(profile.hideWalletAmounts),
      showWalletPrivacyToggle: profile.showWalletPrivacyToggle !== false,
      wallpaperId: sanitizeWallpaperId(profile.wallpaperId),
      walletIcons: sanitizeWalletIcons(profile.walletIcons),
      walletSummarySettings: sanitizeWalletSummarySettings(profile.walletSummarySettings),
      uiScaleSettings: sanitizeUiScaleSettings(profile.uiScaleSettings),
    },
    debts: debts.map((d) => ({
      direction: d.direction,
      debtorName: d.debtorName,
      debtorPhone: d.debtorPhone,
      avatarId: d.avatarId,
      title: d.title,
      category: d.category,
      totalAmount: d.totalAmount,
      paidAmount: d.paidAmount,
      currency: d.currency,
      givenDate: d.givenDate,
      dueDate: d.dueDate,
      installmentPlan: d.installmentPlan,
      notes: d.notes,
      alertLevel: sanitizePersonAlertLevel(d.alertLevel),
      alertNote: String(d.alertNote || '').slice(0, FIELD_LIMITS.alertNoteMax),
    })),
    wallets: wallets.map((w) => ({
      walletType: w.walletType,
      label: w.label,
      ...(w.iconId ? { iconId: sanitizeAnyWalletIconId(w.iconId) } : {}),
      balance: w.balance,
      currency: w.currency,
      isHidden: w.isHidden,
      recentNote: w.recentNote,
    })),
  };

  const fileName = `hesabaty-backup-${new Date().toISOString().slice(0, 10)}.json`;
  const jsonContent = JSON.stringify(payload, null, 2);

  if (adapter.isNativePlatform()) {
    let savedUri = '';
    let shareUri = '';
    let savedToDocuments = false;
    let lastWriteError: unknown = null;

    if (adapter.saveViaNativeMediaStore) {
      const nativeDoc = await adapter.saveViaNativeMediaStore(fileName, jsonContent);
      if (nativeDoc) {
        savedUri = nativeDoc.uri;
        shareUri = nativeDoc.shareUri;
        savedToDocuments = true;
      }
    }

    if (!savedToDocuments) {
      try {
        const docRes = await adapter.writeDocumentsFile(fileName, jsonContent);
        savedUri = docRes.uri;
        savedToDocuments = true;
      } catch (docErr) {
        lastWriteError = docErr;
        try {
          const stamped = `Moamen/hesabaty-backup-${new Date()
            .toISOString()
            .replace(/[:.]/g, '-')
            .slice(0, 19)}.json`;
          const subDocRes = await adapter.writeDocumentsFile(stamped, jsonContent);
          savedUri = subDocRes.uri;
          savedToDocuments = true;
        } catch (subDocErr) {
          lastWriteError = subDocErr;
        }
      }
    }

    if (!shareUri && adapter.writeCacheFile) {
      try {
        const cached = await adapter.writeCacheFile(fileName, jsonContent);
        shareUri = cached.uri;
        if (!savedUri) savedUri = cached.uri;
      } catch (cacheErr) {
        if (!lastWriteError) lastWriteError = cacheErr;
      }
    }

    if (!savedUri && adapter.writeDataFile) {
      try {
        const dataRes = await adapter.writeDataFile(fileName, jsonContent);
        savedUri = dataRes.uri;
        if (!shareUri) shareUri = dataRes.uri;
      } catch (dataErr) {
        if (!lastWriteError) lastWriteError = dataErr;
      }
    }

    if (!savedUri && !shareUri) {
      console.warn('[Moamen Export] Native filesystem write failed, using web blob fallback');
      const blob = new Blob([jsonContent], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = fileName;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      URL.revokeObjectURL(url);
      return {
        fileName,
        platform: 'web',
      };
    }

    const targetShareUri = shareUri || savedUri;
    try {
      await adapter.shareFile({
        title: fileName,
        url: targetShareUri,
        dialogTitle: fileName,
      });
    } catch (shareErr) {
      const shareMsg = shareErr instanceof Error ? shareErr.message : String(shareErr ?? '');
      const lower = shareMsg.toLowerCase();
      if (lower.includes('cancel') || lower.includes('abort')) {
        // User dismissed share sheet; if file was saved locally we still report success
      } else if (savedToDocuments) {
        console.warn('[Moamen Export] Share sheet failed after saving to Documents:', shareErr);
      } else {
        throw shareErr;
      }
    }

    return {
      fileName,
      uri: savedUri || shareUri,
      platform: 'native',
    };
  }

  const blob = new Blob([jsonContent], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = fileName;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
  return {
    fileName,
    platform: 'web',
  };
}

export function parseBackupJSONToState(
  current: LocalAppState,
  rawJsonText: string
): { nextState: LocalAppState; importedDebts: number; importedWallets: number } {
  const parsed = JSON.parse(rawJsonText) as Partial<HesabatyBackupPayload>;
  if (!parsed || parsed.version !== 1 || !Array.isArray(parsed.debts)) {
    throw new Error('ملف النسخة الاحتياطية غير صالح أو تالف.');
  }

  let nextProfile = { ...current.profile };
  if (parsed.profile) {
    const safeTheme =
      parsed.profile.theme && THEMES[parsed.profile.theme] ? parsed.profile.theme : 'mint';
    nextProfile = {
      ...nextProfile,
      displayName: (parsed.profile.displayName || 'حسابي').slice(0, FIELD_LIMITS.displayNameMax),
      avatarUrl: (parsed.profile.avatarUrl || 'boy').slice(0, FIELD_LIMITS.avatarMax),
      statusActive: Boolean(parsed.profile.statusActive),
      statusLabel: (parsed.profile.statusLabel || '').slice(0, FIELD_LIMITS.statusLabelMax),
      statusColor: sanitizeStatusColor(parsed.profile.statusColor),
      avatarRingColor: sanitizeAvatarRingColor(parsed.profile.avatarRingColor),
      avatarRingStyle: sanitizeAvatarRingStyle(parsed.profile.avatarRingStyle),
      theme: safeTheme,
      followPhoneTheme: Boolean(parsed.profile.followPhoneTheme),
      autoAppIconByTheme: Boolean(parsed.profile.autoAppIconByTheme),
      language: parsed.profile.language === 'en' ? 'en' : 'ar',
      defaultCurrency: normalizeCurrency(parsed.profile.defaultCurrency),
      iconSize: sanitizeIconSize(parsed.profile.iconSize, 'sm'),
      navIconSize: sanitizeIconSize(parsed.profile.navIconSize ?? parsed.profile.iconSize, 'sm'),
      avatarSize: sanitizeIconSize(parsed.profile.avatarSize, 'md'),
      profileAvatarSize: sanitizeIconSize(parsed.profile.profileAvatarSize ?? parsed.profile.avatarSize, 'md'),
      walletImageSize: sanitizeIconSize(parsed.profile.walletImageSize ?? parsed.profile.avatarSize, 'md'),
      iconStyle: sanitizeIconStyle(parsed.profile.iconStyle),
      sectionIconStyles: sanitizeSectionIconStyles(parsed.profile.sectionIconStyles),
      pageSettings: sanitizePageSettings(parsed.profile.pageSettings),
      navSoundEnabled:
        typeof parsed.profile.navSoundEnabled === 'boolean'
          ? parsed.profile.navSoundEnabled
          : nextProfile.navSoundEnabled,
      appIconId: sanitizeAppIconId(parsed.profile.appIconId),
      navIcons: parsed.profile.navIcons
        ? sanitizeNavIcons(parsed.profile.navIcons)
        : nextProfile.navIcons,
      refreshRateHz:
        parsed.profile.refreshRateHz !== undefined
          ? sanitizeRefreshRateHz(parsed.profile.refreshRateHz)
          : nextProfile.refreshRateHz,
      notificationSettings:
        parsed.profile.notificationSettings !== undefined
          ? sanitizeNotificationSettings(parsed.profile.notificationSettings)
          : nextProfile.notificationSettings,
      hideAmounts:
        typeof parsed.profile.hideAmounts === 'boolean'
          ? parsed.profile.hideAmounts
          : nextProfile.hideAmounts,
      showPrivacyToggle:
        typeof parsed.profile.showPrivacyToggle === 'boolean'
          ? parsed.profile.showPrivacyToggle
          : nextProfile.showPrivacyToggle,
      hideWalletAmounts:
        typeof parsed.profile.hideWalletAmounts === 'boolean'
          ? parsed.profile.hideWalletAmounts
          : nextProfile.hideWalletAmounts,
      showWalletPrivacyToggle:
        typeof parsed.profile.showWalletPrivacyToggle === 'boolean'
          ? parsed.profile.showWalletPrivacyToggle
          : nextProfile.showWalletPrivacyToggle,
      wallpaperId:
        parsed.profile.wallpaperId !== undefined
          ? sanitizeWallpaperId(parsed.profile.wallpaperId)
          : nextProfile.wallpaperId,
      walletIcons:
        parsed.profile.walletIcons !== undefined
          ? sanitizeWalletIcons(parsed.profile.walletIcons)
          : nextProfile.walletIcons,
      walletSummarySettings: sanitizeWalletSummarySettings(parsed.profile.walletSummarySettings),
      uiScaleSettings: sanitizeUiScaleSettings(parsed.profile.uiScaleSettings),
    };
  }

  const nextDebts = [...current.debts];
  const nextPaymentsByDebt = { ...current.paymentsByDebt };
  let importedDebts = 0;

  for (const d of parsed.debts) {
    if (!d.debtorName || !d.totalAmount || d.totalAmount <= 0) continue;
    const total = roundMoney(Number(d.totalAmount));
    const paid = Math.min(total, Math.max(0, roundMoney(Number(d.paidAmount || 0))));
    const id = generateLocalId('debt');
    const givenDate = /^\d{4}-\d{2}-\d{2}$/.test(String(d.givenDate))
      ? String(d.givenDate)
      : new Date().toISOString().slice(0, 10);
    const dueDate = d.dueDate && /^\d{4}-\d{2}-\d{2}$/.test(String(d.dueDate).trim())
      ? String(d.dueDate).trim()
      : null;

    const record: DebtRecord = {
      id,
      ownerId: current.profile.uid,
      direction: d.direction === 'payable' ? 'payable' : 'receivable',
      debtorName: String(d.debtorName).slice(0, FIELD_LIMITS.debtorNameMax),
      debtorPhone: String(d.debtorPhone || '').slice(0, FIELD_LIMITS.debtorPhoneMax),
      avatarId: String(d.avatarId || 'boy').slice(0, FIELD_LIMITS.avatarMax),
      title: String(d.title || 'مستحق مالي').slice(0, FIELD_LIMITS.titleMax),
      category: d.category || 'سلفة شخصية',
      totalAmount: total,
      paidAmount: paid,
      currency: normalizeCurrency(d.currency),
      givenDate,
      dueDate,
      installmentPlan: d.installmentPlan || 'دفعة واحدة',
      status: deriveDebtStatus(total, paid),
      notes: String(d.notes || '').slice(0, FIELD_LIMITS.notesMax),
      alertLevel: sanitizePersonAlertLevel(d.alertLevel),
      alertNote: String(d.alertNote || '').slice(0, FIELD_LIMITS.alertNoteMax),
    };
    nextDebts.push(record);
    if (paid > 0) {
      nextPaymentsByDebt[id] = [
        {
          id: generateLocalId('pay'),
          ownerId: current.profile.uid,
          debtId: id,
          amount: paid,
          paymentDate: givenDate,
          method: 'نقدي',
          note: 'استرجاع من نسخة احتياطية',
          createdAt: new Date().toISOString(),
        },
      ];
    }
    importedDebts += 1;
  }
  nextDebts.sort((a, b) => compareDueDates(a.dueDate, b.dueDate));

  const walletsByType = new Map<WalletType, WalletRecord>(
    current.wallets.map((w) => [w.walletType, { ...w }])
  );
  let importedWallets = 0;
  if (Array.isArray(parsed.wallets)) {
    for (const w of parsed.wallets) {
      if (!w || typeof w.walletType !== 'string' || !/^[a-zA-Z0-9_-]{1,64}$/.test(w.walletType)) continue;
      walletsByType.set(w.walletType, {
        id: `wallet_${w.walletType}`,
        ownerId: current.profile.uid,
        walletType: w.walletType,
        label: String(w.label || w.walletType).slice(0, 60),
        ...(!isBuiltinWalletType(w.walletType) || w.iconId
          ? { iconId: sanitizeAnyWalletIconId(w.iconId) }
          : {}),
        balance: Math.max(0, roundMoney(Number(w.balance || 0))),
        currency: normalizeCurrency(w.currency),
        isHidden: Boolean(w.isHidden),
        recentNote: String(w.recentNote || '').slice(0, FIELD_LIMITS.walletNoteMax),
      });
      importedWallets += 1;
    }
  }

  return {
    nextState: {
      ...current,
      profile: nextProfile,
      debts: nextDebts,
      paymentsByDebt: nextPaymentsByDebt,
      wallets: ensureAllDefaultWallets(Array.from(walletsByType.values()), nextProfile.defaultCurrency),
    },
    importedDebts,
    importedWallets,
  };
}

// --- Authenticated User Cloud Backup (users/{uid}/backups/latest) ---

function buildSanitizedVaultFields(state: LocalAppState) {
  const p = state.profile;
  const safeTheme = VALID_THEMES.includes(p.theme) ? p.theme : 'mint';
  const safeLang = VALID_LANGS.includes(p.language) ? p.language : 'ar';
  const safeCurrency = normalizeCurrency(p.defaultCurrency);

  const profile = {
    displayName: (p.displayName || 'حسابي').trim().slice(0, FIELD_LIMITS.displayNameMax) || 'حسابي',
    avatarUrl: (p.avatarUrl || 'boy').slice(0, FIELD_LIMITS.avatarMax),
    statusActive: Boolean(p.statusActive),
    statusLabel: (p.statusLabel || '').trim().slice(0, FIELD_LIMITS.statusLabelMax),
    statusColor: sanitizeStatusColor(p.statusColor),
    theme: safeTheme,
    followPhoneTheme: Boolean(p.followPhoneTheme),
    autoAppIconByTheme: Boolean(p.autoAppIconByTheme),
    language: safeLang,
    defaultCurrency: safeCurrency,
    iconSize: sanitizeIconSize(p.iconSize, 'sm'),
    navIconSize: sanitizeIconSize(p.navIconSize ?? p.iconSize, 'sm'),
    avatarSize: sanitizeIconSize(p.avatarSize, 'md'),
    profileAvatarSize: sanitizeIconSize(p.profileAvatarSize ?? p.avatarSize, 'md'),
    walletImageSize: sanitizeIconSize(p.walletImageSize ?? p.avatarSize, 'md'),
    iconStyle: sanitizeIconStyle(p.iconStyle),
    sectionIconStyles: sanitizeSectionIconStyles(p.sectionIconStyles),
    pageSettings: sanitizePageSettings(p.pageSettings),
    navSoundEnabled: p.navSoundEnabled !== false,
    appIconId: sanitizeAppIconId(p.appIconId),
    navIcons: sanitizeNavIcons(p.navIcons),
    refreshRateHz: sanitizeRefreshRateHz(p.refreshRateHz),
    notificationSettings: sanitizeNotificationSettings(p.notificationSettings),
    hideAmounts: Boolean(p.hideAmounts),
    showPrivacyToggle: p.showPrivacyToggle !== false,
    hideWalletAmounts: Boolean(p.hideWalletAmounts),
    showWalletPrivacyToggle: p.showWalletPrivacyToggle !== false,
    wallpaperId: sanitizeWallpaperId(p.wallpaperId),
    walletIcons: sanitizeWalletIcons(p.walletIcons),
  };

  const debts = state.debts.slice(0, 500).map((d) => ({
    id: String(d.id || generateLocalId('debt')).slice(0, 128),
    direction: d.direction === 'payable' ? 'payable' : 'receivable',
    debtorName: String(d.debtorName || '').slice(0, FIELD_LIMITS.debtorNameMax),
    debtorPhone: String(d.debtorPhone || '').slice(0, FIELD_LIMITS.debtorPhoneMax),
    avatarId: String(d.avatarId || 'boy').slice(0, FIELD_LIMITS.avatarMax),
    title: String(d.title || 'مستحق مالي').slice(0, FIELD_LIMITS.titleMax),
    category: d.category || 'سلفة شخصية',
    totalAmount: Math.min(FIELD_LIMITS.maxAmount, Math.max(0.01, roundMoney(Number(d.totalAmount) || 0.01))),
    paidAmount: Math.max(0, roundMoney(Number(d.paidAmount) || 0)),
    currency: normalizeCurrency(d.currency),
    givenDate: /^\d{4}-\d{2}-\d{2}$/.test(String(d.givenDate)) ? String(d.givenDate) : new Date().toISOString().slice(0, 10),
    dueDate: /^\d{4}-\d{2}-\d{2}$/.test(String(d.dueDate)) ? String(d.dueDate) : new Date().toISOString().slice(0, 10),
    installmentPlan: d.installmentPlan || 'دفعة واحدة',
    status: deriveDebtStatus(
      Math.max(0.01, roundMoney(Number(d.totalAmount) || 0.01)),
      Math.max(0, roundMoney(Number(d.paidAmount) || 0))
    ),
    notes: String(d.notes || '').slice(0, FIELD_LIMITS.notesMax),
    alertLevel: sanitizePersonAlertLevel(d.alertLevel),
    alertNote: String(d.alertNote || '').slice(0, FIELD_LIMITS.alertNoteMax),
  }));

  const allowedDebtIds = new Set(debts.map((d) => d.id));

  const paymentsByDebt: Record<string, PaymentRecord[]> = {};
  for (const [debtId, list] of Object.entries(state.paymentsByDebt || {})) {
    if (!allowedDebtIds.has(debtId) || !Array.isArray(list)) continue;
    paymentsByDebt[debtId] = list.slice(0, 100).map((pay) => ({
      id: String(pay.id || generateLocalId('pay')).slice(0, 128),
      ownerId: 'local',
      debtId,
      amount: Math.max(0.01, roundMoney(Number(pay.amount) || 0.01)),
      paymentDate: /^\d{4}-\d{2}-\d{2}$/.test(String(pay.paymentDate))
        ? String(pay.paymentDate)
        : new Date().toISOString().slice(0, 10),
      method: pay.method || 'نقدي',
      note: String(pay.note || '').slice(0, FIELD_LIMITS.paymentNoteMax),
      createdAt: serializeTimestamp(pay.createdAt),
    }));
  }

  const chargesByDebt: Record<string, ChargeRecord[]> = {};
  for (const [debtId, list] of Object.entries(state.chargesByDebt || {})) {
    if (!allowedDebtIds.has(debtId) || !Array.isArray(list)) continue;
    chargesByDebt[debtId] = list.slice(0, 100).map((ch) => ({
      id: String(ch.id || generateLocalId('chg')).slice(0, 128),
      ownerId: 'local',
      debtId,
      amount: Math.max(0.01, roundMoney(Number(ch.amount) || 0.01)),
      chargeDate: /^\d{4}-\d{2}-\d{2}$/.test(String(ch.chargeDate))
        ? String(ch.chargeDate)
        : new Date().toISOString().slice(0, 10),
      note: String(ch.note || '').slice(0, FIELD_LIMITS.paymentNoteMax),
      createdAt: serializeTimestamp(ch.createdAt),
    }));
  }

  const wallets = ensureAllDefaultWallets(state.wallets || [], safeCurrency)
    .slice(0, 20)
    .map((w) => ({
      id: `wallet_${w.walletType}`,
      walletType: w.walletType,
      label: String(w.label || w.walletType).slice(0, 60),
      ...(!isBuiltinWalletType(w.walletType) || w.iconId
        ? { iconId: sanitizeAnyWalletIconId(w.iconId, 'app_bank_card') }
        : {}),
      balance: Math.max(0, roundMoney(Number(w.balance) || 0)),
      currency: normalizeCurrency(w.currency),
      isHidden: Boolean(w.isHidden),
      recentNote: String(w.recentNote || '').slice(0, FIELD_LIMITS.walletNoteMax),
    }));

  const walletTxs = (state.walletTxs || []).slice(0, 500).map((tx) => ({
    id: String(tx.id || generateLocalId('wtx')).slice(0, 128),
    walletId: `wallet_${tx.walletType}`,
    walletType: tx.walletType,
    ...(tx.walletLabel ? { walletLabel: String(tx.walletLabel).slice(0, 60) } : {}),
    type: tx.type === 'withdraw' ? 'withdraw' : 'add',
    amount: Math.max(0.01, roundMoney(Number(tx.amount) || 0.01)),
    note: String(tx.note || '').slice(0, FIELD_LIMITS.walletNoteMax),
    createdAt: serializeTimestamp(tx.createdAt),
  }));

  return {
    profile,
    debts,
    paymentsByDebt,
    chargesByDebt,
    wallets,
    walletTxs,
  };
}

type FirestoreRestValue =
  | { nullValue: null }
  | { booleanValue: boolean }
  | { integerValue: string }
  | { doubleValue: number }
  | { timestampValue: string }
  | { stringValue: string }
  | { arrayValue: { values?: FirestoreRestValue[] } }
  | { mapValue: { fields?: Record<string, FirestoreRestValue> } };

function toFirestoreRestValue(val: unknown): FirestoreRestValue {
  if (val === null || val === undefined) {
    return { nullValue: null };
  }
  if (typeof val === 'boolean') {
    return { booleanValue: val };
  }
  if (typeof val === 'number') {
    if (!Number.isFinite(val)) return { doubleValue: 0 };
    return Number.isInteger(val) && Math.abs(val) <= Number.MAX_SAFE_INTEGER
      ? { integerValue: String(val) }
      : { doubleValue: val };
  }
  if (typeof val === 'string') {
    return { stringValue: val };
  }
  if (val instanceof Date) {
    return { timestampValue: val.toISOString() };
  }
  if (Array.isArray(val)) {
    return { arrayValue: { values: val.map((item) => toFirestoreRestValue(item)) } };
  }
  if (typeof val === 'object') {
    const obj = val as Record<string, unknown>;
    const fields: Record<string, FirestoreRestValue> = {};
    for (const [k, v] of Object.entries(obj)) {
      if (v === undefined) continue;
      fields[k] = toFirestoreRestValue(v);
    }
    return { mapValue: { fields } };
  }
  return { stringValue: String(val) };
}

function fromFirestoreRestValue(val: FirestoreRestValue | undefined): unknown {
  if (!val) return undefined;
  if ('nullValue' in val) return null;
  if ('booleanValue' in val) return val.booleanValue;
  if ('integerValue' in val) return Number(val.integerValue);
  if ('doubleValue' in val) return val.doubleValue;
  if ('timestampValue' in val) return val.timestampValue;
  if ('stringValue' in val) return val.stringValue;
  if ('arrayValue' in val) {
    return (val.arrayValue.values || []).map((item) => fromFirestoreRestValue(item));
  }
  if ('mapValue' in val) {
    const out: Record<string, unknown> = {};
    const fields = val.mapValue.fields || {};
    for (const [k, v] of Object.entries(fields)) {
      out[k] = fromFirestoreRestValue(v);
    }
    return out;
  }
  return undefined;
}

function firestoreRestDocumentUrl(docPath: string): string {
  const rawDb = firebaseConfig.firestoreDatabaseId;
  const safeDb = rawDb && !rawDb.startsWith('NEW_FIREBASE_') ? rawDb : '(default)';
  const encodedDb = encodeURIComponent(safeDb);
  const cleanPath = docPath.replace(/^\/+/, '');
  return `https://firestore.googleapis.com/v1/projects/${firebaseConfig.projectId}/databases/${encodedDb}/documents/${cleanPath}`;
}

function mapRestErrorCode(httpStatus: number, restStatus?: string): string {
  const normalized = (restStatus || '').toUpperCase();
  if (normalized === 'PERMISSION_DENIED' || httpStatus === 403) return 'permission-denied';
  if (normalized === 'UNAUTHENTICATED' || httpStatus === 401) return 'unauthenticated';
  if (normalized === 'NOT_FOUND' || httpStatus === 404) return 'not-found';
  if (normalized === 'UNAVAILABLE' || httpStatus === 503) return 'unavailable';
  if (normalized === 'DEADLINE_EXCEEDED' || httpStatus === 504) return 'deadline-exceeded';
  return normalized ? normalized.toLowerCase().replace(/_/g, '-') : `firestore/http-${httpStatus}`;
}

async function createRestCodedError(res: Response): Promise<Error & { code: string }> {
  let msg = `Firestore HTTP ${res.status}`;
  let restStatus = '';
  try {
    const body = (await res.json()) as {
      error?: { message?: string; status?: string };
    };
    if (body?.error?.message) msg = body.error.message;
    if (body?.error?.status) restStatus = body.error.status;
  } catch {
    // Ignore invalid JSON body
  }
  const err = new Error(msg) as Error & { code: string };
  err.code = mapRestErrorCode(res.status, restStatus);
  return err;
}

async function firestoreRestGetDoc(
  uid: string,
  docPath: string
): Promise<Record<string, unknown> | null> {
  const token = await getBackupIdToken(uid, false);
  const url = firestoreRestDocumentUrl(docPath);
  const res = await fetch(url, {
    method: 'GET',
    headers: {
      Authorization: `Bearer ${token}`,
    },
  });
  if (res.status === 404) {
    return null;
  }
  if (!res.ok) {
    throw await createRestCodedError(res);
  }
  const json = (await res.json()) as { fields?: Record<string, FirestoreRestValue> };
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(json.fields || {})) {
    out[k] = fromFirestoreRestValue(v);
  }
  return out;
}

async function firestoreRestSetDoc(
  uid: string,
  docPath: string,
  data: Record<string, unknown>
): Promise<void> {
  const token = await getBackupIdToken(uid, false);
  const url = firestoreRestDocumentUrl(docPath);
  const fields: Record<string, FirestoreRestValue> = {};
  for (const [k, v] of Object.entries(data)) {
    if (v === undefined) continue;
    fields[k] = toFirestoreRestValue(v);
  }
  const res = await fetch(url, {
    method: 'PATCH',
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ fields }),
  });
  if (!res.ok) {
    throw await createRestCodedError(res);
  }
}

export interface UserPinRecord {
  salt: string;
  hash: string;
  algorithm: 'sha256-salted-v1';
  updatedAt?: unknown;
}

export async function readUserPinRecord(uid: string): Promise<UserPinRecord | null> {
  assertFirebaseConfigured();
  if (!uid) {
    const err = new Error('auth/not-signed-in') as Error & { code: string };
    err.code = 'auth/not-signed-in';
    throw err;
  }
  const path = `users/${uid}/security/pin`;
  try {
    let data: Record<string, unknown> | null = null;
    if (auth.currentUser?.uid === uid) {
      const snap = await getDocFromServer(doc(db, 'users', uid, 'security', 'pin'));
      data = snap.exists() ? (snap.data() as Record<string, unknown>) : null;
    } else {
      data = await firestoreRestGetDoc(uid, path);
    }
    if (!data) return null;
    if (typeof data.salt !== 'string' || typeof data.hash !== 'string' || !data.salt || !data.hash) {
      return null;
    }
    return {
      salt: data.salt,
      hash: data.hash,
      algorithm: 'sha256-salted-v1',
      updatedAt: data.updatedAt,
    };
  } catch (err) {
    handleFirestoreError(err, OperationType.GET, path);
  }
}

export async function saveUserPinRecord(
  uid: string,
  salt: string,
  hash: string
): Promise<void> {
  assertFirebaseConfigured();
  if (!uid) {
    const err = new Error('auth/not-signed-in') as Error & { code: string };
    err.code = 'auth/not-signed-in';
    throw err;
  }
  const path = `users/${uid}/security/pin`;
  try {
    if (auth.currentUser?.uid === uid) {
      await setDoc(doc(db, 'users', uid, 'security', 'pin'), {
        uid,
        salt,
        hash,
        algorithm: 'sha256-salted-v1',
        updatedAt: serverTimestamp(),
      });
    } else {
      await firestoreRestSetDoc(uid, path, {
        uid,
        salt,
        hash,
        algorithm: 'sha256-salted-v1',
        updatedAt: new Date().toISOString(),
      });
    }
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, path);
  }
}

export function buildUserBackupDocument(
  uid: string,
  state: LocalAppState
): Record<string, unknown> {
  const fields = buildSanitizedVaultFields(state);
  return {
    uid,
    version: 2,
    ...fields,
    updatedAt: new Date().toISOString(),
  };
}

export async function pushUserBackupPayloadToCloud(
  uid: string,
  payload: Record<string, unknown>,
  authSourceHint?: 'js' | 'native'
): Promise<void> {
  assertFirebaseConfigured();
  if (!uid) {
    const err = new Error('auth/not-signed-in') as Error & { code: string };
    err.code = 'auth/not-signed-in';
    throw err;
  }
  const path = `users/${uid}/backups/latest`;
  try {
    if (auth.currentUser?.uid === uid && authSourceHint !== 'native') {
      await setDoc(doc(db, 'users', uid, 'backups', 'latest'), {
        ...payload,
        uid,
        version: 2,
        updatedAt: serverTimestamp(),
      });
    } else {
      await firestoreRestSetDoc(uid, path, {
        ...payload,
        uid,
        version: 2,
        updatedAt: new Date().toISOString(),
      });
    }
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, path);
  }
}

/** Saves the current local app state into Firestore users/{uid}/backups/latest. */
export async function pushUserBackupToCloud(
  uid: string,
  state: LocalAppState
): Promise<void> {
  const payload = buildUserBackupDocument(uid, state);
  await pushUserBackupPayloadToCloud(uid, payload);
}

/** Pulls an existing cloud backup snapshot from Firestore users/{uid}/backups/latest. */
export async function pullUserBackupFromCloud(uid: string): Promise<{
  hasCloudData: boolean;
  profile?: UserProfile;
  debts: DebtRecord[];
  paymentsByDebt: Record<string, PaymentRecord[]>;
  chargesByDebt: Record<string, ChargeRecord[]>;
  wallets: WalletRecord[];
  walletTxs: WalletTransaction[];
}> {
  assertFirebaseConfigured();
  if (!uid) {
    const err = new Error('auth/not-signed-in') as Error & { code: string };
    err.code = 'auth/not-signed-in';
    throw err;
  }
  const path = `users/${uid}/backups/latest`;

  try {
    let data: Record<string, unknown> | null = null;
    if (auth.currentUser?.uid === uid) {
      const ref = doc(db, 'users', uid, 'backups', 'latest');
      const snap = await getDocFromServer(ref);
      data = snap.exists() ? (snap.data() as Record<string, unknown>) : null;
    } else {
      data = await firestoreRestGetDoc(uid, path);
    }

    if (!data) {
      return {
        hasCloudData: false,
        debts: [],
        paymentsByDebt: {},
        chargesByDebt: {},
        wallets: ensureAllDefaultWallets([], 'EGP'),
        walletTxs: [],
      };
    }
    const rawProfile = (data.profile && typeof data.profile === 'object'
      ? data.profile
      : {}) as Partial<UserProfile>;

    const profile: UserProfile = {
      uid: 'local',
      displayName: (rawProfile.displayName || 'حسابي').slice(0, FIELD_LIMITS.displayNameMax),
      avatarUrl: rawProfile.avatarUrl || 'boy',
      statusActive: typeof rawProfile.statusActive === 'boolean' ? rawProfile.statusActive : true,
      statusLabel: typeof rawProfile.statusLabel === 'string' ? rawProfile.statusLabel : 'نشط الآن',
      statusColor: sanitizeStatusColor(rawProfile.statusColor),
      avatarRingColor: 'none',
      avatarRingStyle: 'solid',
      theme: rawProfile.theme && VALID_THEMES.includes(rawProfile.theme) ? rawProfile.theme : 'mint',
      followPhoneTheme: Boolean(rawProfile.followPhoneTheme),
      autoAppIconByTheme: Boolean(rawProfile.autoAppIconByTheme),
      language: rawProfile.language && VALID_LANGS.includes(rawProfile.language) ? rawProfile.language : 'ar',
      defaultCurrency: normalizeCurrency(rawProfile.defaultCurrency),
      iconSize: sanitizeIconSize(rawProfile.iconSize, 'sm'),
      navIconSize: sanitizeIconSize(rawProfile.navIconSize ?? rawProfile.iconSize, 'sm'),
      avatarSize: sanitizeIconSize(rawProfile.avatarSize, 'md'),
      profileAvatarSize: sanitizeIconSize(rawProfile.profileAvatarSize ?? rawProfile.avatarSize, 'md'),
      walletImageSize: sanitizeIconSize(rawProfile.walletImageSize ?? rawProfile.avatarSize, 'md'),
      iconStyle: sanitizeIconStyle(rawProfile.iconStyle),
      sectionIconStyles: sanitizeSectionIconStyles(rawProfile.sectionIconStyles),
      pageSettings: sanitizePageSettings(rawProfile.pageSettings),
      navSoundEnabled: typeof rawProfile.navSoundEnabled === 'boolean' ? rawProfile.navSoundEnabled : true,
      appIconId: sanitizeAppIconId(rawProfile.appIconId),
      navIcons: sanitizeNavIcons(rawProfile.navIcons),
      refreshRateHz: sanitizeRefreshRateHz(rawProfile.refreshRateHz),
      notificationSettings: sanitizeNotificationSettings(rawProfile.notificationSettings),
      hideAmounts: Boolean(rawProfile.hideAmounts),
      showPrivacyToggle:
        typeof rawProfile.showPrivacyToggle === 'boolean' ? rawProfile.showPrivacyToggle : true,
      hideWalletAmounts: Boolean(rawProfile.hideWalletAmounts),
      showWalletPrivacyToggle:
        typeof rawProfile.showWalletPrivacyToggle === 'boolean'
          ? rawProfile.showWalletPrivacyToggle
          : true,
      wallpaperId: sanitizeWallpaperId(rawProfile.wallpaperId),
      walletIcons: sanitizeWalletIcons(rawProfile.walletIcons),
    };

    const rawDebts = Array.isArray(data.debts) ? (data.debts as Partial<DebtRecord>[]) : [];
    const debts: DebtRecord[] = rawDebts
      .filter((d) => d && typeof d.debtorName === 'string' && d.debtorName.trim())
      .map((d) => {
        const total = Math.max(0.01, roundMoney(Number(d.totalAmount) || 0.01));
        const paid = Math.min(total, Math.max(0, roundMoney(Number(d.paidAmount) || 0)));
        return {
          id: String(d.id || generateLocalId('debt')),
          ownerId: 'local',
          direction: (d.direction === 'payable' ? 'payable' : 'receivable') as DebtRecord['direction'],
          debtorName: String(d.debtorName || '').slice(0, FIELD_LIMITS.debtorNameMax),
          debtorPhone: String(d.debtorPhone || '').slice(0, FIELD_LIMITS.debtorPhoneMax),
          avatarId: String(d.avatarId || 'boy').slice(0, FIELD_LIMITS.avatarMax),
          title: String(d.title || 'مستحق مالي').slice(0, FIELD_LIMITS.titleMax),
          category: d.category || 'سلفة شخصية',
          totalAmount: total,
          paidAmount: paid,
          currency: normalizeCurrency(d.currency),
          givenDate: String(d.givenDate || new Date().toISOString().slice(0, 10)),
          dueDate: d.dueDate && /^\d{4}-\d{2}-\d{2}$/.test(String(d.dueDate).trim())
            ? String(d.dueDate).trim()
            : null,
          installmentPlan: d.installmentPlan || 'دفعة واحدة',
          status: deriveDebtStatus(total, paid),
          notes: String(d.notes || '').slice(0, FIELD_LIMITS.notesMax),
          alertLevel: sanitizePersonAlertLevel(d.alertLevel),
          alertNote: String(d.alertNote || '').slice(0, FIELD_LIMITS.alertNoteMax),
        };
      })
      .sort((a, b) => compareDueDates(a.dueDate, b.dueDate));

    const paymentsByDebt: Record<string, PaymentRecord[]> = {};
    if (data.paymentsByDebt && typeof data.paymentsByDebt === 'object') {
      for (const [debtId, list] of Object.entries(data.paymentsByDebt as Record<string, unknown>)) {
        if (!Array.isArray(list)) continue;
        paymentsByDebt[debtId] = (list as Partial<PaymentRecord>[])
          .map((p) => ({
            id: String(p.id || generateLocalId('pay')),
            ownerId: 'local',
            debtId,
            amount: Math.max(0.01, roundMoney(Number(p.amount) || 0.01)),
            paymentDate: String(p.paymentDate || new Date().toISOString().slice(0, 10)),
            method: p.method || 'نقدي',
            note: String(p.note || ''),
            createdAt: serializeTimestamp(p.createdAt),
          }))
          .sort((a, b) => b.paymentDate.localeCompare(a.paymentDate));
      }
    }

    const chargesByDebt: Record<string, ChargeRecord[]> = {};
    if (data.chargesByDebt && typeof data.chargesByDebt === 'object') {
      for (const [debtId, list] of Object.entries(data.chargesByDebt as Record<string, unknown>)) {
        if (!Array.isArray(list)) continue;
        chargesByDebt[debtId] = (list as Partial<ChargeRecord>[])
          .map((c) => ({
            id: String(c.id || generateLocalId('chg')),
            ownerId: 'local',
            debtId,
            amount: Math.max(0.01, roundMoney(Number(c.amount) || 0.01)),
            chargeDate: String(c.chargeDate || new Date().toISOString().slice(0, 10)),
            note: String(c.note || ''),
            createdAt: serializeTimestamp(c.createdAt),
          }))
          .sort((a, b) => b.chargeDate.localeCompare(a.chargeDate));
      }
    }

    const rawWallets = Array.isArray(data.wallets) ? (data.wallets as Partial<WalletRecord>[]) : [];
    const parsedWallets: WalletRecord[] = rawWallets
      .filter((w) => w && typeof w.walletType === 'string' && /^[a-zA-Z0-9_-]{1,64}$/.test(w.walletType))
      .map((w) => ({
        id: `wallet_${w.walletType}`,
        ownerId: 'local',
        walletType: w.walletType as WalletType,
        label: String(w.label || w.walletType).slice(0, 60),
        ...(!isBuiltinWalletType(String(w.walletType)) || w.iconId
          ? { iconId: sanitizeAnyWalletIconId(w.iconId, 'app_bank_card') }
          : {}),
        balance: Math.max(0, roundMoney(Number(w.balance) || 0)),
        currency: normalizeCurrency(w.currency),
        isHidden: Boolean(w.isHidden),
        recentNote: String(w.recentNote || '').slice(0, FIELD_LIMITS.walletNoteMax),
      }));
    const wallets = ensureAllDefaultWallets(parsedWallets, profile.defaultCurrency);

    const rawTxs = Array.isArray(data.walletTxs) ? (data.walletTxs as Partial<WalletTransaction>[]) : [];
    const walletTxs: WalletTransaction[] = rawTxs
      .filter((t) => t && typeof t.walletType === 'string' && /^[a-zA-Z0-9_-]{1,64}$/.test(t.walletType))
      .map((t) => ({
        id: String(t.id || generateLocalId('wtx')),
        ownerId: 'local',
        walletId: `wallet_${t.walletType}`,
        walletType: t.walletType as WalletType,
        ...(typeof t.walletLabel === 'string' && t.walletLabel.trim()
          ? { walletLabel: t.walletLabel.trim().slice(0, 60) }
          : {}),
        type: (t.type === 'withdraw' ? 'withdraw' : 'add') as WalletTxType,
        amount: Math.max(0.01, roundMoney(Number(t.amount) || 0.01)),
        note: String(t.note || '').slice(0, FIELD_LIMITS.walletNoteMax),
        createdAt: serializeTimestamp(t.createdAt),
      }))
      .sort((a, b) => txMillis(b.createdAt) - txMillis(a.createdAt));

    return {
      hasCloudData: true,
      profile,
      debts,
      paymentsByDebt,
      chargesByDebt,
      wallets,
      walletTxs,
    };
  } catch (err) {
    handleFirestoreError(err, OperationType.GET, path);
  }
}

export interface NetWorthSummary {
  walletsTotal: number;
  owedToMe: number;
  iOwe: number;
  netWorth: number;
}

export function computeNetWorthSummary(
  wallets: WalletRecord[],
  debts: DebtRecord[]
): NetWorthSummary {
  const walletsTotal = wallets.reduce(
    (acc, w) => roundMoney(acc + (Number(w.balance) || 0)),
    0
  );
  let owedToMe = 0;
  let iOwe = 0;
  for (const debt of debts) {
    if (debt.status === 'محصل') continue;
    const remaining = getRemainingAmount(debt);
    if (remaining <= 0) continue;
    if (debt.direction === 'payable') {
      iOwe = roundMoney(iOwe + remaining);
    } else {
      owedToMe = roundMoney(owedToMe + remaining);
    }
  }
  return {
    walletsTotal,
    owedToMe,
    iOwe,
    netWorth: roundMoney(walletsTotal + owedToMe - iOwe),
  };
}

export type { ChargeInput, PaymentInput, WalletTxType };
