// The app's own choice sheet and text prompt as promises, on iOS and Android alike (they replace
// ActionSheetIOS and Alert.prompt, which exist only on iOS). Drawn by <DialogHost /> at the root
// of the app (src/components/dialog-host.tsx), with the look of our ActionSheet and dialogs.

export type ChooseOptions = {
  destructive?: number; // index of the red option (e.g. "Rimuovi foto")
  selected?: number; // index of the current choice (a checkmark)
};

export type PromptOptions = {
  message?: string; // under the title ("Per esempio: Luce, Bollo, Dentista")
  value?: string; // the text already in the field
  confirmLabel?: string; // "OK" by default
};

export type DialogRequest =
  | { kind: 'choose'; title: string; options: string[]; extra: ChooseOptions; resolve: (index: number | null) => void }
  | { kind: 'prompt'; title: string; extra: PromptOptions; resolve: (value: string | null) => void };

let show: ((request: DialogRequest) => void) | null = null;

// Called by <DialogHost /> when it mounts (null when it unmounts)
export function setDialogPresenter(presenter: ((request: DialogRequest) => void) | null): void {
  show = presenter;
}

// A promise resolver that keeps only its first value
function once<T>(resolve: (value: T) => void): (value: T) => void {
  let done = false;
  return (value) => {
    if (done) return;
    done = true;
    resolve(value);
  };
}

// The index of the chosen option, or null if cancelled. "Annulla" is added at the end automatically.
export function chooseAction(title: string, options: string[], extra: ChooseOptions = {}): Promise<number | null> {
  return new Promise((resolve) => {
    if (!show) return resolve(null);
    show({ kind: 'choose', title, options, extra, resolve: once(resolve) });
  });
}

// The text typed and confirmed (trimmed by the caller if needed), or null if cancelled
export function promptText(title: string, extra: PromptOptions = {}): Promise<string | null> {
  return new Promise((resolve) => {
    if (!show) return resolve(null);
    show({ kind: 'prompt', title, extra, resolve: once(resolve) });
  });
}
