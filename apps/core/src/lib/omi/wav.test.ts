import { describe, expect, it } from "vitest";
import {
  DEFAULT_OMI_SAMPLE_RATE,
  estimatePcm16DurationSeconds,
  isWavBuffer,
  wrapPcm16ToWav,
} from "./wav";

describe("Omi WAV wrapper", () => {
  it("wraps raw PCM16 mono little-endian bytes in a valid 44-byte RIFF/WAVE header", () => {
    const pcm = new Uint8Array([0x01, 0x02, 0x03, 0x04, 0x05, 0x06]);
    const wav = wrapPcm16ToWav(pcm, 16_000);

    expect(wav.byteLength).toBe(44 + pcm.byteLength);
    expect(isWavBuffer(wav)).toBe(true);

    const view = new DataView(wav.buffer, wav.byteOffset, wav.byteLength);
    // "RIFF" & chunk size
    expect(new TextDecoder().decode(wav.subarray(0, 4))).toBe("RIFF");
    expect(view.getUint32(4, true)).toBe(36 + pcm.byteLength);
    // "WAVE" & "fmt "
    expect(new TextDecoder().decode(wav.subarray(8, 12))).toBe("WAVE");
    expect(new TextDecoder().decode(wav.subarray(12, 16))).toBe("fmt ");
    expect(view.getUint32(16, true)).toBe(16);
    // PCM = 1, mono = 1, 16kHz, byteRate = 32000, blockAlign = 2, 16-bit
    expect(view.getUint16(20, true)).toBe(1);
    expect(view.getUint16(22, true)).toBe(1);
    expect(view.getUint32(24, true)).toBe(16_000);
    expect(view.getUint32(28, true)).toBe(32_000);
    expect(view.getUint16(32, true)).toBe(2);
    expect(view.getUint16(34, true)).toBe(16);
    // "data" & payload
    expect(new TextDecoder().decode(wav.subarray(36, 40))).toBe("data");
    expect(view.getUint32(40, true)).toBe(pcm.byteLength);
    expect(Array.from(wav.subarray(44))).toEqual([1, 2, 3, 4, 5, 6]);
  });

  it("supports 8kHz Omi audio and preserves already-wrapped WAV buffers", () => {
    const pcm = new Uint8Array(16_000);
    const wav8k = wrapPcm16ToWav(pcm, 8_000);
    const view = new DataView(wav8k.buffer, wav8k.byteOffset, wav8k.byteLength);
    expect(view.getUint32(24, true)).toBe(8_000);
    expect(view.getUint32(28, true)).toBe(16_000);

    // Passing WAV bytes back in returns them without double-wrapping
    const rewrapped = wrapPcm16ToWav(wav8k, 16_000);
    expect(rewrapped).toBe(wav8k);
  });

  it("estimates duration in seconds from PCM16 byte length and sample rate", () => {
    expect(
      estimatePcm16DurationSeconds(32_000 * 5, DEFAULT_OMI_SAMPLE_RATE),
    ).toBe(5);
    expect(estimatePcm16DurationSeconds(16_000 * 2, 8_000)).toBe(2);
    expect(estimatePcm16DurationSeconds(0, 16_000)).toBeNull();
  });
});
