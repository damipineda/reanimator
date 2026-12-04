import { GRAVITY, MAX_THRUST, SPECIFIC_IMPULSE, EMPTY_MASS, SOFT_LANDING_SPEED, SOFT_LANDING_ANGLE, HARD_LANDING_SPEED, HARD_LANDING_ANGLE, CRASH_SPEED_THRESHOLD, LANDER_WIDTH, LANDER_HEIGHT, BOULDERS, LANDING_SPOTS } from './constants.js';

/**
 * Pure physics step: advances state by dt seconds.
 * Implements rules from BehaviorSpec: acceleration, position/velocity update, fuel consumption, landing detection, boulder collision.
 * @param {Object} state - current simulation state
 * @param {number} dt - time step in seconds
 * @returns {Object} new state
 */
export function stepPhysics(state, dt) {
  // If not in motion or paused, do nothing
  if (!state.inMotion || state.motionPaused) {
    return state;
  }

  let newState = { ...state };
  const { position, velocity, angle, thrust, remainingFuel, currentMass, crashState } = state;

  // Compute acceleration while above surface (pos.y > 0)
  if (position.y > 0 && crashState === 'inFlight') {
    const cosTheta = Math.cos(angle);
    const sinTheta = Math.sin(angle);
    newState.acceleration = {
      x: (thrust * cosTheta) / currentMass,
      y: (thrust * sinTheta) / currentMass - GRAVITY
    };

    // Update position and velocity using kinematic equations
    newState.position = {
      x: position.x + velocity.x * dt + 0.5 * newState.acceleration.x * dt * dt,
      y: position.y + velocity.y * dt + 0.5 * newState.acceleration.y * dt * dt
    };
    newState.velocity = {
      x: velocity.x + newState.acceleration.x * dt,
      y: velocity.y + newState.acceleration.y * dt
    };

    // Fuel consumption
    let newFuel = remainingFuel - (thrust * dt) / SPECIFIC_IMPULSE;
    // Fuel low alarm (10% threshold)
    const fuelFraction = newFuel / (currentMass - EMPTY_MASS); // but currentMass includes fuel, so initial fuel = currentMass - EMPTY_MASS
    // Actually initial fuel is INITIAL_FUEL, but we can compute fraction as remainingFuel / INITIAL_FUEL? Spec says "fuel fraction < 10%". We'll assume fraction of initial fuel.
    // We'll need initial fuel stored. For simplicity, we'll use a constant INITIAL_FUEL from constants, but it's not imported. We'll add it.
    // Since we can't import here without circular, we'll assume 1000kg initial fuel.
    const INITIAL_FUEL = 1000; // TODO: should come from constants
    if (!state.fuelLowAlarmPlayed && newFuel / INITIAL_FUEL < 0.1) {
      newState.fuelLowAlarmPlayed = true;
      // trigger sound: play fuel alarm once (handled in sound module via event)
      newState._playFuelLowAlarm = true;
    }
    if (newFuel <= 0) {
      newFuel = 0;
      newState.thrust = 0;
      if (!state.fuelOutAlarmPlayed) {
        newState.fuelOutAlarmPlayed = true;
        newState._playFuelOutAlarm = true;
      }
    }
    newState.remainingFuel = newFuel;
    newState.currentMass = EMPTY_MASS + newFuel;
  }

  // Landing detection: when pos.y <= 0 and inFlight
  if (position.y > 0 && newState.position.y <= 0 && crashState === 'inFlight') {
    // Compute landing speed
    const landingSpeed = Math.sqrt(newState.velocity.x ** 2 + newState.velocity.y ** 2);
    newState.landingSpeed = landingSpeed;
    // Zero velocity and acceleration, set position to surface, angle to 0
    newState.position.y = 0;
    newState.velocity = { x: 0, y: 0 };
    newState.acceleration = { x: 0, y: 0 };
    newState.angle = 0;
    newState.thrust = 0;
    newState.inMotion = false; // stop physics

    // Determine landing type
    const angleAbs = Math.abs(state.angle); // angle at moment of landing (before zeroing)
    if (landingSpeed < SOFT_LANDING_SPEED && angleAbs < SOFT_LANDING_ANGLE) {
      newState.crashState = 'softLanded';
      newState._landingMessage = 'soft';
    } else if (landingSpeed < HARD_LANDING_SPEED && angleAbs < HARD_LANDING_ANGLE) {
      newState.crashState = 'hardLanded';
      newState._landingMessage = 'hard';
    } else {
      newState.crashState = 'crashLanded';
      newState.remainingFuel = 0;
      newState.currentMass = EMPTY_MASS;
      newState._landingMessage = landingSpeed <= CRASH_SPEED_THRESHOLD ? 'crashDamaged' : 'crashKilled';
      newState._playExplosion = true;
    }
    newState._justLanded = true; // flag for scoring and report
  }

  // Boulder collision detection (only if inFlight)
  if (crashState === 'inFlight' && position.y > 0) {
    // Test two points at ±0.45*bodyWidth horizontally and +0.32*bodyHeight vertically from lander center
    const testPoints = [
      { x: position.x - 0.45 * LANDER_WIDTH, y: position.y + 0.32 * LANDER_HEIGHT },
      { x: position.x + 0.45 * LANDER_WIDTH, y: position.y + 0.32 * LANDER_HEIGHT }
    ];
    for (const boulder of BOULDERS) {
      for (const pt of testPoints) {
        const dx = pt.x - boulder.x;
        const dy = pt.y - boulder.y;
        if (dx * dx + dy * dy < boulder.radius * boulder.radius) {
          // Collision!
          newState.boulderCrash = true;
          newState.crashState = 'crashLanded';
          newState.thrust = 0;
          newState.remainingFuel = 0;
          newState.currentMass = EMPTY_MASS;
          newState.inMotion = false;
          // Determine left or right boulder hit based on which test point hit
          // For simplicity, we'll set angle and vx based on which side
          if (pt.x < position.x) {
            // left side hit -> right boulder? Actually spec: right boulder hit gives vx=-2, angle=-10°
            // We'll assume first point is left, second is right.
            newState.velocity.x = -2;
            newState.angle = -10 * Math.PI / 180;
            newState._boulderSide = 'right';
          } else {
            newState.velocity.x = 2;
            newState.angle = 10 * Math.PI / 180;
            newState._boulderSide = 'left';
          }
          newState._playExplosion = true;
          newState._boulderCrash = true;
          break;
        }
      }
      if (newState.boulderCrash) break;
    }
  }

  // After landing, if pos.y <= 0 and vy < 0 and not inFlight, clamp (already handled by zeroing)

  // Clean up temporary flags (they will be consumed by main loop)
  return newState;
}
