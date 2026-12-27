// Answers the page from a dedicated, shared or service worker. Each request carries the port for the
// reply. The worker first acknowledges the request, which shows that its module ran, and then
// answers it.

/** Acknowledges a request. */
export const RECEIVED = "received";

export function serve(answer: () => unknown): void {
  const reply = (event: Event) => {
    const port = "ports" in event && Array.isArray(event.ports) ? event.ports[0] : undefined;
    if (port instanceof MessagePort) {
      port.postMessage(RECEIVED);
      void Promise.resolve(answer()).then((reply) => port.postMessage(reply));
    }
  };
  if ("onconnect" in globalThis) {
    // A shared worker gets requests on the port of each connection.
    addEventListener("connect", (event) => {
      const connection = event instanceof MessageEvent ? event.ports[0] : undefined;
      connection?.addEventListener("message", reply);
      connection?.start();
    });
  } else {
    addEventListener("message", reply);
  }
}
