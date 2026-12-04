import { type Child, h, svg, text } from "./dom.ts";
import { consoleLocale, tr } from "./i18n.ts";
import type { Async, Signal } from "./reactive.ts";
import { effect, signal } from "./reactive.ts";

/** The pieces every screen is built from. */

export const ICON = {
  home: "M3 10.5 12 3l9 7.5M5.5 9.5V20h13V9.5",
  layers: "M12 3 3 8l9 5 9-5-9-5ZM3 13l9 5 9-5M3 17.5l9 5 9-5",
  wallet:
    "M3 7.5A2.5 2.5 0 0 1 5.5 5H18v3M3 7.5V17a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-2M3 7.5h16a2 2 0 0 1 2 2V15m0 0h-4a1.5 1.5 0 0 1 0-3h4",
  key: "M15.5 3a5.5 5.5 0 1 0-4.9 8L9 12.6V15H6.5v2.5H4V21h4l7-7a5.5 5.5 0 0 0 .5-11Zm1.5 4.5h.01",
  activity: "M3 12h3.5L9 5l4 14 2.5-7H21",
  gear: "M12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6ZM19.4 15a1.7 1.7 0 0 0 .3 1.9l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-2.9 1.2V21a2 2 0 1 1-4 0v-.1A1.7 1.7 0 0 0 7 19.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0-1.2-2.9H3a2 2 0 1 1 0-4h.1A1.7 1.7 0 0 0 4.7 7l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 2.9-1.2V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 2.9 1.2l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0 1.2 2.9H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1Z",
  copy: "M9 9h10v10H9zM5 15V5h10",
  check: "m4.5 12.5 5 5 10-11",
  sun: "M12 4V2m0 20v-2m8-8h2M2 12h2m13.7-5.7 1.4-1.4M4.9 19.1l1.4-1.4m0-11.4L4.9 4.9m14.2 14.2-1.4-1.4M16 12a4 4 0 1 1-8 0 4 4 0 0 1 8 0Z",
  moon: "M20 14.5A8.5 8.5 0 1 1 9.5 4a7 7 0 0 0 10.5 10.5Z",
  monitor: "M3 5h18v11H3zM9 20h6M12 16v4",
  chevron: "m9 5 7 7-7 7",
  menu: "M4 7h16M4 12h16M4 17h16",
  plus: "M12 5v14M5 12h14",
  refresh: "M20 12a8 8 0 1 1-2.6-5.9M20 4v5h-5",
  signOut: "M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4M16 17l5-5-5-5M21 12H9",
  alert:
    "M12 8v5m0 3h.01M10.3 3.9 2.6 17a2 2 0 0 0 1.7 3h15.4a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0Z",
  close: "M18 6 6 18M6 6l12 12",
} as const;

export function icon(path: string, size = 16): SVGSVGElement {
  return svg(path, size);
}

export function badge(
  label: string,
  tone: "ok" | "warn" | "bad" | "accent" | "idle" = "idle",
  withDot = false,
): HTMLElement {
  return h(
    "span",
    { class: tone === "idle" ? "badge" : `badge badge--${tone}` },
    withDot ? h("i", { class: "dot" }) : null,
    text(label),
  );
}

/**
 * An identifier the reader can take with them.
 *
 * Digests, uids and key ids exist to be pasted somewhere else. Showing one
 * without a way to copy it exactly invites a person to retype 64 hex
 * characters, and that is a defect however good the rest of the page is.
 */
export function copyable(value: string, display?: string): HTMLElement {
  const label = h("span", { class: "mono truncate" }, display ?? value);
  const mark = h("span", { class: "copy__icon" }, icon(ICON.copy, 13));
  const button = h(
    "button",
    {
      class: "copy",
      type: "button",
      title: `${tr("コピー", "Copy")} ${value}`,
      onClick: (event: Event) => {
        event.stopPropagation();
        copyText(value, mark);
      },
    },
    label,
    mark,
  );
  return button;
}

/** Copies text, says so, and shows a check in `mark` for a moment. */
export function copyText(value: string, mark: HTMLElement): void {
  void navigator.clipboard.writeText(value).then(
    () => {
      mark.replaceChildren(icon(ICON.check, 13));
      toast(tr("コピーしました", "Copied"), "ok");
      setTimeout(() => mark.replaceChildren(icon(ICON.copy, 13)), 1_400);
    },
    () =>
      toast(
        tr(
          "ブラウザがクリップボードへのアクセスを拒否しました",
          "The browser refused clipboard access",
        ),
        "bad",
      ),
  );
}

export function card(title: Child, body: Child, actions?: Child): HTMLElement {
  return h(
    "section",
    { class: "card" },
    title === null
      ? null
      : h(
          "header",
          { class: "card__head" },
          h("div", { class: "card__title" }, title),
          h("div", { style: { flex: "1" } }),
          actions ?? null,
        ),
    body,
  );
}

export function stat(label: string, value: Child, note?: Child): HTMLElement {
  return h(
    "div",
    { class: "card" },
    h(
      "div",
      { class: "card__body" },
      h("div", { class: "stat__label" }, label),
      h("div", { class: "stat__value" }, value),
      note ? h("div", { class: "stat__note" }, note) : null,
    ),
  );
}

/**
 * An empty or missing state. When it stands in for a whole page (no
 * organization, no such page, no such Resource), `heading` makes its title
 * the page's one `h1`, so a screen reader still lands on a named page.
 */
export function empty(
  title: string,
  body: Child,
  action?: Child,
  options: { readonly heading?: boolean } = {},
): HTMLElement {
  return h(
    "div",
    { class: "empty" },
    h(options.heading ? "h1" : "div", { class: "empty__title" }, title),
    h("div", { class: "empty__body" }, body),
    action ? h("div", { style: { marginTop: "14px" } }, action) : null,
  );
}

export function skeletonRows(count = 4): HTMLElement {
  // The bars are decoration; the status line is what a screen reader hears,
  // so a loading region is announced instead of reading as empty.
  return h(
    "div",
    {
      class: "card__body",
      role: "status",
      "aria-busy": "true",
      style: { display: "grid", gap: "12px" },
    },
    h("span", { class: "visually-hidden" }, tr("読み込み中…", "Loading…")),
    ...Array.from({ length: count }, (_, index) =>
      h("div", {
        class: "skeleton",
        "aria-hidden": "true",
        style: { width: `${100 - index * 9}%` },
      }),
    ),
  );
}

/**
 * Renders the three states a request can be in.
 *
 * Screens call this instead of testing `state` themselves, so a page cannot
 * accidentally render a spinner forever, or an emptiness that is really a
 * failure to ask.
 */
export function whenReady<Value>(
  async: Async<Value>,
  ready: (value: Value) => Child,
  options: { readonly retry?: () => void; readonly skeleton?: Child } = {},
): Child {
  if (async.state === "loading") return options.skeleton ?? skeletonRows();
  if (async.state === "error") {
    return h(
      "div",
      { class: "card__body" },
      h(
        "div",
        { class: "notice notice--bad", role: "alert" },
        icon(ICON.alert),
        h("div", null, explain(async.error)),
      ),
      options.retry
        ? h(
            "div",
            { style: { marginTop: "12px" } },
            h(
              "button",
              { class: "btn btn--sm", type: "button", onClick: options.retry },
              icon(ICON.refresh, 13),
              text(tr("再試行", "Try again")),
            ),
          )
        : null,
    );
  }
  return ready(async.value);
}

/**
 * Turns an error into something a person can act on.
 *
 * The server's codes are stable and terse; a console that prints them raw
 * makes every failure look like a bug. Anything unrecognised is shown as
 * itself rather than flattened into "something went wrong", because the code
 * is what someone would quote when asking for help.
 */
export function explain(error: Error): string {
  const code = (error as { code?: string }).code ?? error.message;
  const detail = (error as { detail?: unknown }).detail;
  const status = (error as { status?: unknown }).status;
  const known: Record<string, string> = {
    // Only the Host's own answer; the console's checks use the code too.
    ...(typeof status === "number" && status >= 400 && status < 500
      ? {
          invalid_request: tr(
            "Hostはこのリクエストをそのままでは受け付けませんでした。入力内容を確認してください。",
            "The Host did not accept this request as written. Check what you entered.",
          ),
        }
      : {}),
    unreachable: tr(
      "APIに接続できません。接続先とネットワークを確認してください。",
      "Could not reach the API. Check the origin and your connection.",
    ),
    unauthenticated: tr(
      "セッションの有効期限が切れました。もう一度サインインしてください。",
      "Your session is no longer valid. Sign in again.",
    ),
    permission_denied: tr(
      "このアカウントには操作する権限がありません。",
      "This account is not allowed to do that.",
    ),
    forbidden: tr(
      "このアカウントやキーには、この操作の権限がありません。",
      "This account or key is not allowed to do that.",
    ),
    not_found: tr(
      "対象が存在しないか、所有していません。",
      "That does not exist, or is not yours.",
    ),
    invalid_argument: tr(
      "入力内容を受け付けられませんでした。",
      "The request was not accepted as written.",
    ),
    insufficient_funds: tr(
      "利用可能な残高が不足しています。",
      "The wallet does not hold enough available balance.",
    ),
    form_unknown: tr(
      "このHostは、指定したFormに対応していません。",
      "This Host does not serve that exact Form.",
    ),
    unsupported_form: tr(
      "このHostは、指定したFormに対応していません。",
      "This Host does not serve that exact Form.",
    ),
    invalid_spec: tr(
      "このFormの設定として受け付けられませんでした。Formの公開仕様と照らし合わせてください。",
      "This Host does not accept that spec for the Form. Check it against the Form's published contract.",
    ),
    name_conflict: tr(
      "この名前は、この組織の別のリソースがすでに使っています（Formを問いません）。別の名前にしてください。",
      "Another Resource in this organization already has that name, whatever its Form. Choose another name.",
    ),
    dependency_conflict: tr(
      "関係する別のリソースの状態により、この変更は受け付けられませんでした。たとえば、参照先がまだ存在しない、処理中である、必要なFormではない、または削除の場合にまだこのリソースを参照しているリソースがある、といった場合です。",
      "Another Resource stands in the way of this change. For example, one it names does not exist yet, is still changing, or is not of the Form required; or, for a delete, another Resource still names this one.",
    ),
    resource_busy: tr(
      "このリソースか、関係するリソースが前の変更を処理中です。完了してからやり直してください。",
      "This Resource, or one it depends on, is still applying an earlier change. Try again once it finishes.",
    ),
    generation_conflict: tr(
      "ページを読み込んだ後に、このリソースが変更されました。再読み込みして内容を確認し、やり直してください。",
      "This Resource changed after the page read it. Reload, check it, and try again.",
    ),
    idempotency_conflict: tr(
      "同じキーで、内容の異なるリクエストがすでに送られています。このダイアログを閉じて、最初からやり直してください（新しいキーで送ります）。",
      "A different request was already sent under the same key. Close this dialog and start again; a new one uses a new key.",
    ),
    gone: tr("このリソースは削除されています。", "This Resource has been deleted."),
    temporarily_unavailable: tr(
      "Hostが一時的に処理できません。少し待ってからやり直してください。",
      "The Host cannot take this right now. Try again shortly.",
    ),
    conflict: tr(
      "先に別の変更が行われました。再読み込みしてやり直してください。",
      "Something else changed this first. Reload and try again.",
    ),
  };
  // The console's own reading of an answer it could not parse, and a Host that
  // failed rather than refused, are not refusals; saying "refused" sends a
  // person to fix input that was never the problem.
  const unreadable = tr(
    `Hostの応答をこのコンソールで読み取れませんでした。ページを再読み込みしてください。続く場合は、コンソールとHostのバージョンが一致しているか運用者に確認してください（${code}）。`,
    `This console could not read the Host's answer. Reload the page; if it keeps happening, ask the operator whether the console and Host versions match (${code}).`,
  );
  const failed =
    typeof status === "number" && status >= 500
      ? tr(
          `Hostで問題が発生しました（HTTP ${status}、${code}）。少し待ってからやり直してください。`,
          `The Host ran into a problem (HTTP ${status}, ${code}). Try again shortly.`,
        )
      : null;
  const sentence =
    known[code] ??
    (code === "invalid_response" ? unreadable : null) ??
    failed ??
    tr(`サーバーが拒否しました: ${code}`, `The server refused this: ${code}`);
  // The Host's own explanation is a specific English sentence, so it replaces
  // the general one; in Japanese it follows a neutral line.
  if (typeof detail !== "string" || detail === "") return sentence;
  return tr(
    `Hostが受け付けませんでした（${code}）。Hostからの説明（英語）：${detail}`,
    `${detail} (${code})`,
  );
}

/* ------------------------------------------------------------------ json -- */

/**
 * Pretty-printed JSON with the structure coloured.
 *
 * Built from text nodes, never markup: the values here are a customer's own
 * declarations, and a resource whose name contains a tag must render as that
 * name rather than as a tag.
 */
export function jsonBlock(value: unknown): HTMLElement {
  // Focusable so a keyboard can scroll a long line into view (WCAG 2.1.1).
  const pre = h("pre", { class: "json", tabindex: "0" });
  write(pre, value, 0);
  return pre;
}

function write(into: HTMLElement, value: unknown, depth: number): void {
  const pad = "  ".repeat(depth);
  const padInner = "  ".repeat(depth + 1);
  if (value === null || typeof value === "boolean") {
    into.append(h("span", { class: "json__atom" }, String(value)));
    return;
  }
  if (typeof value === "number") {
    into.append(h("span", { class: "json__number" }, String(value)));
    return;
  }
  if (typeof value === "string") {
    into.append(h("span", { class: "json__string" }, JSON.stringify(value)));
    return;
  }
  if (Array.isArray(value)) {
    if (value.length === 0) {
      into.append(text("[]"));
      return;
    }
    into.append(text("[\n"));
    value.forEach((item, index) => {
      into.append(text(padInner));
      write(into, item, depth + 1);
      into.append(text(index === value.length - 1 ? "\n" : ",\n"));
    });
    into.append(text(`${pad}]`));
    return;
  }
  const entries = Object.entries(value as Record<string, unknown>);
  if (entries.length === 0) {
    into.append(text("{}"));
    return;
  }
  into.append(text("{\n"));
  entries.forEach(([key, item], index) => {
    into.append(text(padInner));
    into.append(h("span", { class: "json__key" }, JSON.stringify(key)));
    into.append(text(": "));
    write(into, item, depth + 1);
    into.append(text(index === entries.length - 1 ? "\n" : ",\n"));
  });
  into.append(text(`${pad}}`));
}

/* ----------------------------------------------------------------- modal -- */

export interface ModalOptions {
  readonly title: string;
  readonly body: Child;
  readonly confirmLabel?: string;
  readonly confirmTone?: "primary" | "danger";
  readonly onConfirm?: () => void | Promise<void>;
  /** While true, the confirm is disabled: the request would only be refused. */
  readonly confirmBlocked?: () => boolean;
  readonly dismissLabel?: string;
  readonly onClose?: () => void;
  /**
   * Whether a click on the backdrop closes the dialog. Off for a dialog whose
   * content cannot be shown again, such as a new key's secret: a stray click
   * must not lose it. Escape and the dismiss button still close it.
   */
  readonly dismissOnBackdrop?: boolean;
}

const FOCUSABLE_SELECTOR = [
  "a[href]",
  "button:not([disabled]):not([hidden])",
  "input:not([disabled]):not([hidden]):not([type='hidden'])",
  "select:not([disabled]):not([hidden])",
  "textarea:not([disabled]):not([hidden])",
  "summary",
  "[tabindex]:not([tabindex='-1'])",
].join(", ");

function isVisibleFocusable(node: HTMLElement): boolean {
  if (node.hidden) return false;
  if (typeof node.closest === "function") {
    if (node.closest("[hidden], [inert]")) return false;
    const closedDetails = node.closest("details:not([open])");
    if (closedDetails && node.closest("summary")?.parentElement !== closedDetails) return false;
  }
  return true;
}

let nextModalTitleId = 0;
const modalStack: HTMLElement[] = [];
const inertCounts = new WeakMap<HTMLElement, number>();

export function hasOpenModal(): boolean {
  return modalStack.length > 0;
}

function isImeComposing(event: KeyboardEvent): boolean {
  return event.isComposing || event.keyCode === 229;
}

function isEditableTarget(target: EventTarget | null): boolean {
  if (!target || typeof target !== "object") return false;
  const node = target as {
    readonly tagName?: string;
    readonly tag?: string;
    readonly isContentEditable?: boolean;
  };
  if (node.isContentEditable === true) return true;
  const tag = (node.tagName ?? node.tag ?? "").toUpperCase();
  return tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT";
}

let activeSearchShortcutCleanup: (() => void) | null = null;

/**
 * Binds `/` to focus a page's filter input and IME-safe `Escape` to clear it.
 *
 * Replaces any previous page's global listener. When `isActive` is supplied,
 * the listener stays registered across temporary unmounts (such as initial
 * loading or Reload/Refresh) and detaches once `isActive()` returns false.
 * Without `isActive`, it falls back to detaching once `input` is disconnected.
 */
export function bindSearchShortcut(
  input: HTMLInputElement,
  onClear?: () => void,
  isActive?: () => boolean,
): void {
  activeSearchShortcutCleanup?.();
  const onWindowKeyDown = (event: KeyboardEvent): void => {
    if (isActive) {
      if (!isActive()) {
        cleanup();
        return;
      }
      if (typeof input.isConnected === "boolean" && !input.isConnected) return;
    } else if (typeof input.isConnected === "boolean" && !input.isConnected) {
      cleanup();
      return;
    }
    if (isImeComposing(event)) return;
    if (event.key !== "/" || event.ctrlKey || event.metaKey || event.altKey) return;
    if (hasOpenModal()) return;
    if (isEditableTarget(event.target)) return;
    event.preventDefault?.();
    input.focus?.();
    if (typeof input.select === "function") input.select();
  };
  const cleanup = (): void => {
    if (typeof window !== "undefined" && typeof window.removeEventListener === "function") {
      window.removeEventListener("keydown", onWindowKeyDown);
    }
    if (activeSearchShortcutCleanup === cleanup) activeSearchShortcutCleanup = null;
  };
  activeSearchShortcutCleanup = cleanup;
  if (typeof window !== "undefined" && typeof window.addEventListener === "function") {
    window.addEventListener("keydown", onWindowKeyDown);
  }

  if (typeof input.addEventListener === "function") {
    input.addEventListener("keydown", (event: KeyboardEvent) => {
      if (event.key !== "Escape" || isImeComposing(event)) return;
      if (input.value === "") return;
      event.preventDefault?.();
      input.value = "";
      onClear?.();
    });
  }
}

export function listFilterToolbar(options: {
  readonly id: string;
  readonly label: () => string;
  readonly filter: Signal<string>;
  readonly total: () => number;
  readonly matched: () => number;
  readonly isActive: () => boolean;
}): { readonly element: HTMLElement; readonly clear: () => void } {
  const { id, label, filter, total, matched, isActive } = options;
  const input = h("input", {
    class: "input",
    id,
    name: "filter",
    autocomplete: "off",
    type: "search",
    placeholder: label(),
    "aria-label": label(),
    value: "",
    onInput: (event: Event) => filter.set((event.target as HTMLInputElement).value),
  });
  const clear = (): void => {
    input.value = "";
    filter.set("");
    input.focus?.();
  };
  bindSearchShortcut(input, () => filter.set(""), isActive);
  // Keep the status live region exposed in the accessibility tree even while
  // inactive (visually-hidden rather than display: none) so the very first
  // filter keystroke or paste is announced reliably by screen readers.
  const count = h("span", {
    class: "filter-count visually-hidden",
    role: "status",
    "aria-live": "polite",
  });
  const clearButton = h(
    "button",
    {
      class: "btn btn--ghost btn--sm",
      type: "button",
      "aria-label": tr("絞り込みをクリア", "Clear filter"),
      hidden: true,
      onClick: clear,
    },
    tr("クリア", "Clear"),
  );
  effect(() => {
    const active = filter() !== "";
    count.className = active ? "filter-count" : "filter-count visually-hidden";
    clearButton.hidden = !active;
    count.replaceChildren(
      active ? text(tr(`${matched()} / ${total()} 件`, `${matched()} of ${total()}`)) : text(""),
    );
  });
  return {
    clear,
    element: h(
      "div",
      { class: "toolbar" },
      h(
        "div",
        { class: "search-box" },
        input,
        h("kbd", { class: "kbd-hint", "aria-hidden": "true" }, "/"),
      ),
      count,
      clearButton,
    ),
  };
}

/**
 * Builds a stable refresh button whose busy state updates in place, so
 * keyboard focus is preserved across `"ready" -> "loading" -> "ready"`
 * transitions and retired pages stop reacting to late network updates.
 */
export function refreshButton(options: {
  readonly idleLabel: () => string;
  readonly busyLabel: () => string;
  readonly isActive: () => boolean;
  readonly isBusy: () => boolean;
  readonly onRefresh: () => void;
  readonly compact?: boolean;
}): HTMLButtonElement {
  const glyph = icon(ICON.refresh, options.compact ? 13 : 14);
  const label = h("span");
  let currentBusy = false;
  const button = h(
    "button",
    {
      class: options.compact ? "btn btn--sm" : "btn",
      type: "button",
      onClick: () => {
        if (!currentBusy && options.isActive()) options.onRefresh();
      },
    },
    glyph,
    label,
  );
  const syncAttr = (el: Element, name: string, value: string | null): void => {
    if (value !== null) {
      el.setAttribute(name, value);
    } else if (typeof el.removeAttribute === "function") {
      el.removeAttribute(name);
    }
  };
  effect(() => {
    const active = options.isActive();
    const busy = active && options.isBusy();
    currentBusy = busy;
    syncAttr(button, "aria-busy", busy ? "true" : null);
    syncAttr(button, "aria-disabled", busy ? "true" : null);
    syncAttr(glyph, "class", busy ? "icon--spin" : null);
    label.replaceChildren(text(busy ? options.busyLabel() : options.idleLabel()));
  });
  return button;
}

/**
 * Updates inline validation state (`aria-invalid`, `aria-describedby`, and
 * visible error text) on a form control while preserving base helper IDs.
 */
export function setFieldError(
  control: HTMLElement,
  errorElement: HTMLElement,
  message: string | null,
  baseDescribedBy?: readonly string[],
): void {
  const base = (baseDescribedBy ?? []).filter((id) => id !== "");
  const errorId =
    errorElement.id ||
    (typeof errorElement.getAttribute === "function" ? errorElement.getAttribute("id") : null) ||
    "";
  if (message) {
    errorElement.hidden = false;
    if (typeof errorElement.setAttribute === "function") {
      errorElement.setAttribute("role", "alert");
    }
    if (typeof errorElement.replaceChildren === "function") {
      errorElement.replaceChildren(text(message));
    }
    if (typeof control.setAttribute === "function") {
      control.setAttribute("aria-invalid", "true");
      const ids = errorId ? [...base, errorId] : base;
      if (ids.length > 0) control.setAttribute("aria-describedby", ids.join(" "));
    }
  } else {
    errorElement.hidden = true;
    if (typeof errorElement.removeAttribute === "function") {
      errorElement.removeAttribute("role");
    }
    if (typeof errorElement.replaceChildren === "function") {
      errorElement.replaceChildren();
    }
    if (typeof control.removeAttribute === "function") {
      control.removeAttribute("aria-invalid");
    } else if (typeof control.setAttribute === "function") {
      control.setAttribute("aria-invalid", "false");
    }
    if (base.length > 0) {
      if (typeof control.setAttribute === "function") {
        control.setAttribute("aria-describedby", base.join(" "));
      }
    } else if (typeof control.removeAttribute === "function") {
      control.removeAttribute("aria-describedby");
    }
  }
}

export function openModal(options: ModalOptions): () => void {
  let stopBlocking: (() => void) | null = null;
  let closed = false;
  const opener =
    typeof document !== "undefined" &&
    "activeElement" in document &&
    document.activeElement &&
    typeof (document.activeElement as HTMLElement).focus === "function"
      ? (document.activeElement as HTMLElement)
      : null;
  const inerted: HTMLElement[] = [];

  const close = (): void => {
    if (closed) return;
    closed = true;
    stopBlocking?.();
    const stackIndex = modalStack.lastIndexOf(scrim);
    if (stackIndex >= 0) modalStack.splice(stackIndex, 1);
    scrim.remove();
    for (const element of inerted) {
      const next = (inertCounts.get(element) ?? 1) - 1;
      if (next <= 0) {
        inertCounts.delete(element);
        element.inert = false;
      } else {
        inertCounts.set(element, next);
      }
    }
    document.removeEventListener("keydown", onKey);
    options.onClose?.();
    if (
      opener &&
      (typeof opener.isConnected !== "boolean" || opener.isConnected) &&
      !(typeof opener.closest === "function" && opener.closest("[inert]"))
    ) {
      opener.focus();
    } else if (typeof document.getElementById === "function") {
      const main = document.getElementById("main-content") as HTMLElement | null;
      if (main && !(typeof main.closest === "function" && main.closest("[inert]"))) {
        main.focus?.();
      }
    }
  };
  const onKey = (event: KeyboardEvent): void => {
    if (modalStack[modalStack.length - 1] !== scrim) return;
    if (isImeComposing(event)) return;
    if (event.key === "Escape") {
      event.preventDefault?.();
      close();
      return;
    }
    if (event.key === "Tab" && typeof dialog.querySelectorAll === "function") {
      const focusable = Array.from(dialog.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR)).filter(
        isVisibleFocusable,
      );
      if (focusable.length === 0) {
        event.preventDefault?.();
        dialog.focus?.();
        return;
      }
      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      const active = document.activeElement as HTMLElement | null;
      const inside =
        typeof dialog.contains === "function" && active ? dialog.contains(active) : false;
      if (event.shiftKey) {
        if (!inside || active === dialog || active === first) {
          event.preventDefault?.();
          last?.focus();
        }
      } else if (!inside || active === last) {
        event.preventDefault?.();
        first?.focus();
      }
    }
  };

  let confirm: HTMLButtonElement | null = null;
  if (options.onConfirm) {
    const button = h("button", {
      class: `btn btn--${options.confirmTone ?? "primary"}`,
      type: "button",
    });
    button.append(options.confirmLabel ?? tr("確認", "Confirm"));
    // A confirm that talks to the server disables itself while it does, so a
    // second click cannot issue the same mutation twice.
    let sending = false;
    const blocked = options.confirmBlocked;
    const settle = (): void => {
      button.disabled = sending || (blocked?.() ?? false);
    };
    button.addEventListener("click", () => {
      const done = options.onConfirm?.();
      if (done instanceof Promise) {
        sending = true;
        settle();
        void done.finally(() => {
          sending = false;
          settle();
          if (closed || modalStack[modalStack.length - 1] !== scrim) return;
          // Disabling a focused confirm button while sending moves focus to
          // document.body; if the dialog stays open after a refusal and no
          // field claimed focus, return focus inside the dialog.
          const active =
            typeof document !== "undefined" && "activeElement" in document
              ? (document.activeElement as HTMLElement | null)
              : null;
          const inside =
            typeof dialog.contains === "function" && active ? dialog.contains(active) : false;
          if (!inside) {
            (!button.disabled ? button : dialog).focus?.();
          }
        });
      }
    });
    if (blocked) stopBlocking = effect(settle);
    confirm = button;
  }

  const titleId = `modal-title-${++nextModalTitleId}`;
  let startedInsideDialog = false;
  const dialog = h(
    "div",
    {
      class: "modal",
      role: "dialog",
      "aria-modal": "true",
      "aria-label": options.title,
      "aria-labelledby": titleId,
      tabindex: "-1",
      onPointerdown: () => {
        startedInsideDialog = true;
      },
    },
    h("header", { class: "modal__head", id: titleId }, options.title),
    h("div", { class: "modal__body" }, options.body),
    h(
      "footer",
      { class: "modal__foot" },
      h(
        "button",
        { class: "btn", type: "button", onClick: close },
        options.dismissLabel ?? tr("キャンセル", "Cancel"),
      ),
      confirm,
    ),
  );

  const scrim = h(
    "div",
    {
      class: "scrim",
      onPointerdown: (event: PointerEvent) => {
        if (event.target === scrim) startedInsideDialog = false;
      },
      onClick: (event: MouseEvent) => {
        const draggedOut = startedInsideDialog;
        startedInsideDialog = false;
        if (event.target === scrim && !draggedOut && options.dismissOnBackdrop !== false) close();
      },
    },
    dialog,
  );

  // Prevent keyboard and pointer interaction with background siblings while open,
  // keeping the toast live region active and ref-counting stacked modals.
  const toasts = toastHost();
  const siblings = Array.from(document.body.children ?? []) as HTMLElement[];
  for (const sibling of siblings) {
    if (sibling === scrim || sibling === toasts) continue;
    const count = inertCounts.get(sibling) ?? 0;
    if (count === 0 && sibling.inert === true) continue;
    inertCounts.set(sibling, count + 1);
    sibling.inert = true;
    inerted.push(sibling);
  }
  modalStack.push(scrim);
  document.body.append(scrim);
  document.addEventListener("keydown", onKey);
  // The first visible focusable control, falling back to the dialog itself.
  const initialFocus =
    typeof dialog.querySelectorAll === "function"
      ? Array.from(dialog.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR)).find(
          isVisibleFocusable,
        )
      : dialog.querySelector<HTMLElement>(FOCUSABLE_SELECTOR);
  (initialFocus ?? dialog).focus?.();
  return close;
}

/* ---------------------------------------------------------------- toasts -- */

const toastHost = signal<HTMLElement | null>(null);

export function mountToasts(): HTMLElement {
  // Plain container: each toast owns its own role ("alert" or "status") so
  // live regions are never nested.
  const host = h("div", { class: "toasts" });
  toastHost.set(host);
  return host;
}

export function toast(message: string, tone: "ok" | "bad" | "plain" = "plain"): void {
  const host = toastHost();
  if (!host) return;
  // A refusal is read to the end, so a long one stays longer.
  let remaining = tone === "bad" ? Math.max(4_000, message.length * 70) : 4_000;
  let startedAt = Date.now();
  let timer: ReturnType<typeof setTimeout> | null = null;
  let pausedByPointer = false;
  let pausedByFocus = false;
  let dismissed = false;

  const dismiss = (): void => {
    if (dismissed) return;
    dismissed = true;
    if (timer !== null) {
      clearTimeout(timer);
      timer = null;
    }
    node.remove();
  };

  const pause = (): void => {
    if (dismissed || timer === null) return;
    clearTimeout(timer);
    timer = null;
    remaining = Math.max(1_500, remaining - (Date.now() - startedAt));
  };

  const schedule = (): void => {
    if (dismissed || timer !== null || pausedByPointer || pausedByFocus) return;
    startedAt = Date.now();
    timer = setTimeout(dismiss, remaining);
  };

  const dismissButton = h(
    "button",
    {
      class: "toast__dismiss",
      type: "button",
      "aria-label": tr("通知を閉じる", "Dismiss notification"),
      onClick: dismiss,
    },
    icon(ICON.close, 14),
  );

  const node = h(
    "div",
    {
      class: tone === "plain" ? "toast" : `toast toast--${tone}`,
      role: tone === "bad" ? "alert" : "status",
      onPointerenter: () => {
        pausedByPointer = true;
        pause();
      },
      onPointerleave: () => {
        pausedByPointer = false;
        schedule();
      },
      onFocusin: () => {
        pausedByFocus = true;
        pause();
      },
      onFocusout: (event: FocusEvent) => {
        const next = event.relatedTarget as Node | null;
        if (next && typeof node.contains === "function" && node.contains(next)) return;
        pausedByFocus = false;
        schedule();
      },
    },
    tone === "bad" ? icon(ICON.alert, 15) : tone === "ok" ? icon(ICON.check, 15) : null,
    h("span", { class: "toast__text" }, message),
    dismissButton,
  );
  host.append(node);
  schedule();
}

/* ------------------------------------------------------------- formatting -- */

/** Minor units are the ledger's truth; a person reads currency. */
export function money(minor: number, currency = "USD"): string {
  return new Intl.NumberFormat(consoleLocale() === "ja" ? "ja-JP" : "en-US", {
    style: "currency",
    currency,
    minimumFractionDigits: 2,
  }).format(minor / 100);
}

export function when(iso: string): string {
  const at = new Date(iso);
  if (Number.isNaN(at.getTime())) return iso;
  return at.toLocaleString(consoleLocale() === "ja" ? "ja-JP" : "en-US", {
    year: "numeric",
    month: "short",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  });
}

/** "3 minutes ago", for the columns where recency is the point. */
export function ago(iso: string): string {
  const at = new Date(iso).getTime();
  if (Number.isNaN(at)) return iso;
  const seconds = Math.round((at - Date.now()) / 1_000);
  const steps: readonly [Intl.RelativeTimeFormatUnit, number][] = [
    ["second", 60],
    ["minute", 60],
    ["hour", 24],
    ["day", 7],
    ["week", 4.35],
    ["month", 12],
    ["year", Number.POSITIVE_INFINITY],
  ];
  let value = seconds;
  for (const [unit, size] of steps) {
    if (Math.abs(value) < size) {
      return new Intl.RelativeTimeFormat(consoleLocale() === "ja" ? "ja-JP" : "en-US", {
        numeric: "auto",
      }).format(Math.round(value), unit);
    }
    value /= size;
  }
  return when(iso);
}

export function shortDigest(digest: string): string {
  const [algorithm, hex] = digest.split(":");
  return hex ? `${algorithm}:${hex.slice(0, 12)}…` : digest;
}
