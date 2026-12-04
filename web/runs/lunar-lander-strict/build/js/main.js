import { now } from './now.js';
import { createInitialState } from './state.js';
import { stepPhysics } from './physics.js';
import { render } from './render.js';
import { handleKeyDown, togglePause, resetSimulation, handleUIToggle, handleHelpButton, handleStartButton, handleResetButton } from './input.js';
import { sound } from './sound.js';
import { PHYSICS_INTERVAL_MS, STAGE_WIDTH, STAGE_HEIGHT, MAG_LEVELS, LANDING_SPOTS } from './constants.js';

// Global state
let state = createInitialState();
state._soundOn = true;
state._helpVisible = false;
state._introVisible = true;
state._pausedSignVisible = false;
state._landingReportVisible = false;
state._boulderCrashReportVisible = false;

// Canvas setup
const canvas = document.getElementById('canvas');
canvas.width = STAGE_WIDTH;
canvas.height = STAGE_HEIGHT;
const ctx = canvas.getContext('2d');

// UI elements
const soundCheckbox = document.getElementById('soundCheckbox');
const vectorsCheckbox = document.getElementById('vectorsCheckbox');
const helpButton = document.getElementById('helpButton');
const resetButton = document.getElementById('resetButton');
const startButton = document.getElementById('startButton');
const helpCloseButton = document.getElementById('helpCloseButton');
const pausedSign = document.getElementById('pausedSign');
const helpPlaque = document.getElementById('helpPlaque');
const introPlaque = document.getElementById('introPlaque');
const landingReport = document.getElementById('landingReport');
const boulderCrashReport = document.getElementById('boulderCrashReport');
const scoreReadout = document.getElementById('scoreReadout');

let strings = {};

// Load strings.json via fetch (since browsers enforce MIME type for module imports)
async function loadStrings() {
  try {
    const response = await fetch('../strings.json');
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    strings = await response.json();
  } catch (e) {
    console.error('Failed to load strings.json:', e);
    // Fallback minimal strings to avoid crashes
    strings = {
      altitude: 'Altitude', range: 'Range', vX: 'vX', vY: 'vY', thrust: 'Thrust',
      fuel: 'Fuel', full: 'Full', empty: 'Empty', sound: 'Sound', vectors: 'Vectors',
      score: 'Score', reset: 'Reset', help: 'Help', unpause: 'Unpause',
      label1: 'Lunar Lander', label2: 'Controls:', label3: 'Left/Right: Rotate',
      label4: 'Up/Down: Thrust', label5: 'Space: Max Thrust', label6: 'P: Pause',
      label7: 'R: Reset', start: 'Start', paused: 'Paused',
      softLandingsColon: 'Soft Landings:', hardLandingsColon: 'Hard Landings:',
      landingSpeedEq: 'Landing speed = ', softLanding: 'Soft Landing.',
      hardLanding: 'Hard Landing', crash1: 'Crash landing, legs damaged.',
      crash2: 'Crash landing, crew killed.', hitBoulder: 'Boulder collision!',
      help1: 'Welcome.', help2: 'Land softly.', help3: 'Watch fuel.',
      r: 'R', p: 'P', velVector: 'Velocity', accVector: 'Acceleration',
      longHelp: '', landingSpeed_str: 'Landing speed = ',
      softLanding_str: 'Soft Landing.', hardLanding_str: 'Hard Landing',
      crashDamaged_str: 'Crash landing, legs damaged.',
      crashKilled_str: 'Crash landing, crew killed.'
    };
  }
  initializeUI();
  setupEventListeners();
  startLoops();
}

function initializeUI() {
  document.getElementById('soundLabel').textContent = strings.sound;
  document.getElementById('vectorsLabel').textContent = strings.vectors;
  helpButton.textContent = strings.help;
  resetButton.textContent = strings.reset;
  startButton.textContent = strings.start;
  helpCloseButton.textContent = strings.unpause;
  pausedSign.textContent = strings.paused;
  helpPlaque.querySelector('#helpContent').innerHTML = `
    <h2>${strings.label1}</h2>
    <p>${strings.help1}</p>
    <p>${strings.help2}</p>
    <p>${strings.help3}</p>
    <p>${strings.longHelp}</p>
  `;
  introPlaque.querySelector('#introContent').innerHTML = `
    <h2>${strings.label1}</h2>
    <p>${strings.help1}</p>
    <p>Click Start to begin.</p>
  `;
}

function setupEventListeners() {
  window.addEventListener('keydown', (e) => {
    if (handleKeyDown(state, e.key)) {
      e.preventDefault();
    }
  });

  soundCheckbox.addEventListener('change', () => {
    handleUIToggle(state, 'sound', soundCheckbox.checked);
    sound.soundOn = soundCheckbox.checked;
  });

  vectorsCheckbox.addEventListener('change', () => {
    handleUIToggle(state, 'vectors', vectorsCheckbox.checked);
  });

  helpButton.addEventListener('click', () => {
    handleHelpButton(state);
  });

  resetButton.addEventListener('click', () => {
    handleResetButton(state);
  });

  startButton.addEventListener('click', () => {
    handleStartButton(state);
  });

  helpCloseButton.addEventListener('click', () => {
    handleHelpButton(state);
  });
}

// Physics loop
let lastPhysicsTime = now();
function physicsLoop() {
  const currentTime = now();
  const dt = (currentTime - lastPhysicsTime) / 1000;
  lastPhysicsTime = currentTime;

  state = stepPhysics(state, dt);
  handlePhysicsEvents(state);

  setTimeout(physicsLoop, PHYSICS_INTERVAL_MS);
}

// Render loop
function renderLoop() {
  render(ctx, state, strings);
  updateUI();
  requestAnimationFrame(renderLoop);
}

function handlePhysicsEvents(state) {
  if (state._playSideThrust) {
    sound.playSideThrust();
    state._playSideThrust = false;
  }
  if (state._playFuelLowAlarm) {
    sound.playFuelLowAlarm();
    state._playFuelLowAlarm = false;
  }
  if (state._playFuelOutAlarm) {
    sound.playFuelOutAlarm();
    state._playFuelOutAlarm = false;
  }
  if (state._playExplosion) {
    sound.playExplosion();
    state._playExplosion = false;
  }
  if (state._stopAllSounds) {
    sound.stopAll();
    state._stopAllSounds = false;
  }
  if (state.inMotion && !state.motionPaused && state.thrust > 0) {
    sound.playMainThrust(state.thrust / 45000);
  } else {
    sound.stopMainThrust();
  }

  if (state._justLanded) {
    showLandingReport(state);
    state._justLanded = false;
  }

  if (state._boulderCrash) {
    showBoulderCrashReport(state);
    state._boulderCrash = false;
  }

  if (state._justLanded && state.crashState !== 'crashLanded') {
    const spot = findLandingSpot(state.position.x);
    if (spot && !state.landedSpots.has(spot.index)) {
      state.landedSpots.add(spot.index);
      state.score += spot.score;
      if (state.crashState === 'softLanded') {
        state.score += 10;
        state.nbrSoftLandings++;
      } else if (state.crashState === 'hardLanded') {
        state.nbrHardLandings++;
      }
      state.nbrLandings++;
      state._addLandingMark = { x: state.position.x, y: 0 };
    }
  }

  autoZoom(state);
  trackCamera(state);

  if (state._resetView) {
    state.mag = 1;
    state.Nmag = 0;
    state.view_x = 0;
    state._resetView = false;
  }

  if (state._clearLandingMarks) {
    state.landingMarks = [];
    state._clearLandingMarks = false;
  }

  if (state._addLandingMark) {
    state.landingMarks = state.landingMarks || [];
    state.landingMarks.push(state._addLandingMark);
    state._addLandingMark = null;
  }

  if (state._showPausedSign) {
    state._pausedSignVisible = true;
    state._showPausedSign = false;
  }
  if (state._hidePausedSign) {
    state._pausedSignVisible = false;
    state._hidePausedSign = false;
  }

  if (state._helpVisible !== undefined) {
    helpPlaque.style.display = state._helpVisible ? 'block' : 'none';
  }

  if (state._introVisible !== undefined) {
    introPlaque.style.display = state._introVisible ? 'block' : 'none';
  }
}

function findLandingSpot(x) {
  for (const spot of LANDING_SPOTS) {
    if (x >= spot.x - spot.width/2 && x <= spot.x + spot.width/2) {
      return spot;
    }
  }
  return null;
}

function autoZoom(state) {
  const landerScreenY = state.stageHeight - state.position.y * state.pixPerMeter * state.mag;
  if (landerScreenY > 0.75 * state.stageHeight && state.Nmag < 1) {
    state.Nmag++;
    state.mag = MAG_LEVELS[state.Nmag + 2];
    state._resetView = true;
  }
  if (landerScreenY < 0.05 * state.stageHeight && state.Nmag > -2) {
    state.Nmag--;
    state.mag = MAG_LEVELS[state.Nmag + 2];
    state._resetView = true;
  }
}

function trackCamera(state) {
  const landerScreenX = state.position.x * state.pixPerMeter * state.mag + state.view_x;
  const leftBound = 0.1 * state.stageWidth;
  const rightBound = 0.9 * state.stageWidth;
  if (landerScreenX < leftBound) {
    state.view_x += leftBound - landerScreenX;
  } else if (landerScreenX > rightBound) {
    state.view_x -= landerScreenX - rightBound;
  }
}

function showLandingReport(state) {
  let message = '';
  if (state.crashState === 'softLanded') {
    message = strings.softLanding_str;
  } else if (state.crashState === 'hardLanded') {
    message = strings.hardLanding_str;
  } else if (state.crashState === 'crashLanded') {
    message = state._landingMessage === 'crashDamaged' ? strings.crashDamaged_str : strings.crashKilled_str;
  }
  landingReport.innerHTML = `${strings.landingSpeed_str}${state.landingSpeed.toFixed(1)} m/s<br>${message}`;
  landingReport.style.display = 'block';
  setTimeout(() => { landingReport.style.display = 'none'; }, 5000);
}

function showBoulderCrashReport(state) {
  boulderCrashReport.innerHTML = strings.hitBoulder;
  boulderCrashReport.style.display = 'block';
  setTimeout(() => { boulderCrashReport.style.display = 'none'; }, 5000);
}

function updateUI() {
  soundCheckbox.checked = state._soundOn;
  vectorsCheckbox.checked = state.arrowsShown;
  pausedSign.style.display = state._pausedSignVisible ? 'block' : 'none';
  scoreReadout.textContent = `${strings.score}: ${state.score}`;
  helpButton.textContent = state._helpVisible ? strings.unpause : strings.help;
}

function startLoops() {
  physicsLoop();
  renderLoop();
}

// Start by loading strings
loadStrings();
