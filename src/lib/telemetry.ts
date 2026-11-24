type Fields = Record<string, unknown>;
type Level = "info" | "warn" | "error";

type RequestLogContext = { requestId?: string; method?: string; path?: string; ipHash?: string; userAgentHash?: string };
let requestContextProvider: (() => RequestLogContext | undefined) | null = null;

/** Server code registers an AsyncLocalStorage-backed provider; client bundles leave this unset. */
export function registerLogContextProvider(provider: () => RequestLogContext | undefined) {
  requestContextProvider = provider;
}

function withRequestContext(fields: Fields) {
  const ctx = requestContextProvider?.();
  if (!ctx) return fields;
  // Explicit fields win so callers can override or redact context.
  return { ...ctx, ...fields };
}

/** One JSON object per line so log drains can index event/requestId without parsing prose. */
function emit(level: Level, event: string, fields: Fields) {
  const line = JSON.stringify({ ts: new Date().toISOString(), level, event, ...withRequestContext(fields) });
  if (level === "error") console.error(line);
  else if (level === "warn") console.warn(line);
  else console.info(line);
}

export function log(event: string, fields: Fields = {}) { emit("info", event, fields); }
export function warn(event: string, fields: Fields = {}) { emit("warn", event, fields); }

/** Database and library errors can echo query parameters, so strip identifiers before logging. */
export function sanitizeMessage(message: string) {
  return message
    .replace(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g, "[email]")
    .replace(/\b[A-Za-z0-9_-]{32,}\b/g, "[redacted]")
    .slice(0, 1000);
}

function truncateStack(stack: string) {
  const max = 8000;
  return stack.length > max ? `${stack.slice(0, max)}...[truncated]` : stack;
}

/** Never pass request bodies, headers or secrets here; only explicitly chosen safe fields. */
export function logError(event: string, error: unknown, fields: Fields = {}) {
  const detail: Record<string, string> = error instanceof Error
    ? { name: error.name, message: sanitizeMessage(error.message) }
    : { message: sanitizeMessage(String(error)) };
  if (error instanceof Error) {
    const digest = (error as Error & { digest?: string }).digest;
    if (digest) detail.digest = digest;
    // Drizzle wraps driver errors (auth, TLS, connection) in `cause`; without it
    // the log only says "Failed query", hiding the actual failure reason.
    const cause = (error as Error & { cause?: unknown }).cause;
    if (cause instanceof Error) {
      detail.cause = sanitizeMessage(cause.message);
      if (cause.stack) detail.causeStack = truncateStack(cause.stack);
    } else if (cause !== undefined) {
      detail.cause = sanitizeMessage(String(cause));
    }
    if (error.stack) detail.stack = truncateStack(error.stack);
  }
  emit("error", event, { ...fields, error: detail });
}
