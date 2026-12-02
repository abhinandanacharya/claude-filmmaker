/** Shared audio adapter contract — symmetric with ImageProvider / VideoProvider. */

export interface AudioRequest {
  /** Absolute path to the video file that needs an audio track. */
  videoPath: string;
  /** Total duration of the audio to generate, in seconds. */
  durationSec: number;
  /** Absolute path the audio file (WAV or AAC) must be written to. */
  outPath: string;
  /** Mood/style hint for audio providers that use it. */
  mood?: string;
  /** Dialogue lines, if any. */
  dialogue?: Array<{ character: string; line: string; timeSec?: number }>;
}

export interface AudioResult {
  path: string;
  durationSec: number;
}

export interface AudioProvider {
  name: string;
  paid: boolean;
  generate(req: AudioRequest): Promise<AudioResult>;
  estimateCost(req: AudioRequest): { amount: number | null; currency: string };
  limits(): { maxDurationSec?: number; concurrency?: number };
}
