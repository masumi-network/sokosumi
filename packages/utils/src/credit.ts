import { Decimal } from "decimal.js";

const CREDITS_BASE = 10 ** 10;

export function convertCentsToCredits(cents: bigint): number {
  if (cents > BigInt(Number.MAX_SAFE_INTEGER)) {
    return new Decimal(cents.toString()).div(CREDITS_BASE).toNumber();
  }

  return Number(cents) / CREDITS_BASE;
}

export function convertCreditsToCents(credits: number): bigint {
  if (!Number.isFinite(credits)) {
    throw new Error("Credits must be a finite number");
  }

  return BigInt(new Decimal(credits).mul(CREDITS_BASE).toFixed(0).toString());
}

/**
 * Credits (= US cents) for a dollar amount, rounded up. Multiply and add
 * prices as `Decimal` before calling: a float product such as 0.08 * 7 lands
 * just above the exact amount, and rounding that up adds a credit.
 */
export function usdToCreditsRoundedUp(usd: Decimal.Value): number {
  return new Decimal(usd).mul(100).ceil().toNumber();
}

const HUNDREDTH = BigInt(CREDITS_BASE / 100);

/**
 * Credits rounded down to two decimals, cut in integer units so float error
 * cannot drop a hundredth. Never shows more than the value holds.
 */
export function floorCentsToCreditHundredths(cents: bigint): number {
  if (cents <= 0n) return 0;
  return convertCentsToCredits(cents - (cents % HUNDREDTH));
}
