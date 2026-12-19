type MaybeEnv = { MODE?: unknown };

/**
 * Vite normally provides `import.meta.env`, but the same modules also get
 * bundled by plain esbuild/wrangler where that object may not exist. Treat a
 * missing environment object as production so we never accidentally enable
 * development-only behavior in a deployed Worker.
 */
export function getMode(): string {
  const env = import.meta.env as MaybeEnv | undefined;
  const mode = env && typeof env === "object" ? env.MODE : undefined;
  return typeof mode === "string" && mode.length > 0 ? mode : "production";
}

export function isDevelopmentMode(): boolean {
  return getMode() === "development";
}
