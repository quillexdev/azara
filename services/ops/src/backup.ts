// Encrypts the backup of the wallets, and opens it again. Needs nothing but Node, so that
// a backup can also be opened on a computer that has nothing else of Azara.
import { createCipheriv, createDecipheriv, randomBytes, scryptSync } from "node:crypto";

const FORMAT = "azara-backup-1";
/** Takes 128 MiB of memory and about half a second. */
const COST = { N: 2 ** 17, r: 8, p: 1 };

type Backup = {
  format: typeof FORMAT;
  /** What is inside, for example "staging wallets". Nobody can change it without the password. */
  label: string;
  kdf: { name: "scrypt" } & typeof COST;
  cipher: "aes-256-gcm";
  /** These four are Base64. */
  salt: string;
  iv: string;
  tag: string;
  data: string;
};

const keyFor = (password: string, salt: Buffer) => scryptSync(password, salt, 32, { ...COST, maxmem: 256 * COST.N * COST.r });
const boundText = (label: string) => Buffer.from(`${FORMAT}\n${label}`);

export const newPassword = () => randomBytes(32).toString("base64url");

export function encrypt(text: string, password: string, label: string): string {
  const salt = randomBytes(16);
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", keyFor(password, salt), iv).setAAD(boundText(label));
  const data = Buffer.concat([cipher.update(text, "utf8"), cipher.final()]);
  const backup: Backup = {
    format: FORMAT, label, kdf: { name: "scrypt", ...COST }, cipher: "aes-256-gcm",
    salt: salt.toString("base64"), iv: iv.toString("base64"), tag: cipher.getAuthTag().toString("base64"), data: data.toString("base64"),
  };
  return `${JSON.stringify(backup, null, 2)}\n`;
}

export function decrypt(backup: string, password: string): string {
  const { format, label, salt, iv, tag, data } = JSON.parse(backup) as Backup;
  if (format !== FORMAT) throw new Error("this is not a backup of Azara's wallets");
  const [saltBytes, ivBytes, tagBytes, dataBytes] = [salt, iv, tag, data].map((text) => Buffer.from(text, "base64")) as [Buffer, Buffer, Buffer, Buffer];
  // Without the length, a shortened tag would be accepted and easy to guess.
  const decipher = createDecipheriv("aes-256-gcm", keyFor(password, saltBytes), ivBytes, { authTagLength: 16 });
  try {
    decipher.setAAD(boundText(label)).setAuthTag(tagBytes);
    return Buffer.concat([decipher.update(dataBytes), decipher.final()]).toString("utf8");
  } catch {
    throw new Error("the password is not the right one, or the backup was changed");
  }
}
