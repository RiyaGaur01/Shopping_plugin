/* Lightweight, local RMS VAD. No recording, network, model, or page data. */
((root) => {
  'use strict';
  const clamp = (value, low, high) => Math.max(low, Math.min(high, value));
  const percentile = (values, fraction) => {
    if (!values.length) return null;
    const ordered = [...values].sort((a, b) => a - b);
    return ordered[Math.min(ordered.length - 1, Math.max(0, Math.floor((ordered.length - 1) * fraction)))];
  };
  function create(options = {}) {
    const configuration = Object.freeze({
      calibrationSamples: Number.isInteger(options.calibrationSamples) ? clamp(options.calibrationSamples, 2, 12) : 4,
      consecutiveSpeechSamples: Number.isInteger(options.consecutiveSpeechSamples) ? clamp(options.consecutiveSpeechSamples, 1, 5) : 2,
      absoluteFloor: typeof options.absoluteFloor === 'number' ? clamp(options.absoluteFloor, 0.001, 0.01) : 0.0028,
      noiseMultiplier: typeof options.noiseMultiplier === 'number' ? clamp(options.noiseMultiplier, 1.2, 3) : 1.8,
      noiseMargin: typeof options.noiseMargin === 'number' ? clamp(options.noiseMargin, 0.0002, 0.005) : 0.001,
      maximumThreshold: typeof options.maximumThreshold === 'number' ? clamp(options.maximumThreshold, 0.003, 0.02) : 0.009,
    });
    let noiseFloor = 0.001, samples = 0, consecutive = 0;
    const calibration = [], quiet = [];
    const threshold = () => clamp(Math.max(configuration.absoluteFloor, noiseFloor * configuration.noiseMultiplier + configuration.noiseMargin), configuration.absoluteFloor, configuration.maximumThreshold);
    return Object.freeze({
      observe(value) {
        if (!Number.isFinite(value) || value < 0) return Object.freeze({kind: 'invalid', threshold: threshold(), noise_floor: noiseFloor, samples});
        const level = clamp(value, 0, 1); samples++;
        if (calibration.length < configuration.calibrationSamples) {
          calibration.push(level);
          if (calibration.length === configuration.calibrationSamples) noiseFloor = percentile(calibration, 0.2) ?? noiseFloor;
          return Object.freeze({kind: 'initializing', threshold: threshold(), noise_floor: noiseFloor, samples});
        }
        // Only quiet windows update the baseline, so actual speech cannot raise
        // the threshold during a turn. Keep one second of local amplitude only.
        const currentThreshold = threshold();
        if (level < currentThreshold) {
          quiet.push(level);
          while (quiet.length > 10) quiet.shift();
          noiseFloor = percentile(quiet, 0.5) ?? noiseFloor;
        }
        const activeThreshold = threshold();
        consecutive = level >= activeThreshold ? consecutive + 1 : 0;
        return Object.freeze({
          kind: consecutive >= configuration.consecutiveSpeechSamples ? 'speech' : 'silence',
          threshold: activeThreshold,
          noise_floor: noiseFloor,
          samples,
          consecutive_speech_samples: consecutive,
        });
      },
      configuration,
    });
  }
  root.SaarthiAudioVad = Object.freeze({create});
})(globalThis);
