interface DriverRecording {
  error: unknown;
  statements: { text: string; values: unknown[] }[];
}

export interface CoreFixture {
  isPreprodOn(): boolean;
  seedPrices(): Promise<void>;
  switchOff(): () => void;
  mainnetGet(): Promise<{
    body: unknown;
    statements: DriverRecording["statements"];
  }>;
}

export type RegisterBaselineTests = (
  loadCore: (destination: URL) => Promise<CoreFixture>,
  recorded: (run: () => Promise<unknown>) => Promise<DriverRecording>,
) => void;
