/** Makes fingerprints of texts, so that the app can tell whether something is still what was shown. */
export interface TextHash {
  /** The SHA-256 sum of the text in UTF-8, in hexadecimal and small letters. */
  sha256(text: string): string;
}
