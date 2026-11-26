// The app's own choice sheet and text prompt as promises, on iOS and Android alike (they replace
// ActionSheetIOS and Alert.prompt, which exist only on iOS), with the look of our ActionSheet and
// dialogs. Drawn by a <DialogHost /> (src/components/dialog-host.tsx): one inside every screen of
// the root Stack (the focused one answers) and one at the root as a fallback. On iOS an RN Modal
// opens only from the screen on top: from the root it would silently fail while a modal screen
// (Pagine, Modifica, Nuovo documento…) is presented.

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

type Presenter = (request: DialogRequest) => void;
let presenters: Presenter[] = []; // the last one registered draws the requests

// Called by a <DialogHost /> while it can draw (its screen focused); returns the unregister.
// The root fallback goes under all the others.
export function registerDialogPresenter(presenter: Presenter, fallback = false): () => void {
  presenters = fallback ? [presenter, ...presenters] : [...presenters, presenter];
  return () => {
    presenters = presenters.filter((p) => p !== presenter);
  };
}

function show(request: DialogRequest): boolean {
  const presenter = presenters[presenters.length - 1];
  if (!presenter) return false;
  presenter(request);
  return true;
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
    if (!show({ kind: 'choose', title, options, extra, resolve: once(resolve) })) resolve(null);
  });
}

// The text typed and confirmed (trimmed by the caller if needed), or null if cancelled
export function promptText(title: string, extra: PromptOptions = {}): Promise<string | null> {
  return new Promise((resolve) => {
    if (!show({ kind: 'prompt', title, extra, resolve: once(resolve) })) resolve(null);
  });
}
