import type { ObservabilityPort } from "@new-novels/ports";

const SENSITIVE_KEY_PATTERN =
  /password|secret|token|api[_-]?key|authorization|decrypted[_-]?userinfo|cookie/i;

function sanitizeFields(fields?: Record<string, unknown>): Record<string, unknown> | undefined {
  if (!fields) return undefined;
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(fields)) {
    out[k] = SENSITIVE_KEY_PATTERN.test(k) ? "[REDACTED]" : v;
  }
  return out;
}

export class ConsoleObservabilityAdapter implements ObservabilityPort {
  constructor(private readonly serviceName = "new-novels-api") {}

  private write(level: "info" | "warn" | "error", event: string, fields?: Record<string, unknown>) {
    const entry = {
      ts: new Date().toISOString(),
      level,
      service: this.serviceName,
      event,
      ...(sanitizeFields(fields) ?? {})
    };
    const line = JSON.stringify(entry);
    if (level === "error") {
      console.error(line);
    } else if (level === "warn") {
      console.warn(line);
    } else {
      console.log(line);
    }
  }

  info(event: string, fields?: Record<string, unknown>): void {
    this.write("info", event, fields);
  }

  warn(event: string, fields?: Record<string, unknown>): void {
    this.write("warn", event, fields);
  }

  error(event: string, fields?: Record<string, unknown>): void {
    this.write("error", event, fields);
  }
}
