/** The persisted object namespace shared by artifact writers, readers and reconciliation. */
export const ARTIFACT_BLOB_OBJECT_PREFIX = "art/";

export function artifactBlobObjectKey(digest: string): string {
  return `${ARTIFACT_BLOB_OBJECT_PREFIX}${digest.slice("sha256:".length)}`;
}

export function artifactBlobDigestFromKey(key: string): `sha256:${string}` | null {
  const hex = /^art\/([0-9a-f]{64})$/u.exec(key)?.[1];
  return hex === undefined ? null : `sha256:${hex}`;
}
