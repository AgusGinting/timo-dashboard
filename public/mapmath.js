// Map scale shared by the browser (<script src="/mapmath.js">) and the server (import for its side effect).
// The robot app uses the same formulas (MapMathTest); see D:\timo\re\navboard-protocol.md §6.4.
// origin = world position (meters) of the image's bottom-left corner, x right, y up, row 0 drawn at the top, no origin yaw.
globalThis.MapMath = {
  /** World meters → image pixels. */
  mapToPixel: (map, x, y) => ({ px: (x - map.origin.x) / map.resolution, py: map.height - (y - map.origin.y) / map.resolution }),
  /** Image pixels → world meters (exact inverse of mapToPixel). */
  pixelToMap: (map, px, py) => ({ x: map.origin.x + px * map.resolution, y: map.origin.y + (map.height - py) * map.resolution }),
  /**
   * A pointer position (clientX/Y, CSS pixels) → image pixels, given the image's on-screen box (getBoundingClientRect).
   * Client coordinates and the box are both CSS pixels, so zoom and devicePixelRatio cancel out; only the displayed scale matters.
   */
  clientToImage: (map, rect, clientX, clientY) => ({
    px: ((clientX - rect.left) * map.width) / rect.width,
    py: ((clientY - rect.top) * map.height) / rect.height,
  }),
  inside: (map, { px, py }) => px >= 0 && py >= 0 && px <= map.width && py <= map.height,
};
