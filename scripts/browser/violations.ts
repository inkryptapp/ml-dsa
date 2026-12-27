// Records every Content Security Policy violation in this context from the moment it is imported.
// Entry modules import it before the package, so that it also sees what the import does.
export const violations: string[] = [];

addEventListener("securitypolicyviolation", (event) => {
  if ("effectiveDirective" in event && "blockedURI" in event) {
    violations.push(`${String(event.effectiveDirective)} ${String(event.blockedURI)}`);
  }
});

/** Waits for violations of the work so far, which the browser reports in later tasks. */
export const settle = () => new Promise((resolve) => setTimeout(resolve, 100));
