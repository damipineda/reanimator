// Constants from BehaviorSpec and decompiled ActionScript
export const GRAVITY = 1.6; // m/s^2
export const MAX_THRUST = 45000; // N
export const SPECIFIC_IMPULSE = 3050; // s
export const EMPTY_MASS = 6839; // kg
export const INITIAL_FUEL = 1000; // kg (assumption: not specified, but typical)
export const INITIAL_X = 45; // m
export const INITIAL_Y = 50; // m
export const ROTATION_STEP = Math.PI / 60; // 3 degrees in radians
export const THRUST_STEP = 0.05 * MAX_THRUST; // 5% of max thrust
export const PIX_PER_METER = 7; // pixels per meter
export const SOFT_LANDING_SPEED = 2; // m/s
export const SOFT_LANDING_ANGLE = 0.2; // rad (~11.5 deg)
export const HARD_LANDING_SPEED = 6; // m/s
export const HARD_LANDING_ANGLE = 0.2; // rad
export const CRASH_SPEED_THRESHOLD = 12; // m/s for crew killed vs legs damaged
export const PHYSICS_INTERVAL_MS = 40; // 25 Hz
export const STAGE_WIDTH = 800; // px (assumption)
export const STAGE_HEIGHT = 600; // px (assumption)
export const LANDER_WIDTH = 4; // m (assumption for collision)
export const LANDER_HEIGHT = 3; // m (assumption)
// Landing spots: array of {x: number, y: number, width: number, height: number, score: number, index: number}
// We assume 15 spots with scores from spotScore_arr (index 1-15). Positions are guesses.
export const LANDING_SPOTS = [
  { x: 50, y: 0, width: 10, height: 1, score: 30, index: 1 },
  { x: 120, y: 0, width: 10, height: 1, score: 10, index: 2 },
  { x: 190, y: 0, width: 10, height: 1, score: 10, index: 3 },
  { x: 260, y: 0, width: 10, height: 1, score: 5, index: 4 },
  { x: 330, y: 0, width: 10, height: 1, score: 10, index: 5 },
  { x: 400, y: 0, width: 10, height: 1, score: 10, index: 6 },
  { x: 470, y: 0, width: 10, height: 1, score: 5, index: 7 },
  { x: 540, y: 0, width: 10, height: 1, score: 10, index: 8 },
  { x: 610, y: 0, width: 10, height: 1, score: 10, index: 9 },
  { x: 680, y: 0, width: 10, height: 1, score: 5, index: 10 },
  { x: 750, y: 0, width: 10, height: 1, score: 10, index: 11 },
  { x: 820, y: 0, width: 10, height: 1, score: 5, index: 12 },
  { x: 890, y: 0, width: 10, height: 1, score: 10, index: 13 },
  { x: 960, y: 0, width: 10, height: 1, score: 50, index: 14 },
  { x: 1030, y: 0, width: 10, height: 1, score: 30, index: 15 }
];
// Boulders: array of {x: number, y: number, radius: number}
export const BOULDERS = [
  { x: 200, y: 10, radius: 5 },
  { x: 500, y: 15, radius: 7 },
  { x: 800, y: 5, radius: 4 }
];
// Magnification levels: Nmag from -2 to 1, each step 3x
export const MAG_LEVELS = [1/9, 1/3, 1, 3]; // index = Nmag + 2
