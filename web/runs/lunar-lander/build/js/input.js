import { ROTATION_STEP, THRUST_STEP, MAX_THRUST } from './constants.js';

/**
 * Handle keyboard input. Mutates state directly (since called from event handlers).
 * Returns true if state changed.
 */
export function handleKeyDown(state, key) {
  let changed = false;
  switch (key) {
    case 'ArrowLeft':
      if (state.crashState !== 'crashLanded') {
        state.angle -= ROTATION_STEP;
        state._playSideThrust = true; // trigger side thrust sound/animation
        changed = true;
      }
      break;
    case 'ArrowRight':
      if (state.crashState !== 'crashLanded') {
        state.angle += ROTATION_STEP;
        state._playSideThrust = true;
        changed = true;
      }
      break;
    case 'ArrowUp':
      state.thrust = Math.min(state.thrust + THRUST_STEP, MAX_THRUST);
      changed = true;
      break;
    case 'ArrowDown':
      state.thrust = Math.max(state.thrust - THRUST_STEP, 0);
      changed = true;
      break;
    case ' ':
      // Spacebar toggles thrust between 0 and max
      state.thrust = state.thrust > 0 ? 0 : MAX_THRUST;
      changed = true;
      break;
    case 'p':
    case 'P':
      togglePause(state);
      changed = true;
      break;
    case 'r':
    case 'R':
      resetSimulation(state);
      changed = true;
      break;
  }
  return changed;
}

export function togglePause(state) {
  state.motionPaused = !state.motionPaused;
  if (state.motionPaused) {
    state._stopAllSounds = true;
    state._showPausedSign = true;
  } else {
    state._hidePausedSign = true;
    // sounds will be resumed by main loop if soundOn
  }
}

export function resetSimulation(state) {
  // We'll reinitialize by creating a new state and copying properties
  // But we need to preserve some UI state? Spec says reset reinitializes lander position, score, clears landing marks, resets view magnification.
  // We'll create a fresh state and keep only UI preferences (arrowsShown, soundOn?).
  const newState = createInitialState();
  // Preserve UI preferences
  newState.arrowsShown = state.arrowsShown;
  // soundOn is global, not in state
  // Copy over to current state object
  Object.assign(state, newState);
  state._resetView = true;
  state._clearLandingMarks = true;
  state._stopAllSounds = true;
}

import { createInitialState } from './state.js';

export function handleUIToggle(state, control, checked) {
  let changed = false;
  switch (control) {
    case 'sound':
      state._soundOn = checked;
      if (!checked) {
        state._stopAllSounds = true;
      }
      changed = true;
      break;
    case 'vectors':
      state.arrowsShown = checked;
      changed = true;
      break;
  }
  return changed;
}

export function handleHelpButton(state) {
  if (state._helpVisible) {
    state._helpVisible = false;
    state.motionPaused = false;
    state._hidePausedSign = true;
  } else {
    state._helpVisible = true;
    state.motionPaused = true;
    state._showPausedSign = true;
    state._stopAllSounds = true;
  }
  return true;
}

export function handleStartButton(state) {
  state._introVisible = false;
  state.inMotion = true;
  state.motionPaused = false;
  return true;
}

export function handleResetButton(state) {
  resetSimulation(state);
  return true;
}
