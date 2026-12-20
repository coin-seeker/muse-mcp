export class MuseError extends Error {
  readonly code: string;
  readonly details?: unknown;
  constructor(code: string, message: string, details?: unknown) {
    super(message);
    this.code = code;
    this.details = details;
  }
}

export function maskEmail(email: string) {
  return email.split("@")[0].slice(0, 4) + "••••";
}
export function redactSecrets(text: string) {
  return text
    .replace(/(?:set-cookie|cookie|authorization):[^\r\n]+/gi, "[redacted]")
    .replace(
      /(?:hatch_sess|hatch_native_auth_device|session(?:id)?|access_token|refresh_token|token)["']?\s*[:=]\s*["']?[^\s;"']+/gi,
      "[redacted]",
    )
    .replace(/Bearer\s+\S+|eyJ[\w-]+\.[\w-]+\.[\w-]+/gi, "[redacted]")
    .replace(/[^\s@<>"',:;=\/]+@[^\s@<>"',:;=\/]+/g, maskEmail);
}
export function success(data: unknown) {
  const text = JSON.stringify(data, (_key, item: unknown) =>
    typeof item === "string" ? redactSecrets(item) : item,
  );
  return { content: [{ type: "text" as const, text }] };
}
export function failure(error: unknown) {
  const err =
    error instanceof MuseError
      ? error
      : new MuseError(
          "upstream_error",
          error instanceof Error
            ? (error.message.split("\n")[0] ?? error.name)
            : "Muse request failed",
        );
  return {
    ...success({ error: err.code, message: err.message, details: err.details }),
    isError: true,
  };
}
