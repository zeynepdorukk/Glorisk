/**
 * WebCrypto AES-GCM helpers for marketplace credentials.
 * Works identically on Node and Cloudflare Workers (globalThis.crypto).
 * Ciphertext format: base64( iv[12] || ciphertext+tag ).
 */

const KEY_ID = 'v1';

function bytesToBase64(bytes: Uint8Array): string {
  let binary = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

function base64ToBytes(base64: string): Uint8Array {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

async function importKey(keyBase64: string): Promise<CryptoKey> {
  return crypto.subtle.importKey('raw', base64ToBytes(keyBase64) as BufferSource, 'AES-GCM', false, [
    'encrypt',
    'decrypt',
  ]);
}

export async function encryptSecret(plaintext: string, keyBase64: string): Promise<{ ciphertext: string; keyId: string }> {
  const key = await importKey(keyBase64);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const cipher = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, new TextEncoder().encode(plaintext));
  const combined = new Uint8Array(iv.length + cipher.byteLength);
  combined.set(iv, 0);
  combined.set(new Uint8Array(cipher), iv.length);
  return { ciphertext: bytesToBase64(combined), keyId: KEY_ID };
}

export async function decryptSecret(ciphertextBase64: string, keyBase64: string): Promise<string> {
  const key = await importKey(keyBase64);
  const combined = base64ToBytes(ciphertextBase64);
  const iv = combined.subarray(0, 12);
  const data = combined.subarray(12);
  const plain = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: iv as BufferSource }, key, data as BufferSource);
  return new TextDecoder().decode(plain);
}
