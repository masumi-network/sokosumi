export function isProductionPaymentRuntime(): boolean {
  const { NODE_ENV, VERCEL_ENV, CI } = process.env;
  return (
    NODE_ENV === "production" &&
    (VERCEL_ENV === undefined || VERCEL_ENV === "production") &&
    CI === undefined
  );
}
