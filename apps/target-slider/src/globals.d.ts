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
        reached?: boolean;
        solved: boolean;
      };
      reset(): void;
      ready: boolean;
    };
  }
}

export {};
