import type { Env } from "../../workers/app";

const COOKIE_NAME = "instamind_session";
const SESSION_SECONDS = 60 * 60 * 24 * 7;

export function authEnabled(env: Env): boolean {
  return !!env.AUTH_PASSWORD;
}

export function constantTimeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let mismatch = 0;
  for (let i = 0; i < a.length; i++) mismatch |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return mismatch === 0;
}

async function signingKey(env: Env): Promise<CryptoKey> {
  const secret = env.AUTH_SECRET || env.AUTH_PASSWORD;
  if (!secret) throw new Error("Auth is not configured.");
  return crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign", "verify"],
  );
}

function base64url(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function fromBase64url(value: string): Uint8Array<ArrayBuffer> {
  const base64 = value.replace(/-/g, "+").replace(/_/g, "/");
  const padded = base64.length % 4 ? base64 + "=".repeat(4 - (base64.length % 4)) : base64;
  const binary = atob(padded);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

export async function verifyPassword(input: string, env: Env): Promise<boolean> {
  if (!env.AUTH_PASSWORD) return true;
  return constantTimeEqual(input, env.AUTH_PASSWORD);
}

export async function createToken(env: Env): Promise<string> {
  const payload = base64url(new TextEncoder().encode(JSON.stringify({ exp: Date.now() + SESSION_SECONDS * 1000 })));
  const key = await signingKey(env);
  const signature = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(payload));
  return `${payload}.${base64url(new Uint8Array(signature))}`;
}

export async function verifyToken(token: string, env: Env): Promise<boolean> {
  try {
    const [payload, signature] = token.split(".");
    if (!payload || !signature) return false;
    const key = await signingKey(env);
    const valid = await crypto.subtle.verify("HMAC", key, fromBase64url(signature), new TextEncoder().encode(payload));
    if (!valid) return false;
    const data = JSON.parse(new TextDecoder().decode(fromBase64url(payload))) as { exp?: unknown };
    return typeof data.exp === "number" && data.exp > Date.now();
  } catch {
    return false;
  }
}

export function readCookie(request: Request, name = COOKIE_NAME): string {
  const header = request.headers.get("cookie") || "";
  for (const part of header.split(";")) {
    const [key, ...rest] = part.trim().split("=");
    if (key === name) return decodeURIComponent(rest.join("="));
  }
  return "";
}

export async function isAuthenticated(request: Request, env: Env): Promise<boolean> {
  if (!authEnabled(env)) return true;
  return verifyToken(readCookie(request), env);
}

export async function requireAuth(request: Request, env: Env): Promise<Response | null> {
  if (await isAuthenticated(request, env)) return null;
  return Response.json({ error: "Sign in required." }, { status: 401 });
}

function secureFlag(request: Request): string {
  return new URL(request.url).protocol === "https:" ? "; Secure" : "";
}

export function sessionCookie(token: string, request: Request): string {
  return `${COOKIE_NAME}=${encodeURIComponent(token)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${SESSION_SECONDS}${secureFlag(request)}`;
}

export function clearCookie(request: Request): string {
  return `${COOKIE_NAME}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0${secureFlag(request)}`;
}
