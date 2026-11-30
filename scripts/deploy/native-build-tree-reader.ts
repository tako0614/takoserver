import { createHash } from "node:crypto";
import {
  type BigIntStats,
  closeSync,
  constants,
  fstatSync,
  lstatSync,
  openSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  realpathSync,
} from "node:fs";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { preflightError } from "./errors.ts";

/** Read-only filesystem inspection shared by native build owners. This module
 * does not import an artifact builder, config writer, source owner or process. */
const hash = (value: string | Uint8Array): string =>
  `sha256:${createHash("sha256").update(value).digest("hex")}`;

interface TreeRow {
  readonly path: string;
  readonly type: "file" | "directory" | "link";
  readonly mode: number;
  readonly value: string;
  readonly identity: string;
  readonly blob?: string;
}

function identity(stat: BigIntStats): string {
  return [stat.dev, stat.ino, stat.mode, stat.size, stat.nlink, stat.mtimeNs, stat.ctimeNs].join(
    ":",
  );
}

export function readNativeBuildRegularFile(path: string): {
  readonly bytes: Buffer;
  readonly identity: string;
} {
  const before = lstatSync(path, { bigint: true });
  if (!before.isFile() || before.isSymbolicLink())
    throw preflightError("money native build requires regular input files");
  const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    if (identity(fstatSync(fd, { bigint: true })) !== identity(before))
      throw preflightError("money native build input changed while opening");
    const bytes = readFileSync(fd);
    if (
      identity(fstatSync(fd, { bigint: true })) !== identity(before) ||
      identity(lstatSync(path, { bigint: true })) !== identity(before)
    )
      throw preflightError("money native build input changed while reading");
    return { bytes, identity: identity(before) };
  } finally {
    closeSync(fd);
  }
}
function readTree(root: string, source: boolean): readonly TreeRow[] {
  if (!isAbsolute(root) || resolve(root) !== root || realpathSync(root) !== root)
    throw preflightError("money native build root must be its own physical directory");
  const rootStat = lstatSync(root, { bigint: true });
  if (!rootStat.isDirectory() || rootStat.isSymbolicLink())
    throw preflightError("money native build root must be its own physical directory");
  const rows: TreeRow[] = [
    {
      path: "",
      type: "directory",
      mode: Number(rootStat.mode & 0o777n),
      value: "",
      identity: identity(rootStat),
    },
  ];
  const visit = (path: string): void => {
    const before = lstatSync(path, { bigint: true });
    for (const name of readdirSync(path).sort()) {
      if (source && path === root && (name === ".git" || name === "node_modules")) continue;
      const child = join(path, name);
      const label = relative(root, child).split(sep).join("/");
      const stat = lstatSync(child, { bigint: true });
      if (stat.isSymbolicLink()) {
        if (source || isAbsolute(readlinkSync(child)))
          throw preflightError("money native build source or dependency link is not closed");
        const target = realpathSync(child);
        const local = relative(root, target);
        if (local === "" || local === ".." || local.startsWith(`..${sep}`) || isAbsolute(local))
          throw preflightError("money native build dependency link leaves its own closure");
        rows.push({
          path: label,
          type: "link",
          mode: Number(stat.mode & 0o777n),
          value: local.split(sep).join("/"),
          identity: identity(stat),
        });
      } else if (stat.isDirectory()) {
        rows.push({
          path: label,
          type: "directory",
          mode: Number(stat.mode & 0o777n),
          value: "",
          identity: identity(stat),
        });
        visit(child);
      } else {
        const file = readNativeBuildRegularFile(child);
        const blob = createHash("sha1")
          .update(`blob ${file.bytes.length}\0`)
          .update(file.bytes)
          .digest("hex");
        rows.push({
          path: label,
          type: "file",
          mode: Number(stat.mode & 0o777n),
          value: hash(file.bytes),
          identity: file.identity,
          blob,
        });
      }
    }
    if (identity(lstatSync(path, { bigint: true })) !== identity(before))
      throw preflightError("money native build directory changed while reading");
  };
  visit(root);
  if (identity(lstatSync(root, { bigint: true })) !== identity(rootStat))
    throw preflightError("money native build root changed while reading");
  return rows;
}

/** Complete dependency bytes and filesystem identity, including link targets. */
export function inspectNativeBuildDependencyTree(root: string): {
  readonly contentDigest: string;
  readonly identityDigest: string;
  readonly files: number;
} {
  const rows = readTree(root, false);
  return Object.freeze({
    contentDigest: hash(
      JSON.stringify(rows.map(({ path, type, mode, value }) => ({ path, type, mode, value }))),
    ),
    identityDigest: hash(JSON.stringify(rows)),
    files: rows.filter((row) => row.type === "file").length,
  });
}

export interface ReviewedNativeBuildSourceEntry {
  readonly path: string;
  readonly blob: string;
  readonly executable: boolean;
}

/** Compare physical source bytes with the caller-owned complete Git tree. */
export function inspectNativeBuildSourceTree(
  root: string,
  expected: readonly ReviewedNativeBuildSourceEntry[],
): {
  readonly contentDigest: string;
  readonly identityDigest: string;
  readonly files: number;
} {
  const entries = new Map(expected.map((entry) => [entry.path, entry]));
  const directories = new Set<string>();
  for (const entry of expected) {
    if (
      !/^[0-9a-f]{40}$/u.test(entry.blob) ||
      isAbsolute(entry.path) ||
      entry.path.split("/").some((part) => part === "" || part === "." || part === "..")
    )
      throw preflightError("money reviewed source entry is invalid");
    for (let path = dirname(entry.path); path !== "."; path = dirname(path)) directories.add(path);
  }
  const rows = readTree(root, true);
  const files = rows.filter((row) => row.type === "file");
  if (
    expected.length === 0 ||
    entries.size !== expected.length ||
    files.length !== entries.size ||
    rows.some((row) => row.type === "directory" && row.path !== "" && !directories.has(row.path)) ||
    files.some((row) => {
      const selected = entries.get(row.path);
      return (
        !selected || row.blob !== selected.blob || Boolean(row.mode & 0o111) !== selected.executable
      );
    })
  )
    throw preflightError("money selected disk source differs from the reviewed complete Git tree");
  return Object.freeze({
    contentDigest: hash(JSON.stringify(expected)),
    identityDigest: hash(JSON.stringify(rows)),
    files: files.length,
  });
}
