// The two bounds of `x402-job.terminal.ts`, in a module of their own so a
// PostgreSQL test can wait seconds on them instead of half a minute.

/**
 * A result recorded this close to the 5-minute deadline, or later, is FAILED
 * `timeout`: a reader may already show the Job as FAILED, and a status never
 * moves back. Covers clock skew between Core and PostgreSQL.
 */
export const X402_JOB_RESULT_MARGIN_MS = 30_000;
/**
 * The longest one statement of a terminal write may run, lock waits
 * included. A COMPLETED write reads the clock before the deadline, so it
 * commits within this bound of the deadline: still before the stale time
 * that readers show as FAILED. The FAILED fallback has the same bound, so a
 * blocked row never holds the request and its connection.
 */
export const X402_JOB_TERMINAL_WRITE_BOUND_MS = 10_000;
