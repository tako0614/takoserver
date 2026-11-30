import type { ResourceSummary } from "../api.ts";
import { h } from "../dom.ts";
import { guideLink } from "../first-run.ts";
import {
  blankPaths,
  pathLabel,
  type ReferenceSlot,
  type StarterSpec,
  slotLabel,
  starterSpec,
  valueAt,
  withValueAt,
} from "../form-specs.ts";
import { formKind, formLabel } from "../forms.ts";
import { tr } from "../i18n.ts";
import { api } from "../state.ts";
import { setFieldError, toast } from "../ui.ts";

export type JsonSpecValidation =
  | { readonly ok: true; readonly value: Record<string, unknown> }
  | { readonly ok: false; readonly message: string };

export function validateJsonSpec(input: string): JsonSpecValidation {
  let value: unknown;
  try {
    value = JSON.parse(input);
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    return {
      ok: false,
      message: tr(`JSONの構文が正しくありません：${detail}`, `Invalid JSON: ${detail}`),
    };
  }
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return {
      ok: false,
      message: tr(
        "JSONオブジェクト（{ ... }）を入力してください。",
        "Enter a JSON object ({ ... }).",
      ),
    };
  }
  return { ok: true, value: value as Record<string, unknown> };
}

export function jsonSpec(text: string): Record<string, unknown> | null {
  const checked = validateJsonSpec(text);
  return checked.ok ? checked.value : null;
}

/** The Resources of one exact Form, first page only, or null when the Host did not answer. */
function resourcesOfForm(
  organizationId: string,
  form: string,
): Promise<{ readonly items: readonly ResourceSummary[]; readonly more: boolean } | null> {
  return api.resources(organizationId, { form }).then(
    ({ resources, cursor }) => ({ items: resources, more: cursor !== null }),
    () => null,
  );
}

/**
 * One choice per place the starter names another Resource. Choosing writes
 * that Resource's UID into the spec; the JSON stays the one thing that is
 * sent, so a person can still type any UID by hand.
 */
function referencePicker(
  organizationId: string,
  slots: readonly ReferenceSlot[],
  spec: HTMLTextAreaElement,
  onWrite: (text: string) => void,
  current: readonly string[] = [],
): { readonly element: HTMLElement; sync(): void; setDisabled(disabled: boolean): void } {
  let sending = false;
  const selects = slots.map((slot, index) => {
    const id = `create-resource-ref-${index}`;
    // The UIDs this choice offers, so the JSON can be matched without reading the DOM back.
    const offered: string[] = [];
    const select = h(
      "select",
      { class: "select", id, name: `ref-${index}`, autocomplete: "off" },
      h("option", { value: "" }, tr("読み込み中…", "Loading…")),
    );
    select.disabled = true;
    void resourcesOfForm(organizationId, slot.form).then((answer) => {
      const options: HTMLOptionElement[] = [
        h(
          "option",
          { value: "" },
          answer === null
            ? tr("読み込めませんでした", "Couldn't load")
            : answer.items.length === 0
              ? tr("まだありません", "None yet")
              : tr("リソースを選んでください", "Choose a Resource"),
        ),
        ...(answer?.items ?? []).map((item) =>
          h(
            "option",
            { value: item.uid },
            current.includes(item.uid)
              ? tr(`${item.name}（現在のもの）`, `${item.name} (current)`)
              : item.name,
          ),
        ),
      ];
      if (answer?.more)
        options.push(
          h(
            "option",
            { value: "", disabled: true },
            tr("ほかはUIDを直接書いてください", "Others: write the UID"),
          ),
        );
      offered.push(...(answer?.items ?? []).map((item) => item.uid));
      select.replaceChildren(...options);
      select.dataset.empty = String(answer === null || answer.items.length === 0);
      select.disabled = sending || select.dataset.empty === "true";
      sync();
    });
    select.addEventListener("change", () => {
      const parsed = jsonSpec(spec.value);
      if (!parsed || select.value === "") return;
      const next = withValueAt(parsed, slot.path, select.value);
      if (!next) return;
      onWrite(JSON.stringify(next, null, 2));
    });
    return {
      slot,
      select,
      offered,
      element: h(
        "div",
        { class: "field" },
        h(
          "label",
          { for: id },
          h("span", { class: "mono" }, slotLabel(slot)),
          ` — ${formLabel(slot.form)}`,
        ),
        select,
      ),
    };
  });
  // The choice follows the JSON: a UID typed by hand, or removed, shows here.
  const sync = (): void => {
    const parsed = jsonSpec(spec.value);
    for (const { slot, select, offered } of selects) {
      const current = parsed ? valueAt(parsed, slot.path) : undefined;
      select.value = typeof current === "string" && offered.includes(current) ? current : "";
    }
  };
  return {
    element: h(
      "div",
      { class: "field", style: { gap: "10px" } },
      h("span", { class: "field__label" }, tr("参照先", "References")),
      ...selects.map(({ element }) => element),
      h(
        "small",
        null,
        tr(
          "選ぶと、そのリソースのUIDが設定に入ります。一覧にないリソースは、UIDを設定に直接書けます。",
          "Choosing one writes its UID into the spec. For a Resource not listed, write its UID there yourself.",
        ),
      ),
    ),
    sync,
    setDisabled(disabled) {
      sending = disabled;
      for (const { select } of selects)
        select.disabled = disabled || select.dataset.empty !== "false";
    },
  };
}

/** What a create opens with when another page knows what to create. */
export interface CreatePreset {
  readonly form: string;
  readonly spec: Record<string, unknown>;
  readonly note?: string;
  /** Resources the preset's source names now, marked as such in the picker. */
  readonly current?: readonly string[];
}

export function createResourceSpecEditor(
  organizationId: string,
  preset: CreatePreset | undefined,
  onChange: () => void,
) {
  const specError = h("div", {
    class: "field__error",
    id: "create-resource-spec-error",
    hidden: true,
  });
  const specBaseDescribedBy = preset?.note ? ["create-resource-note"] : [];
  const validateSpecInline = (): JsonSpecValidation => {
    const checked = validateJsonSpec(spec.value);
    setFieldError(spec, specError, checked.ok ? null : checked.message, specBaseDescribedBy);
    return checked;
  };
  const spec = h("textarea", {
    class: "textarea",
    id: "create-resource-spec",
    name: "spec",
    autocomplete: "off",
    spellcheck: "false",
    ...(preset?.note ? { "aria-describedby": "create-resource-note" } : {}),
  });
  spec.value = "{}";
  const specHint = h("small");
  const artifactHint = h("small");
  const references = h("div");
  let picker: ReturnType<typeof referencePicker> | null = null;
  // The starter for the chosen Form, and the exact text the spec held when the
  // Console last wrote it. A spec the person has not touched follows the
  // chosen Form; an edited one is never overwritten, only offered the starter.
  let starter: StarterSpec | null = null;
  let untouched = "{}";
  // What a preset wrote: a whole spec of its own, not this Form's starter.
  let presetText: string | null = null;
  let chosen = "";
  // The starter's own empty places that the spec still leaves empty.
  const remainingBlanks = (parsed: Record<string, unknown> | null): (string | number)[][] =>
    starter && parsed
      ? blankPaths(starter.spec).filter((path) => valueAt(parsed, path) === "")
      : [];
  // Console-written text, sized so the whole starter shows without scrolling.
  const write = (text: string): void => {
    spec.value = text;
    spec.rows = Math.min(12, text.split("\n").length + 1);
    untouched = text;
  };
  const useStarter = (): void => {
    if (!starter) return;
    write(JSON.stringify(starter.spec, null, 2));
    validateSpecInline();
    onChange();
    picker?.sync();
    describeStarter();
  };
  const describeStarter = (): void => {
    if (!starter) {
      specHint.replaceChildren();
      artifactHint.replaceChildren();
      return;
    }
    const label = formLabel(chosen);
    const kind = formKind(chosen);
    // A migration set is seeded with the step that also composes its Form.
    const seedStep =
      kind === "SQLiteMigrationSet"
        ? guideLink(
            "11-bind-a-sqlite-database",
            tr("導入手順書（英語）の手順11", "step 11 of the install guide"),
          )
        : guideLink(
            "6-seed-held-artifacts",
            tr("導入手順書（英語）の手順6", "step 6 of the install guide"),
          );
    artifactHint.replaceChildren(
      ...(kind === "QueueConsumer"
        ? [
            tr(
              "キューが作成済みで、WorkerのDeploymentが、handlersに queue を含む版だけを配信するようになってから作成してください。それまではHostが拒否します（",
              "Create it once its queue exists and the Worker's Deployment serves only versions whose handlers include queue; until then the Host refuses it (",
            ),
            guideLink(
              "12-bind-kv-a-bucket-and-a-queue",
              tr("導入手順書（英語）の手順12", "step 12 of the install guide"),
            ),
            tr("）。", ")."),
          ]
        : []),
      ...("artifact" in starter.spec
        ? [
            h("span", { class: "mono" }, "url"),
            tr(" と ", " and "),
            h("span", { class: "mono" }, "sha256"),
            tr(" は、", " are the "),
            h("span", { class: "mono" }, "artifact"),
            tr(" として ", " that "),
            h("span", { class: "mono" }, "scripts/selfhost-artifact.ts seed"),
            tr(" が出力する値（その後Hostを再起動します。", " prints (then restart the Host; "),
            seedStep,
            tr(
              "）か、自分で公開HTTPSに置いたmanifestのURLとそのSHA-256です。manifestの形は上の公開仕様にあります。",
              "), or the URL and SHA-256 of a manifest you publish over public HTTPS. The manifest's shape is in the published contract above.",
            ),
          ]
        : []),
    );
    if (spec.value === presetText) {
      specHint.replaceChildren(
        remainingBlanks(jsonSpec(spec.value)).length > 0
          ? tr("空の値を埋めてください。", "Fill in the empty values.")
          : "",
      );
      return;
    }
    if (spec.value !== untouched) {
      specHint.replaceChildren(
        remainingBlanks(jsonSpec(spec.value)).length > 0
          ? tr(
              "入力した設定を使います。空の値を埋めてください。",
              "Your spec is kept. Fill in the empty values.",
            )
          : tr("入力した設定を使います。", "Your spec is kept."),
        " ",
        h(
          "button",
          { class: "btn btn--sm", type: "button", onClick: useStarter },
          tr(`${label}の最小の設定で置き換える`, `Replace with the smallest ${label} spec`),
        ),
      );
      return;
    }
    specHint.replaceChildren(
      Object.keys(starter.spec).length === 0
        ? tr(
            `${label}は空の設定 {} で作成できます。`,
            `${label} is created with an empty spec, {}.`,
          )
        : remainingBlanks(jsonSpec(spec.value)).length > 0
          ? tr(
              `${label}が受け付ける最小の設定です。空の値を埋めてください。`,
              `The smallest spec ${label} accepts. Fill in the empty values.`,
            )
          : tr(`${label}が受け付ける最小の設定です。`, `The smallest spec ${label} accepts.`),
    );
  };
  // Called on every change to the Form control, including each support answer;
  // only a different Form changes the starter.
  const selectForm = (selected: string): void => {
    if (selected === chosen) return;
    chosen = selected;
    const previous = starter;
    starter = selected ? starterSpec(selected) : null;
    if (spec.value === untouched) {
      // A Resource already chosen for the same place and Form carries over.
      const before = jsonSpec(spec.value);
      let next: Record<string, unknown> = starter?.spec ?? {};
      for (const slot of starter?.references ?? []) {
        const carried = before ? valueAt(before, slot.path) : undefined;
        const same = previous?.references.some(
          (old) => old.form === slot.form && pathLabel(old.path) === pathLabel(slot.path),
        );
        if (same && typeof carried === "string" && carried !== "")
          next = withValueAt(next, slot.path, carried) ?? next;
      }
      write(JSON.stringify(next, null, 2));
    }
    // A preset of this Form may leave out a place its starter names, such as
    // a static-site version's code bundle; that place is not offered.
    const slots = (starter?.references ?? []).filter(
      (slot) =>
        !preset || preset.form !== selected || valueAt(preset.spec, slot.path) !== undefined,
    );
    picker =
      slots.length > 0
        ? referencePicker(
            organizationId,
            slots,
            spec,
            (text) => {
              // A chosen Resource is the Console's own writing, like the starter;
              // a preset written so stays a preset.
              const fromPreset = spec.value === presetText;
              write(text);
              if (fromPreset) presetText = text;
              onChange();
              picker?.sync();
              describeStarter();
            },
            preset?.current,
          )
        : null;
    references.replaceChildren(picker?.element ?? "");
    picker?.sync();
    describeStarter();
  };
  spec.addEventListener("input", () => {
    validateSpecInline();
    onChange();
    picker?.sync();
    describeStarter();
  });

  const elements = [
    references,
    h(
      "div",
      { class: "field" },
      h("label", { for: "create-resource-spec" }, tr("設定 (JSON)", "Spec (JSON)")),
      spec,
      specError,
      specHint,
      artifactHint,
    ),
  ];
  return {
    elements,
    selectForm,
    applyPreset() {
      if (!preset) return;
      write(JSON.stringify(preset.spec, null, 2));
      presetText = spec.value;
      picker?.sync();
      describeStarter();
    },
    read: () => jsonSpec(spec.value),
    validate: validateSpecInline,
    validateRequiredValues(parsed: Record<string, unknown>): boolean {
      const blanks = remainingBlanks(parsed);
      if (blanks.length === 0) return true;
      const blankMessage = tr(
        `まだ空の値があります：${blanks.map(pathLabel).join("、")}`,
        `Still empty: ${blanks.map(pathLabel).join(", ")}`,
      );
      setFieldError(spec, specError, blankMessage, specBaseDescribedBy);
      spec.focus?.();
      toast(blankMessage, "bad");
      return false;
    },
    focus: () => spec.focus?.(),
    setDisabled(disabled: boolean) {
      spec.disabled = disabled;
      picker?.setDisabled(disabled);
    },
  };
}
