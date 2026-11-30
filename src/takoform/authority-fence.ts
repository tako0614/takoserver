import type { AdmissionDigest } from "./admission-digest.ts";
import type {
  AdmissionProjectionActivation,
  AdmissionProjectionCheckpoint,
  AdmissionProjectionCurrentHeads,
  AdmissionProjectionInstall,
  AdmissionProjectionPublisher,
  AdmissionProjectionSupport,
} from "./admission-projection.ts";
import type { InstalledTakoformForm } from "./types.ts";

export type TakoformAuthorityHeadKind =
  | "publisher"
  | "checkpoint"
  | "install"
  | "support"
  | "activation"
  | "purge"
  | "install-event";

/** One exact D1 fact that must still be current when a resource commit wins. */
export interface TakoformAuthorityHeadExpectation {
  readonly kind: TakoformAuthorityHeadKind;
  readonly key: string;
  readonly eventDigest: AdmissionDigest | null;
}

/** Opaque-to-callers but typed-to-the-store current-head compare-and-swap. */
export interface TakoformAuthorityFence {
  readonly version: "takoserver.takoform-authority-fence@v1";
  readonly mode: "mutation" | "retained-cleanup";
  readonly packageDigest: AdmissionDigest;
  readonly implementationDigest: AdmissionDigest;
  readonly headDigest: AdmissionDigest;
  readonly heads: readonly TakoformAuthorityHeadExpectation[];
}

export interface TakoformAuthorityCurrentHeads extends AdmissionProjectionCurrentHeads {
  readonly publisher: AdmissionProjectionPublisher;
  readonly checkpoint: AdmissionProjectionCheckpoint;
  readonly install: AdmissionProjectionInstall;
  readonly support: AdmissionProjectionSupport;
  readonly activations: readonly AdmissionProjectionActivation[];
}

export interface TakoformAuthorityGrant {
  readonly form: InstalledTakoformForm;
  readonly packageDigest: AdmissionDigest;
  readonly implementationDigest: AdmissionDigest;
  readonly current: TakoformAuthorityCurrentHeads;
  readonly fence: TakoformAuthorityFence;
}
