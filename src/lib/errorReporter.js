/**
 * Production error monitoring, DSN-gated and lazily loaded.
 *
 * Without `VITE_SENTRY_DSN` the app behaves exactly as before and the
 * Sentry SDK chunk is never fetched. With a DSN, the SDK loads after
 * first paint (dynamic import), errors-only (no tracing, no PII),
 * and `reportError` forwards component-boundary and dataset failures.
 */

let sentryPromise = null;

export function initErrorMonitoring() {
  const dsn = import.meta.env?.VITE_SENTRY_DSN;
  if (!dsn) return null;
  sentryPromise = import('@sentry/react')
    .then((Sentry) => {
      Sentry.init({
        dsn,
        environment: import.meta.env.MODE,
        tracesSampleRate: 0,
        sendDefaultPii: false,
      });
      return Sentry;
    })
    .catch(() => null);
  return sentryPromise;
}

/** Forwards an error to Sentry when monitoring is active; safe no-op otherwise. */
export function reportError(error, context = undefined) {
  if (!sentryPromise) return;
  sentryPromise
    .then((Sentry) => {
      if (Sentry) Sentry.captureException(error, context ? { extra: context } : undefined);
    })
    .catch(() => {});
}
