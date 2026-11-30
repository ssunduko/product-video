// Locally a missing ffmpeg skips the integration tests that need it. Under CI
// it is a broken runner, not a reason to skip: a green check with the
// integration tests quietly skipped would say nothing. CI (set by GitHub
// Actions) makes it fail instead. helpers.mjs calls this on load; it has no
// side effects itself, so a unit test can import it on a runner without ffmpeg.
export function requireFfmpegUnderCi(env, available) {
  if (!available && env.CI && env.CI !== 'false') {
    throw new Error(`ffmpeg/ffprobe not found (FFMPEG=${env.FFMPEG ?? 'ffmpeg'}) on a CI runner: the integration tests would be skipped. Install ffmpeg in the workflow.`);
  }
}

// The same for Chrome, which the browser tests need: GitHub's Ubuntu runners
// have it, so its absence under CI is a broken runner too.
export function requireChromeUnderCi(env, available) {
  if (!available && env.CI && env.CI !== 'false') {
    throw new Error('Chrome not found on a CI runner (set CHROME_PATH): the browser tests would be skipped.');
  }
}
