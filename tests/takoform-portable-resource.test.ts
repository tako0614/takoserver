import { expect, expectTypeOf, test } from "bun:test";
import type { JsonObject } from "../src/ports.ts";
import type { TakoformStoredResource } from "../src/takoform/types.ts";
import {
  type ParsedResource,
  portableResourceView,
  resourceResponse,
} from "../src/takoform/wire.ts";

const RESOURCE = {
  apiVersion: "example.forms.test",
  kind: "Widget",
  form: {
    formRef: {
      apiVersion: "example.forms.test",
      kind: "Widget",
      definitionVersion: "1.0.0",
      schemaDigest: `sha256:${"a".repeat(64)}` as const,
    },
    implementationDigest: `sha256:${"b".repeat(64)}` as const,
  },
  metadata: { name: "widget", space: "main", uid: "uid-1", generation: "1", revision: "rev-1" },
  spec: {},
  status: { observedGeneration: "1", conditions: [], observed: { value: true } },
} satisfies TakoformStoredResource;

test("portable resource redaction preserves both wire shapes and the original record", async () => {
  const prepared: ParsedResource = {
    apiVersion: RESOURCE.apiVersion,
    kind: RESOURCE.kind,
    form: { formRef: RESOURCE.form.formRef },
    metadata: { name: RESOURCE.metadata.name, space: RESOURCE.metadata.space },
    spec: RESOURCE.spec,
  };
  const preparedView = portableResourceView(prepared, true);
  expectTypeOf(preparedView).toEqualTypeOf<ParsedResource>();
  expect(preparedView).toEqual(prepared);

  const { implementationDigest, ...form } = RESOURCE.form;
  const { observed, ...status } = RESOURCE.status;
  const view = portableResourceView(RESOURCE);
  expectTypeOf(view.form).toEqualTypeOf<
    Omit<TakoformStoredResource["form"], "implementationDigest">
  >();
  expectTypeOf(view.status.observed).toEqualTypeOf<JsonObject | undefined>();
  expect(view).toEqual({ ...RESOURCE, form });
  const response = resourceResponse(RESOURCE, 201, true);
  expect(response.status).toBe(201);
  expect(response.headers.get("etag")).toBe('"rev-1"');
  expect(response.headers.get("cache-control")).toBe("no-transform");
  expect(await response.text()).toBe(JSON.stringify({ ...RESOURCE, form, status }));
  expect(RESOURCE.form.implementationDigest).toBe(implementationDigest);
  expect(RESOURCE.status.observed).toEqual(observed);
});
