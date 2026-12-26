// console.ts - small docked console panel under the simulator: serial output of the board
// plus Stop / Reset / Disconnect buttons. Plain DOM, no framework.

/** Callbacks the panel needs from the connection logic. */
export interface ConsoleActions {
    stop(): void;
    reset(): void;
    disconnect(): void;
}

/**
 * The visible console. Created lazily on the first upload.
 */
export class ConsolePanel {
    private root: HTMLDivElement;
    private out: HTMLPreElement;
    private status: HTMLSpanElement;
    private decoder = new TextDecoder();

    constructor(private actions: ConsoleActions) {
        this.root = document.createElement("div");
        this.root.id = "esp-console";
        this.root.style.cssText = "position:fixed;left:16px;bottom:76px;width:332px;height:170px;z-index:50;" +
            "display:flex;flex-direction:column;background:#10181c;color:#cfe8e4;border-radius:6px;" +
            "font:12px/1.3 monospace;box-shadow:0 1px 6px rgba(0,0,0,.4)";
        const bar = document.createElement("div");
        bar.style.cssText = "display:flex;gap:4px;padding:4px;align-items:center;background:#0b7a75";
        this.status = document.createElement("span");
        this.status.style.cssText = "flex:1;color:#fff;font:bold 12px sans-serif";
        this.status.textContent = "Board console";
        bar.appendChild(this.status);
        for (const [label, fn] of [["Stop", actions.stop], ["Reset", actions.reset], ["Disconnect", actions.disconnect]] as [string, () => void][]) {
            const b = document.createElement("button");
            b.textContent = label;
            b.className = "esp-console-" + label.toLowerCase();
            b.addEventListener("click", fn);
            bar.appendChild(b);
        }
        this.out = document.createElement("pre");
        this.out.id = "esp-console-output";
        this.out.style.cssText = "flex:1;margin:0;padding:6px;overflow:auto;white-space:pre-wrap";
        this.root.append(bar, this.out);
        document.body.appendChild(this.root);
    }

    /** Appends bytes received from the board. */
    appendBytes(data: Uint8Array): void {
        this.appendText(this.decoder.decode(data, { stream: true }));
    }

    /** Appends text (CR removed) and keeps the view at the bottom. */
    appendText(text: string): void {
        this.out.textContent += text.replace(/\r/g, "");
        this.out.scrollTop = this.out.scrollHeight;
    }

    /** Shows a status line in the title bar. */
    setStatus(text: string): void {
        this.status.textContent = text;
    }

    /** Removes the panel. */
    dispose(): void {
        this.root.remove();
    }
}
