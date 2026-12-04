// Stub sound module. In a real implementation, this would use Web Audio API.
export const sound = {
  soundOn: true,
  playSideThrust() { if (this.soundOn) console.log('play side thrust'); },
  playMainThrust(thrustRatio) { if (this.soundOn) console.log('play main thrust', thrustRatio); },
  stopMainThrust() { console.log('stop main thrust'); },
  playFuelLowAlarm() { if (this.soundOn) console.log('play fuel low alarm'); },
  playFuelOutAlarm() { if (this.soundOn) console.log('play fuel out alarm'); },
  playExplosion() { if (this.soundOn) console.log('play explosion'); },
  stopAll() { console.log('stop all sounds'); }
};
