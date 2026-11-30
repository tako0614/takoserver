import type { HostedPricing } from "./hosted-pricing.ts";
import type { CancellationReceipt, CheckoutReceipt } from "./subscription-custody.ts";

export interface SubscriptionPayments {
  readonly planTable: HostedPricing["hostedPlanTable"];
  read(organizationId: string): Promise<Record<string, unknown> | null>;
  begin(input: {
    organizationId: string;
    reference: string;
    planKey: string;
  }): Promise<CheckoutReceipt>;
  change(input: {
    organizationId: string;
    reference: string;
    cancelAtPeriodEnd: boolean;
    expectedSubscriptionRef: string;
  }): Promise<CancellationReceipt>;
}
