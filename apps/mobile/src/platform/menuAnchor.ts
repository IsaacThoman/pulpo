import type { MenuAnchor } from './MaterialUI.types';

type PressPoint = { pageX?: number; pageY?: number };
type MeasurableView = { measureInWindow: (callback: (x: number, y: number, width: number, height: number) => void) => void };

/**
 * Where a menu opened by a button press should appear: at the touch or click, or, for a press with
 * no pointer (a TalkBack double tap, or Enter on a hardware keyboard), below the button's start
 * edge, where a Material dropdown opens from its button.
 */
export function pressMenuAnchor(point: PressPoint, button: MeasurableView | null, open: (anchor?: MenuAnchor) => void) {
  const { pageX, pageY } = point;
  if (typeof pageX === 'number' && typeof pageY === 'number' && Number.isFinite(pageX) && Number.isFinite(pageY)) {
    open({ x: pageX, y: pageY });
    return;
  }
  if (!button) {
    open();
    return;
  }
  button.measureInWindow((x, y, _width, height) => open({ x, y: y + height }));
}
