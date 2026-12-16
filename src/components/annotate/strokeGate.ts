// Whether a stroke is open on the annotation canvas.
//
// A stroke takes its label when it ENDS (drawend reads the active label), so
// switching label in the middle of one files the whole stroke under the new
// label. With chips that took a pointer trip; with keys 1-8 it is one press
// under the cursor. The key handler asks this gate and ignores the press
// while a stroke is open.
//
// One module-level flag, because there is one annotation canvas per page and
// the drawing hook and the key handler live in different components.

let open = false;

export const strokeGate = {
  get open(): boolean {
    return open;
  },
  begin(): void {
    open = true;
  },
  end(): void {
    open = false;
  },
};

/** Keep the gate in step with an OpenLayers Draw interaction. */
export function trackDraw(draw: { on: (type: any, listener: () => void) => unknown }): void {
  draw.on('drawstart', strokeGate.begin);
  draw.on('drawend', strokeGate.end);
  draw.on('drawabort', strokeGate.end);
}
