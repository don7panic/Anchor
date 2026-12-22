const REDACTED = "[redacted]";

export function redactCredentialText(text: string, secrets: readonly string[]): string {
  let sanitized = text;
  for (const secret of secrets) {
    if (!secret) continue;
    for (const variant of new Set([
      secret,
      encodeURIComponent(Buffer.from(secret).toString("utf8")),
      JSON.stringify(secret).slice(1, -1),
    ])) {
      sanitized = sanitized.split(variant).join(REDACTED);
    }
  }
  return sanitized
    .replace(/\bBearer\s+[^\s"',;]+/gi, "Bearer [redacted]")
    .replace(
      /((?:authorization|password|secret|credentials?|(?:access|refresh|oauth|api|app)[_-]?(?:token|key|secret)|(?:set[_-]?)?cookie|proxy[_-]?authorization|x[_-]?api[_-]?key|client[_-]?secret|api[_-]?token|oauth[_-]?access[_-]?token|longport_[a-z_]*(?:key|secret|token))\s*["']?\s*[:=]\s*)(?:"[^"\n]*"|'[^'\n]*'|[^\s,;}&]+)/gi,
      "$1[redacted]",
    );
}

export function redactCredentialPayload(
  value: unknown,
  secrets: readonly string[],
  ancestors = new Set<object>(),
): unknown {
  if (typeof value === "string") {
    if (/^\s*[\[{]/.test(value)) {
      try {
        return JSON.stringify(redactCredentialPayload(JSON.parse(value), secrets));
      } catch {
        // Plain text is still subject to credential redaction below.
      }
    }
    return redactCredentialText(value, secrets);
  }
  if (value && typeof value === "object") {
    if (ancestors.has(value)) return REDACTED;
    const path = new Set(ancestors).add(value);
    if (Array.isArray(value))
      return value.map((entry) => redactCredentialPayload(entry, secrets, path));
    return Object.fromEntries(
      Object.entries(value).map(([key, entry]) => [
        redactCredentialText(key, secrets),
        /^(?:authorization|password|secret|credential[s]?|token|access.?token|refresh.?token|oauth.?(?:access.?)?token|client.?secret|api.?token|app.?key|app.?secret|api.?key|x.?api.?key|(?:set.?)?cookie|proxy.?authorization|user.?agent|longport_.*(?:key|secret|token))$/i.test(
          key,
        )
          ? REDACTED
          : redactCredentialPayload(entry, secrets, path),
      ]),
    );
  }
  return value;
}
