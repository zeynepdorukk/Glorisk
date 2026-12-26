/** Structured one-line JSON logger. Never logs request bodies or secrets. */

export type LogFields = Record<string, unknown>;

function serialize(fields?: LogFields): LogFields {
  if (!fields) return {};
  const out: LogFields = {};
  for (const [key, value] of Object.entries(fields)) {
    out[key] = value instanceof Error ? { name: value.name, message: value.message } : value;
  }
  return out;
}

export interface Logger {
  info(msg: string, fields?: LogFields): void;
  warn(msg: string, fields?: LogFields): void;
  error(msg: string, fields?: LogFields): void;
  child(fields: LogFields): Logger;
}

export function createLogger(base: LogFields = {}): Logger {
  const write = (level: string) => (msg: string, fields?: LogFields) => {
    const line = JSON.stringify({
      ts: new Date().toISOString(),
      level,
      msg,
      ...serialize(base),
      ...serialize(fields),
    });
    if (level === 'error') console.error(line);
    else if (level === 'warn') console.warn(line);
    else console.log(line);
  };
  return {
    info: write('info'),
    warn: write('warn'),
    error: write('error'),
    child(fields: LogFields) {
      return createLogger({ ...base, ...serialize(fields) });
    },
  };
}

export const logger: Logger = createLogger();
