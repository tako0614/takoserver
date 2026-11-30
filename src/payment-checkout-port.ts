import type { TopUpReceipt } from "./org-top-up.ts";

/** Starting a payment. Everything about the payment processor stays behind it. */
export interface Checkout {
  begin(input: {
    readonly organizationId: string;
    readonly amountMinor: number;
    readonly reference?: string;
  }): Promise<{ readonly url: string }>;
  /** Durable begin preserves original replays and checks current bounds only for new references. */
  readonly referenceRequired?: true;
  receipt?(input: {
    readonly organizationId: string;
    readonly reference: string;
  }): Promise<TopUpReceipt | null>;
  /** Current bounds for new payments, in minor units; original durable commands keep their amount. */
  readonly bounds: { readonly minimumMinor: number; readonly maximumMinor: number };
}
