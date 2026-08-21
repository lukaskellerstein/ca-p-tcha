/**
 * The contract `LocalSliderAdapter` (@pie/lab) reads. Declared in the app
 * because the app is what fulfils it.
 */
declare global {
  interface Window {
    __pie_target?: {
      getState(): {
        verdict: 'pass' | 'fail' | 'undetermined';
        score: number | null;
        features: Record<string, number> | null;
        /** Right tiles, in order — independent of how they were clicked. */
        answered?: boolean;
        solved: boolean;
        /** Motion judged automated, independent of whether the answer was right. */
        flagged: boolean;
      };
      reset(): void;
      ready: boolean;
      /** Detector version, bumped when its features or thresholds change. */
      version?: string;
    };
  }
}

export {};
