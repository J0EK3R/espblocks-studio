// helpers.js - test helpers: a Transport backed by a real MicroPython unix-port process.
"use strict";
const { spawn } = require("child_process");
const os = require("os");
const path = require("path");

const MICROPYTHON = process.env.MICROPYTHON || path.join(os.homedir(), "tools/micropython-v1.29.0/bin/micropython");

/**
 * Transport that talks to `micropython -i` through pipes, i.e. the genuine raw REPL
 * implementation of MicroPython. `cwd` is where relative file operations land.
 */
class ProcessTransport {
    constructor(cwd, env = {}) {
        this.proc = spawn(MICROPYTHON, ["-i"], { cwd, env: { ...process.env, ...env } });
        this.handler = null;
        this.written = [];
        this.proc.stdout.on("data", d => this.handler && this.handler(new Uint8Array(d)));
        this.proc.stderr.on("data", d => this.handler && this.handler(new Uint8Array(d)));
    }
    async write(data) { this.written.push(data); this.proc.stdin.write(Buffer.from(data)); }
    setDataHandler(h) { this.handler = h; }
    async close() { this.proc.kill(); }
}

/** A transport that never answers (for timeout tests). */
class SilentTransport {
    async write() { }
    setDataHandler() { }
    async close() { }
}

module.exports = { ProcessTransport, SilentTransport, MICROPYTHON };
