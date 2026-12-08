import { roundMoney, WalletRecord, WalletTransaction, WalletType } from '../types/debt';

/**
 * Net effect of a wallet's add/withdraw entries: additions minus withdrawals.
 * Entries are matched by walletType, the same way balances are updated elsewhere.
 */
export function getWalletNetEntries(
  walletType: WalletType,
  transactions: WalletTransaction[]
): number {
  let net = 0;
  for (const tx of transactions) {
    if (tx.walletType !== walletType) continue;
    const amount = Number(tx.amount) || 0;
    net = roundMoney(net + (tx.type === 'add' ? amount : -amount));
  }
  return net;
}

/**
 * The base amount a wallet started with, derived from its current balance and
 * the entries recorded against it. Nothing extra is stored, so existing
 * wallets keep their data untouched.
 */
export function computeWalletBaseAmount(
  wallet: WalletRecord,
  transactions: WalletTransaction[]
): number {
  return roundMoney(wallet.balance - getWalletNetEntries(wallet.walletType, transactions));
}

/** The available balance a wallet would show if its base amount were `baseAmount`. */
export function computeWalletBalanceFromBase(
  wallet: WalletRecord,
  transactions: WalletTransaction[],
  baseAmount: number
): number {
  return roundMoney(baseAmount + getWalletNetEntries(wallet.walletType, transactions));
}

/** Lowest base amount that keeps the available balance at zero or above. */
export function getMinimumWalletBaseAmount(
  wallet: WalletRecord,
  transactions: WalletTransaction[]
): number {
  return Math.max(0, roundMoney(-getWalletNetEntries(wallet.walletType, transactions)));
}
