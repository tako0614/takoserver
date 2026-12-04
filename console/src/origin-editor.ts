import { tr } from "./i18n.ts";
import { normalizeApiOrigin, refreshSharedAuthAvailability, setApiOrigin } from "./state.ts";
import { toast } from "./ui.ts";

function invalidOriginMessage(): string {
  return tr(
    "有効なHTTP(S)オリジンを入力してください（例: https://api.example.com）",
    "Enter a valid HTTP(S) origin (for example, https://api.example.com)",
  );
}

export function createApiOriginEditor({
  readInput,
  clearError,
  showInvalid,
  reloadProviders,
}: {
  readonly readInput: () => HTMLInputElement;
  readonly clearError: () => void;
  readonly showInvalid: (message: () => string) => void;
  readonly reloadProviders?: () => void;
}) {
  function save(): void {
    const input = readInput();
    const normalized = normalizeApiOrigin(input.value);
    if (!normalized) {
      showInvalid(invalidOriginMessage);
      return;
    }
    clearError();
    input.value = normalized;
    setApiOrigin(normalized);
    void refreshSharedAuthAvailability(true);
    reloadProviders?.();
    toast(tr("接続先を更新しました", "Endpoint updated"), "ok");
  }

  return {
    save,
    onInput() {
      if (normalizeApiOrigin(readInput().value)) clearError();
    },
    onKeydown(event: KeyboardEvent) {
      if (event.key === "Enter" && !event.isComposing && event.keyCode !== 229) {
        event.preventDefault();
        save();
      }
    },
  };
}
