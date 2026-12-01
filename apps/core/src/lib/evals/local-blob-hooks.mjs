// Node module hooks for local eval runs: `@vercel/blob` resolves to the
// on-disk stand-in (local-blob.ts) and `ably` to the no-op realtime stand-in
// (local-ably.ts), so eval lanes run Core's normal code without a real Blob
// store or Ably. Registered by evals:local and the world check when
// EVAL_LOCAL_BLOB_DIR is set.
let stubs = {};

export async function initialize(data) {
  stubs = data.stubs;
}

export async function resolve(specifier, context, next) {
  const url = stubs[specifier];
  if (url) return { url, shortCircuit: true };
  return next(specifier, context);
}
