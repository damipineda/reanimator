import { PIX_PER_METER, STAGE_WIDTH, STAGE_HEIGHT, LANDING_SPOTS, BOULDERS, MAG_LEVELS } from './constants.js';

/**
 * Render the simulation state to canvas.
 * @param {CanvasRenderingContext2D} ctx
 * @param {Object} state
 * @param {Object} strings - localized strings
 */
export function render(ctx, state, strings) {
  const { position, velocity, angle, thrust, remainingFuel, currentMass, crashState, arrowsShown, score, mag, Nmag, view_x, stageWidth, stageHeight, pixPerMeter } = state;

  // Clear canvas
  ctx.clearRect(0, 0, stageWidth, stageHeight);

  // Calculate view transformation
  // Magnification: mag = MAG_LEVELS[Nmag+2]
  const magFactor = MAG_LEVELS[Nmag + 2] || 1;
  // Camera horizontal tracking: keep lander between 10% and 90% of stage width
  const landerScreenX = position.x * pixPerMeter * magFactor + view_x;
  // We'll adjust view_x in updateGame (not here). For rendering, we use current view_x.

  // Draw terrain (simple line at y=0)
  const groundY = stageHeight - 0 * pixPerMeter * magFactor; // surface at y=0 meters
  ctx.strokeStyle = '#888';
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.moveTo(0, groundY);
  ctx.lineTo(stageWidth, groundY);
  ctx.stroke();

  // Draw landing spots
  ctx.fillStyle = '#0f0';
  for (const spot of LANDING_SPOTS) {
    const x = spot.x * pixPerMeter * magFactor + view_x;
    const y = groundY;
    const w = spot.width * pixPerMeter * magFactor;
    ctx.fillRect(x, y - 2, w, 4);
  }

  // Draw boulders
  ctx.fillStyle = '#666';
  for (const b of BOULDERS) {
    const x = b.x * pixPerMeter * magFactor + view_x;
    const y = stageHeight - b.y * pixPerMeter * magFactor;
    const r = b.radius * pixPerMeter * magFactor;
    ctx.beginPath();
    ctx.arc(x, y, r, 0, Math.PI * 2);
    ctx.fill();
  }

  // Draw lander
  const landerX = position.x * pixPerMeter * magFactor + view_x;
  const landerY = stageHeight - position.y * pixPerMeter * magFactor;
  ctx.save();
  ctx.translate(landerX, landerY);
  ctx.rotate(-angle); // angle 0 = upright, canvas rotation is clockwise

  // Lander body (simple triangle)
  ctx.fillStyle = '#fff';
  ctx.beginPath();
  ctx.moveTo(0, -15 * magFactor);
  ctx.lineTo(-10 * magFactor, 10 * magFactor);
  ctx.lineTo(10 * magFactor, 10 * magFactor);
  ctx.closePath();
  ctx.fill();

  // Thrust flame
  if (thrust > 0) {
    const thrustRatio = thrust / 45000; // MAX_THRUST
    const flameHeight = 20 * thrustRatio * magFactor;
    ctx.fillStyle = `rgba(255, ${Math.floor(100 + 155 * thrustRatio)}, 0, ${0.5 + 0.5 * thrustRatio})`;
    ctx.beginPath();
    ctx.moveTo(-5 * magFactor, 10 * magFactor);
    ctx.lineTo(0, 10 * magFactor + flameHeight);
    ctx.lineTo(5 * magFactor, 10 * magFactor);
    ctx.closePath();
    ctx.fill();
  }

  ctx.restore();

  // Draw velocity and acceleration vectors if arrowsShown
  if (arrowsShown) {
    // Velocity vector (green)
    drawVector(ctx, landerX, landerY, velocity.x, velocity.y, '#0f0', magFactor, 'velocity');
    // Acceleration vector (red)
    drawVector(ctx, landerX, landerY, state.acceleration.x, state.acceleration.y, '#f00', magFactor, 'acceleration');
  }

  // Draw HUD gauges (overlay)
  drawHUD(ctx, state, strings);
}

function drawVector(ctx, x, y, vx, vy, color, magFactor, type) {
  const speed = Math.sqrt(vx * vx + vy * vy);
  if (speed < 0.01) return;
  const scale = 15 * speed * magFactor; // arrow width = 15 * speed magnitude
  const angle = Math.atan2(vy, vx); // direction of vector
  // Rotation in spec: rotation = -atan2(y,x) * radToDeg (for arrow movie clip)
  // We'll draw an arrow pointing in direction of vector.
  ctx.save();
  ctx.translate(x, y);
  ctx.rotate(-angle); // because canvas y is down? Actually atan2(vy, vx) gives angle from x-axis. We want arrow to point in direction of vector.
  // Draw arrow: a line with head
  ctx.strokeStyle = color;
  ctx.lineWidth = 2 * magFactor;
  ctx.beginPath();
  ctx.moveTo(0, 0);
  ctx.lineTo(scale, 0);
  ctx.stroke();
  // Arrow head
  ctx.fillStyle = color;
  ctx.beginPath();
  ctx.moveTo(scale, 0);
  ctx.lineTo(scale - 10 * magFactor, -5 * magFactor);
  ctx.lineTo(scale - 10 * magFactor, 5 * magFactor);
  ctx.closePath();
  ctx.fill();
  ctx.restore();
}

function drawHUD(ctx, state, strings) {
  const { position, velocity, thrust, remainingFuel, currentMass, angle, score, nbrSoftLandings, nbrHardLandings, nbrLandings } = state;
  const INITIAL_FUEL = 1000; // assumption

  ctx.font = '14px monospace';
  ctx.fillStyle = '#fff';
  ctx.textAlign = 'left';
  let y = 20;
  const x = 10;
  const lineHeight = 20;

  // Artificial horizon (small circle with line)
  const horizonX = x + 60;
  const horizonY = y + 60;
  ctx.save();
  ctx.translate(horizonX, horizonY);
  ctx.rotate(-angle);
  ctx.strokeStyle = '#fff';
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.arc(0, 0, 50, 0, Math.PI * 2);
  ctx.stroke();
  // Horizon line
  ctx.beginPath();
  ctx.moveTo(-50, 0);
  ctx.lineTo(50, 0);
  ctx.stroke();
  ctx.restore();
  ctx.fillText(strings.altitude || 'Altitude', x, y); y += lineHeight;
  ctx.fillText(`${Math.round(position.y)} m`, x, y); y += lineHeight;
  ctx.fillText(strings.range || 'Range', x, y); y += lineHeight;
  ctx.fillText(`${Math.round(position.x)} m`, x, y); y += lineHeight;
  ctx.fillText(`${strings.vX || 'vX'}: ${velocity.x.toFixed(1)}`, x, y); y += lineHeight;
  ctx.fillText(`${strings.vY || 'vY'}: ${velocity.y.toFixed(1)}`, x, y); y += lineHeight;
  ctx.fillText(`${strings.thrust || 'Thrust'}: ${Math.round(thrust)} N`, x, y); y += lineHeight;
  // Fuel gauge
  const fuelFraction = remainingFuel / INITIAL_FUEL;
  ctx.fillText(`${strings.fuel || 'Fuel'}: ${Math.round(fuelFraction * 100)}%`, x, y); y += lineHeight;
  // Draw fuel bar
  const barWidth = 100;
  const barHeight = 10;
  ctx.strokeStyle = '#fff';
  ctx.strokeRect(x, y, barWidth, barHeight);
  ctx.fillStyle = fuelFraction > 0.1 ? '#0f0' : '#f00';
  ctx.fillRect(x, y, barWidth * fuelFraction, barHeight);
  ctx.fillStyle = '#fff';
  ctx.fillText(strings.full || 'Full', x + barWidth + 5, y + barHeight - 2);
  y += lineHeight + 5;
  ctx.fillText(`${strings.score || 'Score'}: ${score}`, x, y); y += lineHeight;
  ctx.fillText(`${strings.softLandingsColon || 'Soft Landings:'} ${nbrSoftLandings}`, x, y); y += lineHeight;
  ctx.fillText(`${strings.hardLandingsColon || 'Hard Landings:'} ${nbrHardLandings}`, x, y); y += lineHeight;
  ctx.fillText(`${strings.nbrLandings || 'Landings:'} ${nbrLandings}`, x, y); y += lineHeight;
}
