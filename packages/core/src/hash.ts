/**
 * Small, synchronous, non-cryptographic hash (FNV-1a, 32 bit) for ETags and asset names.
 * Deterministic on every runtime. Never use it for anything security related.
 */
export function fnv1a(input: string): string {
  let hash = 0x811c9dc5;
  for (let i = 0; i < input.length; i++) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(16).padStart(8, '0');
}
