/**
 * The hidden file inputs of the paperclip (owned by features/media/Attach) register themselves here so that `/file`, `/transfer` and the menu rows
 * open the system chooser the same way: `.click()` called synchronously inside the user's key press or tap (iOS needs that).
 */
export type PickKind = 'photo' | 'file' | 'xfer';

const inputs: Partial<Record<PickKind, HTMLInputElement | null>> = {};

export function setPicker(kind: PickKind, el: HTMLInputElement | null): void {
  if (el) inputs[kind] = el;
  else delete inputs[kind];
}

export function pickFiles(kind: PickKind): void {
  inputs[kind]?.click();
}
