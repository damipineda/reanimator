/**
 * Clip (movie clip instance) representation.
 * BehaviorSpec notes: "The on-stage position, size, and visual appearance of the clip
 * (PlaceObject2_2_1) are unknown."
 * 
 * This module provides a clearly-labeled placeholder visual and hit-test area.
 * ASSUMPTION recorded in assumptions block: clip visual, position, size.
 */

import { clipLabel } from './strings.js';

/**
 * Default placeholder clip geometry.
 * These values are NOT from the BehaviorSpec; they are assumptions.
 */
export const DEFAULT_CLIP = {
  x: 100,
  y: 100,
  width: 120,
  height: 80,
  color: '#6699cc',
  borderColor: '#336699',
  label: clipLabel
};

/**
 * Hit test: returns true if point (x,y) is inside clip bounds.
 */
export function hitTest(clip, x, y) {
  return (
    x >= clip.x &&
    x <= clip.x + clip.width &&
    y >= clip.y &&
    y <= clip.y + clip.height
  );
}

/**
 * Draw the clip placeholder on a CanvasRenderingContext2D.
 */
export function drawClip(ctx, clip) {
  ctx.save();
  // Background
  ctx.fillStyle = clip.color;
  ctx.fillRect(clip.x, clip.y, clip.width, clip.height);
  // Border
  ctx.strokeStyle = clip.borderColor;
  ctx.lineWidth = 2;
  ctx.strokeRect(clip.x, clip.y, clip.width, clip.height);
  // Label
  ctx.fillStyle = '#000';
  ctx.font = '12px sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(
    clip.label,
    clip.x + clip.width / 2,
    clip.y + clip.height / 2
  );
  // "UNKNOWN" watermark
  ctx.fillStyle = 'rgba(255,0,0,0.3)';
  ctx.font = 'bold 10px sans-serif';
  ctx.fillText(
    'POSITION/SIZE UNKNOWN',
    clip.x + clip.width / 2,
    clip.y + clip.height + 14
  );
  ctx.restore();
}
