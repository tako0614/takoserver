import { existsSync, lstatSync, realpathSync } from "node:fs";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { DeployError, preflightError } from "./errors.ts";
import { requireEnvironment } from "./process.ts";

/** Keep original-source reads finite without exposing private filesystem errors. */
export function finiteOriginalRead<T>(read: () => T, message: string): T {
  try {
    return read();
  } catch (error) {
    if (error instanceof DeployError) throw error;
    throw preflightError(message);
  }
}

function custodyDirectory(): string {
  const requested = requireEnvironment("TAKOSERVER_AUTH103_INSTALL_CUSTODY_DIRECTORY");
  if (
    !isAbsolute(requested) ||
    resolve(requested) !== requested ||
    finiteOriginalRead(
      () => realpathSync(requested),
      "Auth103 custody requires its original absolute physical directory",
    ) !== requested
  )
    throw preflightError("Auth103 custody requires its original absolute physical directory");
  const stat = finiteOriginalRead(
    () => lstatSync(requested),
    "Auth103 custody requires an owned0700 directory",
  );
  if (
    !stat.isDirectory() ||
    stat.isSymbolicLink() ||
    (stat.mode & 0o777) !== 0o700 ||
    (typeof process.getuid === "function" && stat.uid !== process.getuid())
  )
    throw preflightError("Auth103 custody requires an owned0700 directory");
  for (let path = requested; ; path = dirname(path)) {
    if (existsSync(join(path, ".git")))
      throw preflightError("Auth103 custody must stay outside Git");
    if (path === dirname(path)) break;
  }
  return requested;
}

/** A read-only original custody identity. Paths themselves grant no authority. */
export function readAuth103OriginalCustodyDirectory() {
  const path = custodyDirectory();
  const before = finiteOriginalRead(
    () => lstatSync(path, { bigint: true }),
    "Auth103 original custody directory changed during preparation",
  );
  const assertUnchanged = () => {
    const current = finiteOriginalRead(
      () => lstatSync(path, { bigint: true }),
      "Auth103 original custody directory changed during preparation",
    );
    if (
      !current.isDirectory() ||
      current.isSymbolicLink() ||
      current.dev !== before.dev ||
      current.ino !== before.ino ||
      current.mode !== before.mode ||
      finiteOriginalRead(
        () => realpathSync(path),
        "Auth103 original custody directory changed during preparation",
      ) !== path
    )
      throw preflightError("Auth103 original custody directory changed during preparation");
  };
  assertUnchanged();
  return Object.freeze({ path, assertUnchanged });
}
