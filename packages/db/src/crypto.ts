// Secret encryption and token hashing (T-027, NFR-7, NFR-8). Key format, ciphertext layout and token format:
// OQ-021, OQ-046.
import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto";
import { inspect } from "node:util";

const REDACTED = "[redacted]";

/** A plaintext secret or token. Logging, `String()` and `JSON.stringify` show `[redacted]`; `reveal()` gives the value. */
export class Secret {
  readonly #value: string;

  constructor(value: string) {
    this.#value = value;
  }

  reveal(): string {
    return this.#value;
  }

  toString(): string {
    return REDACTED;
  }

  toJSON(): string {
    return REDACTED;
  }

  [inspect.custom](): string {
    return `Secret(${REDACTED})`;
  }
}

// --- Encryption (AES-256-GCM) ---

const KEY_BYTES = 32;
const IV_BYTES = 12;
const TAG_BYTES = 16;
const HEX_KEY = /^[0-9a-f]{64}$/i;

/** First 16 hex characters of the key's SHA-256: names the key beside each ciphertext without revealing it. */
function keyIdOf(key: Buffer): string {
  return createHash("sha256").update(key).digest("hex").slice(0, 16);
}

function parseKey(hex: string, name: string): Buffer {
  const trimmed = hex.trim();
  if (!HEX_KEY.test(trimmed)) {
    throw new Error(`${name} must be ${KEY_BYTES} bytes as 64 hex characters (openssl rand -hex 32)`);
  }
  return Buffer.from(trimmed, "hex");
}

// Key bytes live outside the class, so nothing on a Keyring instance can hand them out.
const KEYS = new WeakMap<Keyring, Map<string, Buffer>>();

function keyFor(keyring: Keyring, keyId: string): Buffer {
  const key = KEYS.get(keyring)?.get(keyId);
  if (!key) throw new Error(`no decryption key with id ${keyId}`);
  return key;
}

/** The current key, which encrypts, and older keys, which still decrypt until rotation is done. */
export class Keyring {
  readonly currentKeyId: string;
  readonly keyIds: readonly string[];

  constructor(current: string, previous: readonly string[] = []) {
    const key = parseKey(current, "SECRETS_ENCRYPTION_KEY");
    this.currentKeyId = keyIdOf(key);
    const keys = new Map([[this.currentKeyId, key]]);
    for (const hex of previous) {
      const old = parseKey(hex, "SECRETS_ENCRYPTION_PREVIOUS_KEYS");
      const id = keyIdOf(old);
      if (!keys.has(id)) keys.set(id, old);
    }
    this.keyIds = [...keys.keys()];
    KEYS.set(this, keys);
  }
}

/** Reads `SECRETS_ENCRYPTION_KEY` and the optional comma-separated `SECRETS_ENCRYPTION_PREVIOUS_KEYS`. */
export function keyringFromEnv(env: NodeJS.ProcessEnv = process.env): Keyring {
  const current = env.SECRETS_ENCRYPTION_KEY;
  if (!current) throw new Error("SECRETS_ENCRYPTION_KEY is not set");
  const previous = (env.SECRETS_ENCRYPTION_PREVIOUS_KEYS ?? "")
    .split(",")
    .map((k) => k.trim())
    .filter(Boolean);
  return new Keyring(current, previous);
}

export interface EncryptedSecret {
  keyId: string;
  /** IV (12 bytes) ‖ GCM tag (16 bytes) ‖ ciphertext. */
  ciphertext: Buffer;
}

/** Encrypts with the current key. `context` is bound as associated data: decrypting needs the same value. */
export function encryptSecret(keyring: Keyring, plaintext: string, context: string): EncryptedSecret {
  const keyId = keyring.currentKeyId;
  const iv = randomBytes(IV_BYTES);
  const cipher = createCipheriv("aes-256-gcm", keyFor(keyring, keyId), iv, { authTagLength: TAG_BYTES });
  cipher.setAAD(Buffer.from(context, "utf8"));
  const body = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
  return { keyId, ciphertext: Buffer.concat([iv, cipher.getAuthTag(), body]) };
}

/** Throws if the key is unknown, or the ciphertext, tag, IV or context was altered. */
export function decryptSecret(keyring: Keyring, secret: EncryptedSecret, context: string): Secret {
  const { ciphertext } = secret;
  if (ciphertext.length < IV_BYTES + TAG_BYTES) throw new Error("ciphertext too short");
  const decipher = createDecipheriv(
    "aes-256-gcm",
    keyFor(keyring, secret.keyId),
    ciphertext.subarray(0, IV_BYTES),
    { authTagLength: TAG_BYTES },
  );
  decipher.setAAD(Buffer.from(context, "utf8"));
  decipher.setAuthTag(ciphertext.subarray(IV_BYTES, IV_BYTES + TAG_BYTES));
  try {
    const body = Buffer.concat([
      decipher.update(ciphertext.subarray(IV_BYTES + TAG_BYTES)),
      decipher.final(),
    ]);
    return new Secret(body.toString("utf8"));
  } catch {
    // Node's message says nothing useful and must not hint at the plaintext.
    throw new Error("secret could not be decrypted: wrong key or altered ciphertext");
  }
}

/** Re-encrypts under the current key; returns the input unchanged if it already is. */
export function reencryptSecret(keyring: Keyring, secret: EncryptedSecret, context: string): EncryptedSecret {
  if (secret.keyId === keyring.currentKeyId) return secret;
  return encryptSecret(keyring, decryptSecret(keyring, secret, context).reveal(), context);
}

// --- Tokens ---

export const TOKEN_PREFIXES = { integration: "pip_it_", api: "pip_pat_", invitation: "pip_inv_" } as const;
export type TokenKind = keyof typeof TOKEN_PREFIXES;

const TOKEN_BYTES = 32;
// 32 bytes in base64url without padding = 43 characters.
const TOKEN_BODY = /^[A-Za-z0-9_-]{43}$/;

export interface GeneratedToken {
  /** Shown to its owner once; never stored. */
  token: Secret;
  /** SHA-256 hex: the only form stored. */
  hash: string;
  /** Prefix and last 4 characters, for lists. */
  hint: string;
}

export function hashToken(token: string): string {
  return createHash("sha256").update(token, "utf8").digest("hex");
}

export function generateToken(kind: TokenKind): GeneratedToken {
  const value = TOKEN_PREFIXES[kind] + randomBytes(TOKEN_BYTES).toString("base64url");
  return { token: new Secret(value), hash: hashToken(value), hint: tokenHint(value, kind) };
}

function tokenHint(value: string, kind: TokenKind): string {
  return `${TOKEN_PREFIXES[kind]}…${value.slice(-4)}`;
}

/** The hash of a well-formed token of this kind, or null: a malformed token is never looked up. */
export function tokenHashFor(kind: TokenKind, presented: string): string | null {
  const prefix = TOKEN_PREFIXES[kind];
  if (!presented.startsWith(prefix) || !TOKEN_BODY.test(presented.slice(prefix.length))) return null;
  return hashToken(presented);
}
