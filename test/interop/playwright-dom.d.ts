// Playwright's declarations name these DOM types. The project compiles against WebWorker, which has
// none of them, and the tests use none of the Playwright methods that involve them.
interface Node {}
interface HTMLElement {}
interface SVGElement {}
interface HTMLElementTagNameMap {}
