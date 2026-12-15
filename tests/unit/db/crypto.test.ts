// Secret encryption and token hashing (T-027, NFR-8, AC-29, OQ-046).
import { createHash, randomBytes } from "node:crypto";
import { inspect } from "node:util";
import {
  decryptSecret,
  encryptSecret,
  generateToken,
  hashToken,
  Keyring,
  keyringFromEnv,
  reencryptSecret,
  Secret,
  tokenHashFor,
} from "@pip/db";
import { describe, expect, it } from "vitest";

const newKey = () => randomBytes(32).toString("hex");
const CONTEXT = "integration_secret:3b2e…:webhook_secret";
const PLAINTEXT = "whsec_super-secret-value ✓";

describe("encrypt / decrypt (AES-256-GCM)", () => {
  const keyring = new Keyring(newKey());

  it("round-trips, with a fresh IV each time", () => {
    const a = encryptSecret(keyring, PLAINTEXT, CONTEXT);
    const b = encryptSecret(keyring, PLAINTEXT, CONTEXT);
    expect(a.keyId).toBe(keyring.currentKeyId);
    expect(a.ciphertext.equals(b.ciphertext)).toBe(false);
    expect(decryptSecret(keyring, a, CONTEXT).reveal()).toBe(PLAINTEXT);
  });

  it("never holds the plaintext in the ciphertext", () => {
    const { ciphertext } = encryptSecret(keyring, PLAINTEXT, CONTEXT);
    expect(ciphertext.includes(Buffer.from(PLAINTEXT, "utf8"))).toBe(false);
  });

  it.each([
    ["IV", 0],
    ["tag", 12],
    ["ciphertext", 28],
  ])("rejects a flipped byte in the %s", (_part, offset) => {
    const secret = encryptSecret(keyring, PLAINTEXT, CONTEXT);
    const tampered = Buffer.from(secret.ciphertext);
    tampered[offset] = (tampered[offset] ?? 0) ^ 0x01;
    expect(() => decryptSecret(keyring, { ...secret, ciphertext: tampered }, CONTEXT)).toThrow(
      /wrong key or altered ciphertext/,
    );
  });

  it("rejects a truncated ciphertext", () => {
    const secret = encryptSecret(keyring, PLAINTEXT, CONTEXT);
    expect(() =>
      decryptSecret(keyring, { ...secret, ciphertext: secret.ciphertext.subarray(0, 20) }, CONTEXT),
    ).toThrow(/too short/);
  });

  it("rejects another context: a ciphertext moved to another row does not decrypt", () => {
    const secret = encryptSecret(keyring, PLAINTEXT, CONTEXT);
    expect(() => decryptSecret(keyring, secret, `${CONTEXT}-other`)).toThrow(/altered ciphertext/);
  });

  it("rejects a key it does not hold, and the wrong key under a known id", () => {
    const secret = encryptSecret(keyring, PLAINTEXT, CONTEXT);
    expect(() => decryptSecret(new Keyring(newKey()), secret, CONTEXT)).toThrow(/no decryption key/);
    expect(() => decryptSecret(keyring, { ...secret, keyId: "0".repeat(16) }, CONTEXT)).toThrow(
      /no decryption key/,
    );
  });
});

describe("key ring and rotation", () => {
  it("names a key by the first 16 hex characters of its SHA-256", () => {
    const key = newKey();
    const expected = createHash("sha256").update(Buffer.from(key, "hex")).digest("hex").slice(0, 16);
    expect(new Keyring(key).currentKeyId).toBe(expected);
  });

  it("re-encrypts under the new key id; the old key is then no longer needed", () => {
    const oldKey = newKey();
    const before = encryptSecret(new Keyring(oldKey), PLAINTEXT, CONTEXT);
    const currentKey = newKey();
    const rotating = new Keyring(currentKey, [oldKey]);
    const after = reencryptSecret(rotating, before, CONTEXT);
    expect(after.keyId).toBe(rotating.currentKeyId);
    expect(after.keyId).not.toBe(before.keyId);
    // Without the previous key the old ciphertext is unreadable, the new one is fine.
    const newOnly = new Keyring(currentKey);
    expect(decryptSecret(newOnly, after, CONTEXT).reveal()).toBe(PLAINTEXT);
    expect(() => decryptSecret(newOnly, before, CONTEXT)).toThrow(/no decryption key/);
  });

  it("leaves a secret already on the current key untouched", () => {
    const keyring = new Keyring(newKey());
    const secret = encryptSecret(keyring, PLAINTEXT, CONTEXT);
    expect(reencryptSecret(keyring, secret, CONTEXT)).toBe(secret);
  });

  it("reads keys from the environment and refuses a malformed one", () => {
    const [current, old1, old2] = [newKey(), newKey(), newKey()];
    const ring = keyringFromEnv({
      SECRETS_ENCRYPTION_KEY: current,
      SECRETS_ENCRYPTION_PREVIOUS_KEYS: ` ${old1}, ${old2},`,
    });
    expect(ring.keyIds).toHaveLength(3);
    expect(ring.keyIds[0]).toBe(ring.currentKeyId);
    expect(() => keyringFromEnv({})).toThrow(/SECRETS_ENCRYPTION_KEY is not set/);
    expect(() => keyringFromEnv({ SECRETS_ENCRYPTION_KEY: "change-me" })).toThrow(/64 hex characters/);
    expect(() =>
      keyringFromEnv({ SECRETS_ENCRYPTION_KEY: current, SECRETS_ENCRYPTION_PREVIOUS_KEYS: "abc" }),
    ).toThrow(/SECRETS_ENCRYPTION_PREVIOUS_KEYS/);
  });

  it("never shows key bytes when logged", () => {
    const key = newKey();
    const ring = new Keyring(key, [newKey()]);
    expect(inspect(ring, { showHidden: true, depth: 5 })).not.toContain(key);
    expect(JSON.stringify(ring)).not.toContain(key);
  });
});

describe("tokens", () => {
  it("are prefixed, 32 random bytes, and stored only as a SHA-256 hash", () => {
    const { token, hash, hint } = generateToken("integration");
    const value = token.reveal();
    expect(value).toMatch(/^pip_it_[A-Za-z0-9_-]{43}$/);
    expect(Buffer.from(value.slice("pip_it_".length), "base64url")).toHaveLength(32);
    expect(hash).toBe(createHash("sha256").update(value).digest("hex"));
    expect(hint).toBe(`pip_it_…${value.slice(-4)}`);
    expect(generateToken("api").token.reveal()).toMatch(/^pip_pat_/);
  });

  it("verify by hash only when well formed and of the expected kind", () => {
    const { token, hash } = generateToken("api");
    const value = token.reveal();
    expect(tokenHashFor("api", value)).toBe(hash);
    expect(hashToken(value)).toBe(hash);
    expect(tokenHashFor("integration", value)).toBeNull();
    expect(tokenHashFor("api", `${value}x`)).toBeNull();
    expect(tokenHashFor("api", "pip_pat_short")).toBeNull();
    expect(tokenHashFor("api", "")).toBeNull();
  });

  it("show [redacted] in logs, strings and JSON", () => {
    const { token } = generateToken("integration");
    const value = token.reveal();
    for (const shown of [
      String(token),
      `${token}`,
      JSON.stringify({ token }),
      inspect({ token }, { showHidden: true, depth: 5 }),
    ]) {
      expect(shown).not.toContain(value);
      expect(shown).toContain("[redacted]");
    }
    expect(new Secret("x").reveal()).toBe("x");
  });
});
