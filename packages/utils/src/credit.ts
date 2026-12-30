import { Decimal } from "decimal.js";

/**
 * For money: enough digits that a product of two or three numbers is exact.
 * The default 20 digits would round a long rate times a large amount.
 */
export const ExactDecimal = Decimal.clone({ precision: 60 });

const CREDITS_BASE = 10 ** 10;

export function convertCentsToCredits(cents: bigint): number {
  if (
    cents > BigInt(Number.MAX_SAFE_INTEGER) ||
    cents < BigInt(Number.MIN_SAFE_INTEGER)
  ) {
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
 * Credits for a dollar amount, rounded up; 1 credit is 1 US cent unless a rate
 * is given. Multiply and add prices as `ExactDecimal` before calling: a float
 * product such as 0.08 * 7 lands just above the exact amount, and rounding
 * that up adds a credit.
 */
export function usdToCreditsRoundedUp(
  usd: Decimal.Value,
  creditsPerUsd = 100,
): number {
  return new ExactDecimal(usd).mul(creditsPerUsd).ceil().toNumber();
}

/**
 * An amount cut to this many decimals, never up. `Math.floor(2.01 * 100) / 100`
 * is 2, because the float product lands just below 201.
 */
export function floorToDecimals(amount: number, decimals: number): number {
  return new ExactDecimal(amount)
    .toDecimalPlaces(decimals, Decimal.ROUND_DOWN)
    .toNumber();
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
