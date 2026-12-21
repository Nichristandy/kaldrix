import { hash, verify, Algorithm } from '@node-rs/argon2';

// Argon2id with the library defaults (m=19 MiB, t=2, p=1: OWASP minimum profile).
const OPTIONS = { algorithm: Algorithm.Argon2id };

export const hashPassword = (password) => hash(password, OPTIONS);

export async function verifyPassword(passwordHash, password) {
  try {
    return await verify(passwordHash, password);
  } catch {
    return false;
  }
}

// Verified against when the username is unknown, so response time does not reveal valid usernames.
let dummyHash;
export async function verifyDummy(password) {
  dummyHash ??= await hashPassword('kaldrix-dummy-password');
  await verifyPassword(dummyHash, password);
}
