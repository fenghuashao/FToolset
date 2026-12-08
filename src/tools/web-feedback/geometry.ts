export interface Point {
  readonly x: number;
  readonly y: number;
}

export interface Rect extends Point {
  readonly width: number;
  readonly height: number;
}

export function pointInCrop(
  client: Point,
  bounds: Pick<DOMRectReadOnly, 'left' | 'top' | 'width' | 'height'>,
  crop: Rect,
): Point | null {
  if (bounds.width <= 0 || bounds.height <= 0) return null;
  const xRatio = Math.max(0, Math.min(1, (client.x - bounds.left) / bounds.width));
  const yRatio = Math.max(0, Math.min(1, (client.y - bounds.top) / bounds.height));
  return {
    x: crop.x + xRatio * crop.width,
    y: crop.y + yRatio * crop.height,
  };
}

export function rectFromPoints(start: Point, end: Point): Rect | null {
  if (start.x === end.x || start.y === end.y) return null;
  const x = Math.floor(Math.min(start.x, end.x));
  const y = Math.floor(Math.min(start.y, end.y));
  return {
    x,
    y,
    width: Math.ceil(Math.max(start.x, end.x)) - x,
    height: Math.ceil(Math.max(start.y, end.y)) - y,
  };
}
