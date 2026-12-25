/**
 * Puts text on the clipboard. Some WebViews refuse the clipboard API, also inside the Android app.
 * Copying the selection of a text field works there, so that is tried next. Throws a sentence for the user if neither does.
 */
export async function copyText(text: string): Promise<void> {
  try {
    await navigator.clipboard.writeText(text);
    return;
  } catch {
    // The older way follows.
  }
  const before = document.activeElement as HTMLElement | null;
  const field = document.createElement('textarea');
  field.value = text;
  field.readOnly = true;
  // No keyboard for a field nobody types in, and no zoom or scroll towards it.
  field.inputMode = 'none';
  field.style.cssText = 'position:fixed;top:0;left:0;width:1px;height:1px;opacity:0;font-size:16px';
  document.body.append(field);
  field.focus({ preventScroll: true });
  field.setSelectionRange(0, text.length);
  let done = false;
  try {
    done = document.execCommand('copy');
  } catch {
    done = false;
  }
  field.remove();
  before?.focus({ preventScroll: true });
  if (!done) throw new Error('Copying is blocked on this device. Select the text on the page and copy it there.');
}
