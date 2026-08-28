function fireAt(el: HTMLElement, type: string, init: MouseEventInit): void {
  const view = el.ownerDocument.defaultView;
  const PointerEventCtor = (view as unknown as { PointerEvent?: typeof PointerEvent } | null)
    ?.PointerEvent;
  const isPointer = type.startsWith('pointer');

  const make = (withView: boolean): Event => {
    const full = withView && view ? { ...init, view } : init;
    return isPointer && PointerEventCtor
      ? new PointerEventCtor(type, full as PointerEventInit)
      : new MouseEvent(type, full);
  };

  let event: Event;
  try {
    event = make(true);
  } catch {
    try {
      event = make(false);
    } catch {
      return;
    }
  }
  el.dispatchEvent(event);
}

/** Keeps the player controls awake while a countdown is active. */
export function keepControlsAwake(el: HTMLElement): void {
  const rect = el.getBoundingClientRect();
  const init: MouseEventInit = {
    bubbles: true,
    cancelable: true,
    composed: true,
    clientX: rect.left + rect.width / 2,
    clientY: rect.top + rect.height / 2,
  };

  fireAt(el, 'pointermove', init);
  fireAt(el, 'mousemove', init);
}

/** Dispatches the pointer and mouse sequence expected by the player. */
export function pressElement(el: HTMLElement): void {
  const rect = el.getBoundingClientRect();
  const clientX = rect.left + rect.width / 2;
  const clientY = rect.top + rect.height / 2;

  const base: MouseEventInit = {
    bubbles: true,
    cancelable: true,
    composed: true,
    clientX,
    clientY,
    screenX: clientX,
    screenY: clientY,
    button: 0,
    buttons: 1,
  };

  const fire = (type: string, init: MouseEventInit) => fireAt(el, type, init);

  const pointerInit: MouseEventInit = {
    ...base,
    ...({ pointerId: 1, pointerType: 'mouse', isPrimary: true } as MouseEventInit),
  };
  const released: MouseEventInit = { ...base, buttons: 0 };

  try {
    el.focus?.({ preventScroll: true });
  } catch {
    // Focus is optional.
  }

  fire('pointerover', pointerInit);
  fire('pointerenter', pointerInit);
  fire('pointerdown', pointerInit);
  fire('mousedown', base);
  fire('pointerup', { ...pointerInit, buttons: 0 });
  fire('mouseup', released);
  fire('click', { ...released, detail: 1 });

}
