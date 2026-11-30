import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { preflightError } from "./errors.ts";
import {
  createMigrationArtifact,
  type MigrationArtifact,
  type MigrationFile,
  readMigrationArtifact,
  sha256,
} from "./migrations.ts";
import { REPOSITORY } from "./process.ts";

export const AUDITED_MIGRATION_LINEAGE = Object.freeze([
  "0001_runtime_storage.sql",
  "0002_takoform_state.sql",
  "0003_control_plane.sql",
  "0004_commerce.sql",
  "0005_resource_deployments.sql",
  "0006_resource_attachments.sql",
  "0007_logical_resources_drop_native_identity.sql",
  "0008_remove_native_identity_migration_guard.sql",
  "0009_resource_migrations.sql",
  "0010_attachment_target_uniqueness.sql",
  "0011_resource_migration_attachment_rebindings.sql",
  "0012_resource_migration_commercial_authority.sql",
  "0013_provision_token_release_fence.sql",
  "0014_provider_meter_checkpoints.sql",
  "0015_takoform_resource_relations.sql",
  "0016_takos_id_organization_projection.sql",
  "0017_wallet_credit_lots.sql",
  "0018_usage_amount_micros.sql",
  "0019_takoform_native_claim.sql",
  "0020_takoform_deferred_operations.sql",
  "0021_takoform_provider_mutation_sagas.sql",
  "0022_takoform_admission.sql",
  "0023_takoform_host_authority.sql",
  "0024_takoform_provider_execution_leases.sql",
  "0025_resource_migration_execution.sql",
  "0026_takoform_provider_mutation_outcomes.sql",
  "0027_reseller_settlement_intents.sql",
  "0028_reseller_settlement_cancellation.sql",
  "0029_resource_deletion_attestations.sql",
  "0030_integration_e2e_credential_pairs.sql",
  "0031_takoform_artifact_lifecycle.sql",
  "0032_worker_runtime_input_preparations.sql",
  "0033_takoform_artifact_lifecycle_forward_repair.sql",
  "0034_cloudflare_managed_worker_state.sql",
  "0035_worker_endpoint_origin_reservation_v2.sql",
  "0036_provider_repair_and_managed_schedule_reconciliation.sql",
  "0037_worker_runtime_input_preparation_v2.sql",
  "0038_selfhost_edge_kv.sql",
  "0039_takoform_live_native_claim_across_tenants.sql",
  "0040_selfhost_queues_and_schedules.sql",
  "0041_selfhost_object_buckets.sql",
  "0042_worker_endpoint_origin_reservation_space_id.sql",
  "0043_artifact_blob_io_fences.sql",
  "0044_artifact_consumer_resolution_receipts.sql",
  "0045_cloudflare_provider_executor_operations.sql",
  "0046_exact_artifact_recovery_receipts.sql",
  "0047_sponsorship_cutover_consumption.sql",
  "0048_resource_execution_evidence.sql",
  "0049_artifact_consumer_active_resolution.sql",
  "0050_workflow_instances.sql",
  "0051_workflow_execution.sql",
  "0052_workflow_termination_intent.sql",
  "0053_queue_custody.sql",
  "0054_queue_custody_readiness.sql",
  "0055_queue_custody_transfer_notices.sql",
  "0056_vector_index_storage.sql",
  "0057_cloudflare_managed_worker_version_execution_material.sql",
  "0058_cloudflare_managed_worker_domain_receipts.sql",
  "0059_takoform_apply_provider_selection.sql",
  "0060_takoform_operation_generation.sql",
  "0061_takoform_accepted_authority_continuity.sql",
  "0062_takoform_import_provider_selection.sql",
  "0063_cloudflare_managed_queue_retirement.sql",
  "0064_cloudflare_managed_actor_owner_claims.sql",
  "0065_worker_runtime_input_lease_generation.sql",
  "0066_cloudflare_managed_actor_kv_capability_claims.sql",
  "0067_takoform_container_endpoint_hostname_index.sql",
  "0068_cloudflare_provider_invocation_custody.sql",
  "0069_cloudflare_provider_invocation_delete_ack.sql",
  "0070_takoform_v2.sql",
  "0071_v2_sqlite_migration_set_custody.sql",
  "0072_v2_artifact_custody.sql",
  "0073_v2_reference_acceptance.sql",
  "0074_v2_worker_native_effects.sql",
  "0075_v2_artifact_progress.sql",
  "0076_v2_worker_invocation_custody.sql",
  "0077_v2_operation_acceptance_order.sql",
  "0078_v2_worker_invocation_retirement.sql",
  "0079_v2_worker_native_deletions.sql",
  "0080_v2_worker_cron_trigger_matches.sql",
  "0081_v2_private_inputs.sql",
  "0082_v2_queue_batch_settlements.sql",
  "0083_v2_queue_consumer_acceptance.sql",
  "0084_v2_worker_invocation_no_native_dispatch.sql",
  "0085_v2_edge_kv_native_custody.sql",
  "0086_v2_worker_service_invocation_custody.sql",
  "0087_v2_worker_cron_invocation_custody.sql",
  "0088_v2_worker_sqlite_external_drain.sql",
  "0089_v2_worker_cron_match_guard_depth.sql",
  "0090_v2_queue_sqlite_external_drain.sql",
  "0091_stripe_events.sql",
  "0092_org_wallet_lifecycle.sql",
  "0093_wallet_credit_classification_proofs.sql",
  "0094_wallet_usd_micros.sql",
  "0095_stripe_billing.sql",
  "0096_subscription_checkout_custody.sql",
  "0097_subscription_cancellation_custody.sql",
  "0098_stripe_mode_realm.sql",
  "0099_hosted_billing_extensions.sql",
  "0100_hosted_on_demand.sql",
] as const);
const AUDITED_MIGRATION_SHA256: Readonly<
  Record<(typeof AUDITED_MIGRATION_LINEAGE)[number], string>
> = {
  "0001_runtime_storage.sql":
    "sha256:a69f1671922738f00904677afd1fb23a8543f0c71cd8a65c46290d7137cf4875",
  "0002_takoform_state.sql":
    "sha256:85436c61592f426fd29aa8c44705c4f920ad2aa23d8a36e99182900f4e7d9e8c",
  "0003_control_plane.sql":
    "sha256:a8d86899b2295e35f482bb4d9e74cd962cf5dc6158194f35ed30181ff9d4c218",
  "0004_commerce.sql": "sha256:46fde2756b5275eb01c0187dd8e7e5098445aa500af2d5e8a36b82e47755f993",
  "0005_resource_deployments.sql":
    "sha256:130c9a6cc34317dbd29eec08feb183c370178f04bb21aedddaae37c835a96d46",
  "0006_resource_attachments.sql":
    "sha256:d16e0741f5d3164136fa184fd0c5391425c7dc34d671eb16516b2c2bc33eaf78",
  "0007_logical_resources_drop_native_identity.sql":
    "sha256:e6ab003295c5d2c3154c5825ea82a8649dd3cb21d9d7f65936afbe2479216825",
  "0008_remove_native_identity_migration_guard.sql":
    "sha256:f1c970c0378e250c6b3344489eddf99d32b7dd7383b28d13452c3834bc681590",
  "0009_resource_migrations.sql":
    "sha256:b6d8c92fcdbcc1af1938fb1451a0f7d11129317949e5d6f7cfd0705174ad4f07",
  "0010_attachment_target_uniqueness.sql":
    "sha256:f5082d73ed0325ef3f029586d35215ad0624de62a7ed195b020a082a3e7d0a98",
  "0011_resource_migration_attachment_rebindings.sql":
    "sha256:70db0b35578d8306abf2e28cad7ec96740b914313e9161d604d5a32f3c4bd3b1",
  "0012_resource_migration_commercial_authority.sql":
    "sha256:eb71362ade25dea627fcd13ed46e61981d4f6dbe1ce63781aa80ce1f6e92651c",
  "0013_provision_token_release_fence.sql":
    "sha256:a074131fabc780e0ed309b56d61645e29e271b18480d759885d2e2e28cdd5d7b",
  "0014_provider_meter_checkpoints.sql":
    "sha256:f2c74d2e9becb7506091a176f4dbbf9d9b8bbfccdad777edc8842dc3655d772c",
  "0015_takoform_resource_relations.sql":
    "sha256:d47abe2779aa08dd6b4424f98e43b19c27eb901d064e97875e503d9297b6a17c",
  "0016_takos_id_organization_projection.sql":
    "sha256:058102474fd510763a5688a80ce651f65b8a9ffd1e49b18adaf854023b81abab",
  "0017_wallet_credit_lots.sql":
    "sha256:5b11be0379d7a57fb341d7fa24157cc5d6185fd038b22168cd137570e7631be3",
  "0018_usage_amount_micros.sql":
    "sha256:5e750153fda0f4cf04c2d74930742333183805c9489c485d50786322c4d5a60f",
  "0019_takoform_native_claim.sql":
    "sha256:845d41f1c39ae4f88c1bd40f9671b3dbc7ca946b48619f3055d417e92e569eed",
  "0020_takoform_deferred_operations.sql":
    "sha256:8036877bb306f2d37523acb368c7f8b3f481bbdd170fd4ec5810bc67f7a5b062",
  "0021_takoform_provider_mutation_sagas.sql":
    "sha256:faf0b501b4979192ead3f44631f81b961f03457d2cdaa899729e4bdaaf4667bb",
  "0022_takoform_admission.sql":
    "sha256:9dda5b290074280c48abc827a07d220eccbcfceac92908da5f99b4844642f038",
  "0023_takoform_host_authority.sql":
    "sha256:c062c97eb7c9e96ef51367d82c3dbba4eddf74fa8d1c12c9677f8cefd7220fe4",
  "0024_takoform_provider_execution_leases.sql":
    "sha256:0fc3822ee2bccffbb575e3e293df54c28d72e95ef1361f3f1985649b1d5b1cf9",
  "0025_resource_migration_execution.sql":
    "sha256:fdce468ba118aeddeb67c2a5f8684e693d04741284d5e3485e78d030e371ec7b",
  "0026_takoform_provider_mutation_outcomes.sql":
    "sha256:8ccbc0712ce9e46812195db4d0fc1a32e733c20c5a04bbae5aca26122fbdbb5e",
  "0027_reseller_settlement_intents.sql":
    "sha256:8b4242994fe6bb06caed9480dbe33c1274e202cb7c0aad259921af11fd0e589c",
  "0028_reseller_settlement_cancellation.sql":
    "sha256:176889fb20a411f925034cd8d66d5d8745525f5dd0465303d246fccbeb890dd5",
  "0029_resource_deletion_attestations.sql":
    "sha256:cc5728df5a57d92fe30e6c3e9799ed2ff36cf6789623ecb5d4c0a29c0d547fa2",
  "0030_integration_e2e_credential_pairs.sql":
    "sha256:f56544579bdd280892c273001901ef1c16627fc1a6eb794109b49360159058a9",
  "0031_takoform_artifact_lifecycle.sql":
    "sha256:dda3a01d915ef5871ad5a7fb8499761bce4309243044aa0b206076e1cf9bda45",
  "0032_worker_runtime_input_preparations.sql":
    "sha256:1b54d7c911a8da53aa58b5b1ac54c91f4785bdb1e08125322227ae0ffd201e8f",
  "0033_takoform_artifact_lifecycle_forward_repair.sql":
    "sha256:1a9b9ada29694407494bcf9dcdf38a93ac0d089469b06e47d757cdac2a92a377",
  "0034_cloudflare_managed_worker_state.sql":
    "sha256:5d5922412ac3d479454191720cff3460b8d5c7484ecdb7041ebef584960483ec",
  "0035_worker_endpoint_origin_reservation_v2.sql":
    "sha256:658406c5316dc5cd596273f480f3cf3676cad0c0188daf49168aed4f5742dcc8",
  "0036_provider_repair_and_managed_schedule_reconciliation.sql":
    "sha256:bece89d176a5f28af29879cda9c5e969302ef800b4c4d1a1e6a3bd2f7ddf408b",
  "0037_worker_runtime_input_preparation_v2.sql":
    "sha256:dbea42fc9e522a4bbcd0ab3df4cebd99447ca6326e40b83767e49bd30ac3eb25",
  "0038_selfhost_edge_kv.sql":
    "sha256:c39955805b4a613a5544384d6dacdbc23c4ea5e42cc68d752cfadbfe69564282",
  "0039_takoform_live_native_claim_across_tenants.sql":
    "sha256:2827667a25efa9e46a004eeed0153dcf112ebb473a7e4ed4388f4846c01941c6",
  "0040_selfhost_queues_and_schedules.sql":
    "sha256:10b1e4207184576737717052eaddf66a567387ea11c8d47b1cac62f4bead7bec",
  "0041_selfhost_object_buckets.sql":
    "sha256:602dba6c847e1e292f77bbc8cc9031cdd8dbbf4fc820feab32cb557d92d79365",
  "0042_worker_endpoint_origin_reservation_space_id.sql":
    "sha256:e3f2c9ed578eb92100158059fc6c16d4719b67b1dafcc30645c10791196d0254",
  "0043_artifact_blob_io_fences.sql":
    "sha256:8a85fa1b6d8ba67fec9d4e37ac9975c9f575ade3c2e9d6d4c4c1ac1a977447fc",
  "0044_artifact_consumer_resolution_receipts.sql":
    "sha256:ea0ebaab3e944b23ddea3c0ab8c847560fec2931471c8dd8e81b334e5548b5e2",
  "0045_cloudflare_provider_executor_operations.sql":
    "sha256:7d87cb2eec7a3434ece89f1e5d2ecac470d1e717c0611ee3f47b5390f991f9f2",
  "0046_exact_artifact_recovery_receipts.sql":
    "sha256:e5cd3a0b5a955642a0072b819c5de7148dac03a12c21721e4ecf9013e6d5b189",
  "0047_sponsorship_cutover_consumption.sql":
    "sha256:d7629fce50cc6d84a97554e92f32f1f3c6920577565b7fa7d06b773fe4b699c6",
  "0048_resource_execution_evidence.sql":
    "sha256:64293c3efa4ffd07bde36bf440862fb9fcb6e57290c172b771b09d955c3d2740",
  "0049_artifact_consumer_active_resolution.sql":
    "sha256:260605201a3a932fd5702aa1fdd2a449b74945a9dcd86f205cb54fcbcd757b29",
  "0050_workflow_instances.sql":
    "sha256:df882d84764e23fb439261c9454485f23dbeed53fe922020da238b104ff5c3de",
  "0051_workflow_execution.sql":
    "sha256:289e747c1bd84eaef858b243739bc669736ea5c8dcca6871a0084ec19f50b968",
  "0052_workflow_termination_intent.sql":
    "sha256:f55d8f6a40b8ed539294517445f0472857f01a7ad2a958599a5b4a4e17cecb06",
  "0053_queue_custody.sql":
    "sha256:ff609a13b58b50cfd880efc4882620e5bba0c29f65fe8c9c74cfdb570a111276",
  "0054_queue_custody_readiness.sql":
    "sha256:e80e2f48e7df762cbc1c80805a75c6290d27bc7fe54a754ef2bbc8f8e3c3ff36",
  "0055_queue_custody_transfer_notices.sql":
    "sha256:36f151caa79b6bf20700dd2ed0e586d6db962e0bacf951abf3d4a17e8f5980e5",
  "0056_vector_index_storage.sql":
    "sha256:08f4c00798d4c8d377ba73abcd8e063d6e3e896f2f4b2d89c7e3830e1e11442a",
  "0057_cloudflare_managed_worker_version_execution_material.sql":
    "sha256:37ed54cda2385be78cbcb288683c1ce5896a902e49a5d9abe9231a825a6869d3",
  "0058_cloudflare_managed_worker_domain_receipts.sql":
    "sha256:11460e5d365ba0c5021b8432220e20acbbfe0104af3ca8fc921d3e8fc3824412",
  "0059_takoform_apply_provider_selection.sql":
    "sha256:c0af2dc82b77578496efe16e760d6a83727adf12385dda289637de142b3473eb",
  "0060_takoform_operation_generation.sql":
    "sha256:4d5c04322a3eee95669a8ad83186ad0bf4a69ca192110c6e05d07bebc5ca99c2",
  "0061_takoform_accepted_authority_continuity.sql":
    "sha256:63d2029fa680130f4af59fae2f1f613a7d9ea220816eb224576521b59943ad88",
  "0062_takoform_import_provider_selection.sql":
    "sha256:1ba57124b32b621eda2a7ba08a461731aead99ce956e82de59726cdb3c365c3e",
  "0063_cloudflare_managed_queue_retirement.sql":
    "sha256:fb247f28b621ebe800711013ff3ea4b11fa276c41f1a5c6ffc4344a51dd2cc66",
  "0064_cloudflare_managed_actor_owner_claims.sql":
    "sha256:8a08edaee06b9adcd5c974cfb56ba2f115153b7f87b1a0512d1137dc2c68c645",
  "0065_worker_runtime_input_lease_generation.sql":
    "sha256:b3b5a9f7533eccbac1a7e31008ae5737e5e68b2d532685fea2eb553cab86e94c",
  "0066_cloudflare_managed_actor_kv_capability_claims.sql":
    "sha256:14d9f1ba2d44c2628192d0b07d7f02e0ab9e3b1f1268c0517248dedfb47848e4",
  "0067_takoform_container_endpoint_hostname_index.sql":
    "sha256:b0b625959f24256a7be4c33ea031d7c6a02c7432536856747737e2612f771bdc",
  "0068_cloudflare_provider_invocation_custody.sql":
    "sha256:aadf44d445ba10a355e0bab32df3fb90e45a3f613dddce469ca1b14caaedcf24",
  "0069_cloudflare_provider_invocation_delete_ack.sql":
    "sha256:bdca8f59988ad1e6d9457a400e6afda872f622c3b2a994b5e26d61d83469c391",
  "0070_takoform_v2.sql": "sha256:eb17f276c487da01a0bb16a4605a436bcbb8ec43ae724ebb66022d24f612773b",
  "0071_v2_sqlite_migration_set_custody.sql":
    "sha256:e012cc3a966981c083fe496e44a683b05e159af65ae7566c29b3bc75ea4b1f80",
  "0072_v2_artifact_custody.sql":
    "sha256:2957b3b3837298cdda9d68459981d98a6bbf7291dd09e6845503936b95f73785",
  "0073_v2_reference_acceptance.sql":
    "sha256:cbbd9ae17aa61c9ac9f5a738f6d92206e410ce5756c30f3d7080617074083511",
  "0074_v2_worker_native_effects.sql":
    "sha256:9a6000586122425d0497f30a9975f632ac33019a17eb69c92b0cfa31f032480f",
  "0075_v2_artifact_progress.sql":
    "sha256:e60a7fbf4b45605c2eba81f9c847157aaa26dfe32cdb1d1850755e2d5f641521",
  "0076_v2_worker_invocation_custody.sql":
    "sha256:9b598b4bb465b0a7df7f49f2a8e8a0de690ab1a6740879266c433ed09138cfc6",
  "0077_v2_operation_acceptance_order.sql":
    "sha256:236764a188e80e80bab88ac73e37fff85ee8814f3b9b77423904e8022dadc02c",
  "0078_v2_worker_invocation_retirement.sql":
    "sha256:ba7f5ea649251011fcc88eb6e909f6e39202dda2052111ea6624be6c6b92af63",
  "0079_v2_worker_native_deletions.sql":
    "sha256:f8b4fdd60608f4c71a28c2d888c85457104905dffb48826f9a8ddccede0199c4",
  "0080_v2_worker_cron_trigger_matches.sql":
    "sha256:e073edc5605f20ff8c39450777f39bd85547f59cd7148d4051fdab3c90f27e68",
  "0081_v2_private_inputs.sql":
    "sha256:c371ee2d52bdde69fae5b70888913a5179beb3df6797067bd2ff0dc4aeaabe85",
  "0082_v2_queue_batch_settlements.sql":
    "sha256:9531bcf872272ddbdf370436a906223b15a13471aff7e4466f0b16f134ecdffc",
  "0083_v2_queue_consumer_acceptance.sql":
    "sha256:14227aaa009b3ac31adb23880fd529518aad8f1e9a1d31480c8a0606e4661cfa",
  "0084_v2_worker_invocation_no_native_dispatch.sql":
    "sha256:5e269f789b45883845c79561b248e7145ac146251af54b93b5ba16f9567ac43e",
  "0085_v2_edge_kv_native_custody.sql":
    "sha256:1a123aa756178762b45dd67949f36bea12a8be2f62b32e451480d0ce7f40fa11",
  "0086_v2_worker_service_invocation_custody.sql":
    "sha256:4bacc1b2d8d3d78a7736ccc66257d2e8c8a077ec82a0fc1a208038266b28a0d5",
  "0087_v2_worker_cron_invocation_custody.sql":
    "sha256:0375e932701b6596363468a784cdef91d56846f9e4a49cc65ff5890c0f2d0b7e",
  "0088_v2_worker_sqlite_external_drain.sql":
    "sha256:88bf294753e8bd43809634410c4a8648cb3e0500e7400d53ec4c8f17fae46c84",
  "0089_v2_worker_cron_match_guard_depth.sql":
    "sha256:eaed1f01e78de59c4488e5c882e984d6c5e5f9010e8e8bab51dac3a74f0fca7b",
  "0090_v2_queue_sqlite_external_drain.sql":
    "sha256:9a2590842a6986dbc9e0b906a3b0efdae2da7d1244c24a5cf2be81a8f11ab802",
  "0091_stripe_events.sql":
    "sha256:e32149261d1025e4fa375c944fb4299ab3bc140fade37832f8e0d3a394f96b6e",
  "0092_org_wallet_lifecycle.sql":
    "sha256:315fb662a48c013ed3299fb6f23e648e03bda5f4cabc0d03dcaf8777d048712f",
  "0093_wallet_credit_classification_proofs.sql":
    "sha256:fc0307e23ee2f80e3eb96da21db7ea065ba7a04d5c582191c34bdf9d4afc3037",
  "0094_wallet_usd_micros.sql":
    "sha256:7ce85b52626f6cbef6e06484e9cddb5052fab76f9718fea279108e2db6da8e44",
  "0095_stripe_billing.sql":
    "sha256:54f27fccaaa1d624505b333cf21ee0e7d59a798830a3c083b16065fa8f65a826",
  "0096_subscription_checkout_custody.sql":
    "sha256:050f0eced06d19e7503e42a6b4d9d7d529cc84d763fd55fcf0253ef5efaf712e",
  "0097_subscription_cancellation_custody.sql":
    "sha256:80f5572d6ae15250f2cb0202aedab692d4b68690595ca06a114ba39ee5949ca5",
  "0098_stripe_mode_realm.sql":
    "sha256:5865ae1809dad2887b7786ebc5a372266521826ecbf8c2f59c308d211f08272f",
  "0099_hosted_billing_extensions.sql":
    "sha256:b7ad0ad7876ac993d1b6de1cb14c2aea62067147638f48456626baf9673156d8",
  "0100_hosted_on_demand.sql":
    "sha256:da2b839959b4c7bc06e3d74507043c1ba9f6acf80baa927d8b6c30484d2676d4",
};

export function assertAuditedMigrationHashes(
  files: readonly MigrationFile[],
  count: number = AUDITED_MIGRATION_LINEAGE.length,
): void {
  for (const [index, name] of AUDITED_MIGRATION_LINEAGE.slice(0, count).entries()) {
    const file = files[index];
    const body = file === undefined ? null : readFileSync(file.path);
    const actualDigest = body === null ? "missing" : sha256(body);
    const expectedDigest = AUDITED_MIGRATION_SHA256[name];
    if (
      file?.name !== name ||
      file.digest !== expectedDigest ||
      actualDigest !== expectedDigest ||
      file?.bytes !== body?.byteLength
    ) {
      throw preflightError(
        `selected D1 wave requires the exact audited migration SHA-256 for every 0001-${String(
          count,
        ).padStart(4, "0")} file`,
        `position=${index + 1} name=${name} expected=${expectedDigest} actual=${actualDigest}`,
      );
    }
  }
}

/** Audit100 projection for source-owned successor consumers. This is not an
 * apply ceiling or permission to adopt any additional migration. */
export function readAuditedMigrationSourcePrefix100(
  directory: string = resolve(REPOSITORY, "migrations"),
): MigrationArtifact {
  const artifact = readMigrationArtifact(directory);
  if (
    artifact.files.length < 100 ||
    JSON.stringify(artifact.names.slice(0, 100)) !== JSON.stringify(AUDITED_MIGRATION_LINEAGE)
  )
    throw preflightError("audited migration prefix must be the exact original0001-0100");
  assertAuditedMigrationHashes(artifact.files.slice(0, 100));
  return createMigrationArtifact(artifact.files.slice(0, 100));
}
