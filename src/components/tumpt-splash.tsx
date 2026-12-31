import styles from "./tumpt-splash.module.css";

/** Brand-first launch state shared by the route fallback and auth bootstrap. */
export function TumptSplash() {
  return (
    <main className={styles.splash} role="status" aria-live="polite" aria-label="Loading TUMPT">
      <div className={styles.ambient} aria-hidden="true" />
      <div className={styles.orbit} aria-hidden="true">
        <span className={styles.orbitWell} />
        <span className={styles.orbitRim} />
        <span className={styles.orbitGlint} />
      </div>
      <section className={styles.brand}>
        <h1 className={styles.wordmark}>TUMPT</h1>
        <p className={styles.tagline}>TEMPT YOUR TUMMY</p>
      </section>
      <div className={styles.loader} aria-hidden="true"><span /></div>
      <span className={styles.srOnly}>Preparing your TUMPT workspace.</span>
    </main>
  );
}
