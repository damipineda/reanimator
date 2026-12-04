import { INITIAL_X, INITIAL_Y, INITIAL_FUEL, EMPTY_MASS, MAX_THRUST, GRAVITY, ROTATION_STEP, THRUST_STEP, PIX_PER_METER, STAGE_WIDTH, STAGE_HEIGHT } from './constants.js';

export function createInitialState() {
  return {
    // Physics state
    position: { x: INITIAL_X, y: INITIAL_Y },
    velocity: { x: 0, y: 0 },
    acceleration: { x: 0, y: 0 },
    angle: 0, // radians, 0 = upright
    thrust: 0, // N
    remainingFuel: INITIAL_FUEL,
    currentMass: EMPTY_MASS + INITIAL_FUEL,
    // Landing state
    crashState: 'inFlight', // 'inFlight', 'softLanded', 'hardLanded', 'crashLanded'
    landingSpeed: undefined,
    boulderCrash: false,
    // Simulation control
    inMotion: false, // physics running
    motionPaused: false,
    // UI state
    arrowsShown: false,
    // Score
    score: 0,
    nbrSoftLandings: 0,
    nbrHardLandings: 0,
    nbrLandings: 0,
    // View
    mag: 1, // magnification factor
    Nmag: 0, // magnification level index (0 => 1x)
    view_x: 0, // view horizontal offset (pixels)
    // Sound flags (for one-time alarms)
    fuelLowAlarmPlayed: false,
    fuelOutAlarmPlayed: false,
    // Landing spots landed on (to avoid double scoring)
    landedSpots: new Set(),
    // For camera tracking
    stageWidth: STAGE_WIDTH,
    stageHeight: STAGE_HEIGHT,
    pixPerMeter: PIX_PER_METER
  };
}
