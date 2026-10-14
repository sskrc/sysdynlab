import { hash, verify } from '@node-rs/argon2';

/** argon2id (library default) with OWASP-recommended parameters. */
export function hashPassword(password: string): Promise<string> {
  return hash(password, { memoryCost: 19456, timeCost: 2, parallelism: 1 });
}

export async function verifyPassword(hashValue: string, password: string): Promise<boolean> {
  try {
    return await verify(hashValue, password);
  } catch {
    return false;
  }
}

/** Constant-ish time dummy verification to avoid user enumeration by timing. */
let dummyHash: Promise<string> | null = null;
export async function dummyVerify(password: string): Promise<void> {
  dummyHash ??= hashPassword('webvensim-dummy-password');
  await verifyPassword(await dummyHash, password);
}
