// Just enough DOM for react-dom/client: no DOM library is installed. Import it before react-dom,
// which looks for a window when it loads.
type Listener = (event: unknown) => void;

// What `element.animate` hands back: it records what was asked and never advances on its own.
export class FakeAnimation {
  playState: "running" | "paused" | "finished" = "running";
  onfinish: (() => void) | null = null;
  constructor(
    readonly target: FakeElement,
    readonly keyframes: Record<string, unknown>[],
    readonly options: { duration: number; delay?: number },
  ) {}
  play(): void {
    this.playState = "running";
  }
  pause(): void {
    this.playState = "paused";
  }
  finish(): void {
    this.playState = "finished";
    this.onfinish?.();
  }
}

export const animations: FakeAnimation[] = [];

export class FakeNode {
  childNodes: FakeNode[] = [];
  parentNode: FakeNode | null = null;
  ownerDocument!: FakeDocument;
  nodeValue: string | null = null;
  constructor(
    public nodeType: number,
    public nodeName: string,
  ) {}
  get tagName(): string {
    return this.nodeName;
  }
  get firstChild(): FakeNode | null {
    return this.childNodes[0] ?? null;
  }
  get isConnected(): boolean {
    return this.parentNode === null ? this.nodeType === 9 : this.parentNode.isConnected;
  }
  appendChild<T extends FakeNode>(child: T): T {
    child.parentNode?.removeChild(child);
    child.parentNode = this;
    this.childNodes.push(child);
    return child;
  }
  insertBefore<T extends FakeNode>(child: T, before: FakeNode): T {
    child.parentNode?.removeChild(child);
    child.parentNode = this;
    this.childNodes.splice(this.childNodes.indexOf(before), 0, child);
    return child;
  }
  removeChild<T extends FakeNode>(child: T): T {
    this.childNodes.splice(this.childNodes.indexOf(child), 1);
    child.parentNode = null;
    return child;
  }
  get textContent(): string {
    return this.nodeType === 3 ? (this.nodeValue ?? "") : this.nodeType === 8 ? "" : this.childNodes.map((child) => child.textContent).join("");
  }
  set textContent(value: string) {
    for (const child of this.childNodes) child.parentNode = null;
    this.childNodes = [];
    if (value !== "") this.appendChild(this.ownerDocument.createTextNode(value));
  }
  addEventListener(_type: string, _listener: Listener): void {}
  removeEventListener(_type: string, _listener: Listener): void {}
}

export class FakeElement extends FakeNode {
  attributes = new Map<string, string>();
  style: Record<string, unknown> & { setProperty(name: string, value: string): void } = { setProperty: () => {} };
  namespaceURI: string = "http://www.w3.org/1999/xhtml";
  offsetTop = 0;
  offsetHeight = 0;
  offsetWidth = 0;
  scrollTop = 0;
  scrollHeight = 0;
  clientHeight = 0;
  constructor(tag: string) {
    super(1, tag.toUpperCase());
  }
  setAttribute(name: string, value: unknown): void {
    this.attributes.set(name, String(value));
  }
  getAttribute(name: string): string | null {
    return this.attributes.get(name) ?? null;
  }
  removeAttribute(name: string): void {
    this.attributes.delete(name);
  }
  focus(): void {
    this.ownerDocument.activeElement = this;
  }
  scrollIntoView(): void {}
  animate(keyframes: Record<string, unknown>[], options: { duration: number; delay?: number }): FakeAnimation {
    const animation = new FakeAnimation(this, keyframes, options);
    animations.push(animation);
    return animation;
  }
  get children(): FakeElement[] {
    return this.childNodes.filter((node): node is FakeElement => node instanceof FakeElement);
  }
  get hidden(): boolean {
    return this.attributes.has("hidden");
  }
  contains(node: FakeNode | null): boolean {
    return node !== null && (node === this || this.contains(node.parentNode));
  }
  // Where the element is on screen: its place in the content minus what its scrollers have moved.
  getBoundingClientRect(): { top: number; height: number; bottom: number } {
    let top: number = this.offsetTop;
    for (let node = this.parentNode; node instanceof FakeElement; node = node.parentNode) top -= node.scrollTop;
    return { top, height: this.offsetHeight, bottom: top + this.offsetHeight };
  }
  // Only the `tag`, `[name="value"]`, `[name]` and `:not([name])` selectors the views use.
  private matches(selector: string): boolean {
    const [, tag, name, value, not] = /^([a-z]*)(?:\[([\w-]+)(?:="([^"]*)")?\])?(?::not\(\[([\w-]+)\]\))?$/.exec(selector) ?? [];
    if (tag === undefined || (tag !== "" && this.tagName !== tag.toUpperCase())) return false;
    if (not !== undefined && this.attributes.has(not)) return false;
    if (name === undefined) return tag !== "";
    const held: string | null = this.getAttribute(name);
    return held !== null && (value === undefined || held === value);
  }
  closest(selector: string): FakeElement | null {
    if (this.matches(selector)) return this;
    return this.parentNode instanceof FakeElement ? this.parentNode.closest(selector) : null;
  }
  querySelectorAll(selector: string): FakeElement[] {
    return elements(this).filter((each) => each !== this && each.matches(selector));
  }
}

export class FakeDocument extends FakeNode {
  activeElement: FakeElement | null = null;
  defaultView: unknown;
  documentElement: FakeElement;
  body: FakeElement;
  visibilityState: "visible" | "hidden" = "visible";
  // Only the document keeps its listeners, so a test can fire a press or a key.
  private listeners = new Map<string, Set<Listener>>();
  override addEventListener(type: string, listener: Listener): void {
    this.listeners.set(type, (this.listeners.get(type) ?? new Set()).add(listener));
  }
  override removeEventListener(type: string, listener: Listener): void {
    this.listeners.get(type)?.delete(listener);
  }
  fire(type: string, event: object): void {
    for (const listener of [...(this.listeners.get(type) ?? [])]) listener(event);
  }
  constructor() {
    super(9, "#document");
    this.ownerDocument = this;
    this.documentElement = this.appendChild(this.createElement("html"));
    this.body = this.documentElement.appendChild(this.createElement("body"));
  }
  private own<T extends FakeNode>(node: T): T {
    node.ownerDocument = this;
    return node;
  }
  createElement(tag: string): FakeElement {
    return this.own(new FakeElement(tag));
  }
  createElementNS(namespace: string, tag: string): FakeElement {
    const element: FakeElement = this.createElement(tag);
    element.namespaceURI = namespace;
    return element;
  }
  createTextNode(text: string): FakeNode {
    const node = this.own(new FakeNode(3, "#text"));
    node.nodeValue = text;
    return node;
  }
  createComment(text: string): FakeNode {
    const node = this.own(new FakeNode(8, "#comment"));
    node.nodeValue = text;
    return node;
  }
}

// Every element under a node, the node included.
export function elements(node: FakeNode): FakeElement[] {
  const under: FakeElement[] = node.childNodes.flatMap(elements);
  return node instanceof FakeElement ? [node, ...under] : under;
}

export const fakeDocument = new FakeDocument();

const fakeWindow = {
  document: fakeDocument,
  location: { protocol: "http:", host: "mi.test" },
  navigator: { userAgent: "node" },
  HTMLIFrameElement: class {},
  matchMedia: () => ({ matches: false, addEventListener: () => {}, removeEventListener: () => {} }),
  addEventListener: () => {},
  removeEventListener: () => {},
};
fakeDocument.defaultView = fakeWindow;

Object.assign(globalThis, {
  window: fakeWindow,
  document: fakeDocument,
  IS_REACT_ACT_ENVIRONMENT: true,
  ResizeObserver: class {
    observe(): void {}
    disconnect(): void {}
  },
});
