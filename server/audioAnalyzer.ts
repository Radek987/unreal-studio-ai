import fs from 'node:fs';

export interface SilenceSegment {
  startSec: number;
  endSec: number;
  durationSec: number;
}

export interface LoudPeak {
  timeSec: number;
  db: number;
}

export interface MissionAudioReport {
  filePath: string;
  durationSec: number;
  sampleRate: number;
  channels: number;
  bitDepth: number;
  overallRmsDb: number;
  peakDb: number;
  clippedSamples: number;
  silenceThresholdDb: number;
  minSilenceSec: number;
  silenceSegments: SilenceSegment[];
  totalSilenceSec: number;
  silenceRatio: number;
  loudPeaks: LoudPeak[];
  /** Downsampled dB envelope (0..~120 buckets) for visual timeline rendering */
  timelineDb: number[];
  summaryCz: string;
  recommendations: string[];
}

function toDb(linear: number): number {
  if (linear <= 1e-6) return -96;
  return Math.max(-96, 20 * Math.log10(linear));
}

/**
 * Zero-dependency PCM WAV analyzer for game mission playthrough recordings.
 * Detects awkward dead-silence gaps, loud action peaks, clipping, and overall loudness.
 */
export function analyzeMissionWav(
  filePath: string,
  opts: { silenceThresholdDb?: number; minSilenceSec?: number } = {},
): MissionAudioReport {
  if (!fs.existsSync(filePath)) {
    throw new Error(`WAV soubor nenalezen: ${filePath}`);
  }
  const buf = fs.readFileSync(filePath);
  if (buf.length < 44 || buf.toString('ascii', 0, 4) !== 'RIFF' || buf.toString('ascii', 8, 12) !== 'WAVE') {
    throw new Error('Podporován je nekomprimovaný PCM .wav soubor (RIFF/WAVE).');
  }

  let audioFormat = 1;
  let channels = 1;
  let sampleRate = 44100;
  let bitDepth = 16;
  let dataOffset = -1;
  let dataSize = 0;

  let offset = 12;
  while (offset + 8 <= buf.length) {
    const chunkId = buf.toString('ascii', offset, offset + 4);
    const chunkSize = buf.readUInt32LE(offset + 4);
    const bodyStart = offset + 8;
    if (chunkId === 'fmt ' && bodyStart + 16 <= buf.length) {
      audioFormat = buf.readUInt16LE(bodyStart);
      channels = buf.readUInt16LE(bodyStart + 2);
      sampleRate = buf.readUInt32LE(bodyStart + 4);
      bitDepth = buf.readUInt16LE(bodyStart + 14);
    } else if (chunkId === 'data') {
      dataOffset = bodyStart;
      dataSize = Math.min(chunkSize, buf.length - bodyStart);
      break;
    }
    offset = bodyStart + chunkSize + (chunkSize % 2);
  }

  if (dataOffset < 0 || dataSize <= 0) {
    throw new Error('WAV neobsahuje datový chunk.');
  }
  if (audioFormat !== 1 && audioFormat !== 3) {
    throw new Error(`Nepodporovaný WAV formát (${audioFormat}). Použij PCM 16/24-bit nebo Float32.`);
  }

  const bytesPerSample = bitDepth / 8;
  const frameBytes = bytesPerSample * channels;
  const totalFrames = Math.floor(dataSize / frameBytes);
  const durationSec = sampleRate > 0 ? totalFrames / sampleRate : 0;

  const silenceThresholdDb = opts.silenceThresholdDb ?? -45;
  const minSilenceSec = opts.minSilenceSec ?? 2.0;

  const windowSec = 0.5;
  const framesPerWindow = Math.max(1, Math.floor(sampleRate * windowSec));
  const numWindows = Math.max(1, Math.ceil(totalFrames / framesPerWindow));

  let globalSumSq = 0;
  let globalPeak = 0;
  let clippedSamples = 0;
  let totalSamples = 0;

  const windowRmsDb: number[] = [];
  const loudPeaks: LoudPeak[] = [];

  for (let w = 0; w < numWindows; w++) {
    const startFrame = w * framesPerWindow;
    const endFrame = Math.min(totalFrames, startFrame + framesPerWindow);
    let wSumSq = 0;
    let wPeak = 0;
    let wCount = 0;

    for (let f = startFrame; f < endFrame; f++) {
      const framePos = dataOffset + f * frameBytes;
      let sample = 0;
      for (let c = 0; c < channels; c++) {
        const pos = framePos + c * bytesPerSample;
        let v = 0;
        if (audioFormat === 3 && bitDepth === 32) {
          v = buf.readFloatLE(pos);
        } else if (bitDepth === 16) {
          v = buf.readInt16LE(pos) / 32768;
        } else if (bitDepth === 24) {
          const b0 = buf[pos];
          const b1 = buf[pos + 1];
          const b2 = buf[pos + 2];
          let val = (b2 << 16) | (b1 << 8) | b0;
          if (val & 0x800000) val |= ~0xffffff;
          v = val / 8388608;
        } else if (bitDepth === 8) {
          v = (buf[pos] - 128) / 128;
        } else {
          throw new Error(`Nepodporovaná bitová hloubka: ${bitDepth}`);
        }
        const av = Math.abs(v);
        if (av >= 0.999) clippedSamples++;
        if (av > wPeak) wPeak = av;
        if (av > globalPeak) globalPeak = av;
        sample += v;
      }
      const mono = sample / channels;
      wSumSq += mono * mono;
      globalSumSq += mono * mono;
      wCount++;
      totalSamples++;
    }

    const rms = wCount > 0 ? Math.sqrt(wSumSq / wCount) : 0;
    const db = toDb(rms);
    windowRmsDb.push(Number(db.toFixed(1)));
    const peakWindowDb = toDb(wPeak);
    if (peakWindowDb >= -6) {
      loudPeaks.push({ timeSec: Number(((startFrame + endFrame) / 2 / sampleRate).toFixed(1)), db: Number(peakWindowDb.toFixed(1)) });
    }
  }

  // Group consecutive silent windows into segments
  const silenceSegments: SilenceSegment[] = [];
  let silStart: number | null = null;
  for (let w = 0; w < windowRmsDb.length; w++) {
    const t = w * windowSec;
    if (windowRmsDb[w] <= silenceThresholdDb) {
      if (silStart === null) silStart = t;
    } else if (silStart !== null) {
      const dur = t - silStart;
      if (dur >= minSilenceSec) {
        silenceSegments.push({
          startSec: Number(silStart.toFixed(1)),
          endSec: Number(t.toFixed(1)),
          durationSec: Number(dur.toFixed(1)),
        });
      }
      silStart = null;
    }
  }
  if (silStart !== null) {
    const dur = durationSec - silStart;
    if (dur >= minSilenceSec) {
      silenceSegments.push({
        startSec: Number(silStart.toFixed(1)),
        endSec: Number(durationSec.toFixed(1)),
        durationSec: Number(dur.toFixed(1)),
      });
    }
  }

  const totalSilenceSec = Number(silenceSegments.reduce((a, s) => a + s.durationSec, 0).toFixed(1));
  const silenceRatio = durationSec > 0 ? Number((totalSilenceSec / durationSec).toFixed(3)) : 0;
  const overallRmsDb = Number(toDb(totalSamples > 0 ? Math.sqrt(globalSumSq / totalSamples) : 0).toFixed(1));
  const peakDb = Number(toDb(globalPeak).toFixed(1));

  // Downsample timeline to max 100 bars for UI
  const maxBars = 100;
  let timelineDb = windowRmsDb;
  if (windowRmsDb.length > maxBars) {
    const step = windowRmsDb.length / maxBars;
    timelineDb = [];
    for (let i = 0; i < maxBars; i++) {
      const s = Math.floor(i * step);
      const e = Math.min(windowRmsDb.length, Math.floor((i + 1) * step));
      const slice = windowRmsDb.slice(s, Math.max(s + 1, e));
      timelineDb.push(Math.max(...slice));
    }
  }

  const recommendations: string[] = [];
  if (silenceSegments.length > 0) {
    const longest = Math.max(...silenceSegments.map((s) => s.durationSec));
    recommendations.push(
      `Detekováno ${silenceSegments.length} hluchých úseků (celkem ${totalSilenceSec}s = ${Math.round(silenceRatio * 100)}% mise, nejdelší ${longest}s). Vlož jemný ambience bed (vítr, hmyz, vzdálené zvuky prostředí) kolem -32 až -26 dBFS.`,
    );
  } else {
    recommendations.push('Žádné nepříjemně dlouhé ticho nebylo detekováno — ambience základ drží dobře.');
  }
  if (clippedSamples > 0) {
    recommendations.push(`Pozor na clipping (${clippedSamples} samplů nad 0 dBFS). Nasaď MetaSound limiter na master submix (-1 dBTP).`);
  }
  if (overallRmsDb < -26) {
    recommendations.push(`Celková hlasitost je dost potichu (${overallRmsDb} dBFS RMS). Cíl pro hru je přibližně -18 až -14 LUFS/dBFS.`);
  }
  if (loudPeaks.length > 0) {
    recommendations.push(`Zachyceno ${loudPeaks.length} výrazných špiček (akce/výstřely/nárazy). Zkontroluj sidechain ducking ambience & hudby při špičkách.`);
  }

  const summaryCz = `Délka ${durationSec.toFixed(1)}s | RMS ${overallRmsDb} dBFS | Peak ${peakDb} dBFS | Hluché úseky: ${silenceSegments.length} (${totalSilenceSec}s / ${Math.round(silenceRatio * 100)}%) | Clipping: ${clippedSamples}`;

  return {
    filePath,
    durationSec: Number(durationSec.toFixed(2)),
    sampleRate,
    channels,
    bitDepth,
    overallRmsDb,
    peakDb,
    clippedSamples,
    silenceThresholdDb,
    minSilenceSec,
    silenceSegments,
    totalSilenceSec,
    silenceRatio,
    loudPeaks: loudPeaks.slice(0, 30),
    timelineDb,
    summaryCz,
    recommendations,
  };
}
