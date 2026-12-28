const RIFF_HEADER_BYTES = 44;
const PCM16_BITS_PER_SAMPLE = 16;
const MONO_CHANNELS = 1;
const PCM_AUDIO_FORMAT = 1;

export const DEFAULT_OMI_SAMPLE_RATE = 16_000;

/** True when `bytes` already begins with a RIFF....WAVE container header. */
export function isWavBuffer(bytes: Uint8Array): boolean {
  return (
    bytes.byteLength >= RIFF_HEADER_BYTES &&
    bytes[0] === 0x52 && // R
    bytes[1] === 0x49 && // I
    bytes[2] === 0x46 && // F
    bytes[3] === 0x46 && // F
    bytes[8] === 0x57 && // W
    bytes[9] === 0x41 && // A
    bytes[10] === 0x56 && // V
    bytes[11] === 0x45 // E
  );
}

/**
 * Wraps raw signed 16-bit mono little-endian PCM bytes in a standard 44-byte
 * RIFF/WAVE header. Returns `bytes` unchanged if it is already a WAV buffer.
 */
export function wrapPcm16ToWav(
  bytes: Uint8Array,
  sampleRate = DEFAULT_OMI_SAMPLE_RATE,
): Uint8Array {
  if (isWavBuffer(bytes)) {
    return bytes;
  }

  const safeSampleRate =
    Number.isFinite(sampleRate) && sampleRate >= 8_000 && sampleRate <= 96_000
      ? Math.round(sampleRate)
      : DEFAULT_OMI_SAMPLE_RATE;

  const dataByteLength = bytes.byteLength;
  const wav = new Uint8Array(RIFF_HEADER_BYTES + dataByteLength);
  const view = new DataView(wav.buffer, wav.byteOffset, wav.byteLength);

  // "RIFF"
  view.setUint32(0, 0x52494646, false);
  // ChunkSize = 36 + Subchunk2Size
  view.setUint32(4, 36 + dataByteLength, true);
  // "WAVE"
  view.setUint32(8, 0x57415645, false);
  // "fmt "
  view.setUint32(12, 0x666d7420, false);
  // Subchunk1Size = 16 for PCM
  view.setUint32(16, 16, true);
  // AudioFormat = 1 (PCM)
  view.setUint16(20, PCM_AUDIO_FORMAT, true);
  // NumChannels = 1 (mono)
  view.setUint16(22, MONO_CHANNELS, true);
  // SampleRate
  view.setUint32(24, safeSampleRate, true);
  // ByteRate = SampleRate * NumChannels * BitsPerSample / 8
  const byteRate = safeSampleRate * MONO_CHANNELS * (PCM16_BITS_PER_SAMPLE / 8);
  view.setUint32(28, byteRate, true);
  // BlockAlign = NumChannels * BitsPerSample / 8
  const blockAlign = MONO_CHANNELS * (PCM16_BITS_PER_SAMPLE / 8);
  view.setUint16(32, blockAlign, true);
  // BitsPerSample = 16
  view.setUint16(34, PCM16_BITS_PER_SAMPLE, true);
  // "data"
  view.setUint32(36, 0x64617461, false);
  // Subchunk2Size
  view.setUint32(40, dataByteLength, true);

  wav.set(bytes, RIFF_HEADER_BYTES);
  return wav;
}

/** Estimates duration in whole seconds for PCM16 mono audio bytes. */
export function estimatePcm16DurationSeconds(
  byteLength: number,
  sampleRate = DEFAULT_OMI_SAMPLE_RATE,
): number | null {
  if (byteLength <= 0 || !Number.isFinite(sampleRate) || sampleRate <= 0) {
    return null;
  }
  const bytesPerSecond =
    sampleRate * MONO_CHANNELS * (PCM16_BITS_PER_SAMPLE / 8);
  const seconds = Math.round(byteLength / bytesPerSecond);
  return Math.max(1, seconds);
}
