import { receiptProjectable } from "./takoform/receipt-projection.ts";
import {
  type InstalledTakoformForm,
  type TakoformDriverReceipt,
  type TakoformDriverRelation,
  TakoformHostError,
  type TakoformStoredResource,
} from "./takoform/types.ts";
import {
  type WorkerEndpointOriginAssignment,
  WorkerEndpointOriginReservationError,
  type WorkerEndpointOriginReservations,
} from "./worker-endpoint-origin-reservations.ts";

type ProviderEndpoint = {
  readonly tenantId: string;
  readonly space: string;
  readonly name: string;
  readonly uid: string;
  readonly providerPackRef: string;
  readonly providerInstallationRef: string;
};

type WorkerIdentity = Pick<TakoformStoredResource["metadata"], "name" | "uid" | "revision">;

export function workerForEndpointAssignment(
  relations: readonly TakoformDriverRelation[],
  space: string,
): TakoformStoredResource {
  const workerRelations = relations.filter(
    (relation) =>
      relation.pointer === "/worker" &&
      relation.relation === "/worker" &&
      relation.resource.kind === "ModuleWorker",
  );
  const worker = workerRelations.length === 1 ? workerRelations[0]?.resource : undefined;
  if (!worker || worker.metadata.space !== space) {
    throw new TakoformHostError("invalid_argument", 400);
  }
  return worker;
}

export async function readWorkerEndpointAssignment(
  reservations: Pick<WorkerEndpointOriginReservations, "endpointAssignment">,
  endpoint: ProviderEndpoint,
  retained?: { readonly worker: WorkerIdentity; readonly reservationId: string | undefined },
): Promise<WorkerEndpointOriginAssignment> {
  let assignment: WorkerEndpointOriginAssignment | null;
  try {
    assignment = await reservations.endpointAssignment(endpoint.tenantId, endpoint.uid);
  } catch (error) {
    throw endpointReservationHostError(error);
  }
  if (
    !assignment ||
    (retained?.reservationId !== undefined &&
      retained.reservationId !== assignment.reservationId) ||
    assignment.endpoint.space !== endpoint.space ||
    assignment.endpoint.name !== endpoint.name ||
    assignment.endpoint.uid !== endpoint.uid ||
    (retained !== undefined &&
      (assignment.worker.name !== retained.worker.name ||
        assignment.worker.uid !== retained.worker.uid ||
        assignment.worker.revision !== retained.worker.revision)) ||
    assignment.placement.providerPackRef !== endpoint.providerPackRef ||
    assignment.placement.providerInstallationRef !== endpoint.providerInstallationRef
  ) {
    throw new TakoformHostError("resource_busy", 409);
  }
  return assignment;
}

export async function assignWorkerEndpointOrigin(
  reservations: Pick<WorkerEndpointOriginReservations, "mintForWorker" | "bind" | "assignEndpoint">,
  endpoint: ProviderEndpoint,
  worker: Pick<WorkerIdentity, "name" | "uid">,
  reservationId?: string,
): Promise<WorkerEndpointOriginAssignment> {
  if (reservationId === undefined) {
    let minted: Awaited<ReturnType<typeof reservations.mintForWorker>>;
    try {
      // The reservation follows the Worker's active Deployment and Offering.
      // The endpoint's Offering may differ.
      minted = await reservations.mintForWorker({
        organizationId: endpoint.tenantId,
        space: endpoint.space,
        workerName: worker.name,
        workerResourceUid: worker.uid,
      });
    } catch (error) {
      throw endpointReservationHostError(error);
    }
    // A platform without a derived address requires a supplied reservation.
    // The driver reaches this check after runtime Binding callbacks.
    if (!minted) throw new TakoformHostError("unsupported_capability", 422);
    reservationId = minted.reservationId;
  } else {
    try {
      // A previously supplied reservation still needs binding to the Worker.
      // A Host-minted reservation is already bound.
      await reservations.bind({
        organizationId: endpoint.tenantId,
        reservationId,
        space: endpoint.space,
        workerName: worker.name,
        workerResourceUid: worker.uid,
      });
    } catch (error) {
      throw endpointReservationHostError(error);
    }
  }
  try {
    return await reservations.assignEndpoint({
      organizationId: endpoint.tenantId,
      reservationId,
      space: endpoint.space,
      endpointName: endpoint.name,
      endpointResourceUid: endpoint.uid,
      endpointResourceRevision: "1",
      workerName: worker.name,
      workerResourceUid: worker.uid,
      providerPackRef: endpoint.providerPackRef,
      providerInstallationRef: endpoint.providerInstallationRef,
    });
  } catch (error) {
    throw endpointReservationHostError(error);
  }
}

export function trackWorkerEndpointActivation(
  reservations: Pick<
    WorkerEndpointOriginReservations,
    "activateEndpointAssignment" | "cancelEndpointAssignment" | "releaseEndpointAssignment"
  >,
  assignment: WorkerEndpointOriginAssignment,
) {
  let activated: WorkerEndpointOriginAssignment | null = null;

  return {
    async activate(
      form: InstalledTakoformForm,
      result: Required<Pick<TakoformDriverReceipt, "observed" | "outputs">>,
    ): Promise<void> {
      // A Form refusal must precede activation, which opens the deletion
      // witness for an endpoint that would never be committed.
      if (!receiptProjectable(form, { observed: result.observed, outputs: result.outputs })) {
        throw new TakoformHostError();
      }
      try {
        activated = await reservations.activateEndpointAssignment({
          assignment,
          providerOutputs: result.outputs,
        });
      } catch (error) {
        throw endpointReservationHostError(error);
      }
    },

    async compensate(): Promise<void> {
      // Both paths drop the failed endpoint witness without freeing the
      // Worker's reserved origin. Activation changes the revision, so only
      // release can undo an activated assignment.
      if (activated) {
        await reservations.releaseEndpointAssignment(activated);
      } else {
        await reservations.cancelEndpointAssignment(assignment);
      }
    },
  };
}

export async function deactivateWorkerEndpointAssignment(
  reservations: Pick<WorkerEndpointOriginReservations, "deactivateEndpointAssignment"> | undefined,
  assignment: WorkerEndpointOriginAssignment,
): Promise<void> {
  try {
    await reservations?.deactivateEndpointAssignment(assignment);
  } catch (error) {
    throw endpointReservationHostError(error);
  }
}

export function endpointReservationHostError(error: unknown): TakoformHostError {
  if (!(error instanceof WorkerEndpointOriginReservationError)) {
    return new TakoformHostError("backend_unavailable", 503);
  }
  const detail = error.publicMessage;
  switch (error.code) {
    case "invalid_argument":
      return new TakoformHostError("invalid_argument", 400, undefined, detail);
    case "not_found":
      return new TakoformHostError("resource_not_found", 404, undefined, detail);
    case "conflict":
      return new TakoformHostError("resource_busy", 409, undefined, detail);
    case "unsupported_capability":
      return new TakoformHostError("unsupported_capability", 422, undefined, detail);
    case "backend_unavailable":
      return new TakoformHostError("backend_unavailable", 503, undefined, detail);
  }
}
