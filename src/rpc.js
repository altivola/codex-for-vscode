const { spawn } = require('node:child_process');
const { EventEmitter } = require('node:events');
const { createInterface } = require('node:readline');
const { displayName, version } = require('../package.json');

class AppServer extends EventEmitter {
  constructor(executable, options = {}) {
    super();
    this.pending = new Map();
    this.nextId = 0;
    this.child = spawn(executable, ['app-server', '--listen', 'stdio://'], {
      ...options,
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
    });
    const lines = createInterface({ input: this.child.stdout });
    lines.on('line', line => this.receive(line));
    this.child.stderr.setEncoding('utf8').on('data', chunk => this.emit('diagnostic', chunk));
    this.child.stdin.on('error', error => this.close(error));
    this.child.on('error', error => this.close(error));
    this.child.on('close', (code, signal) => {
      this.close(new Error(`Codex app server exited (${signal ?? code}).`));
    });
    this.ready = this.request('initialize', {
      clientInfo: { name: 'codex_for_vscode', title: displayName, version },
      capabilities: {
        experimentalApi: true,
        requestAttestation: false,
        optOutNotificationMethods: ['rawResponseItem/completed', 'rawResponse/completed'],
      },
    }, 30_000).then(() => this.write({ method: 'initialized' }));
  }

  receive(line) {
    let message;
    try {
      message = JSON.parse(line);
    } catch {
      this.emit('diagnostic', 'Ignored a non-JSON app server message.\n');
      return;
    }
    if (message.method) {
      this.emit(message.id === undefined ? 'notification' : 'serverRequest', message);
      return;
    }
    const request = this.pending.get(message.id);
    if (!request) return;
    this.pending.delete(message.id);
    clearTimeout(request.timeout);
    if (message.error) request.reject(new Error(message.error.message));
    else request.resolve(message.result);
  }

  write(message) {
    if (this.closed) throw this.closed;
    this.child.stdin.write(JSON.stringify(message) + '\n');
  }

  request(method, params, timeoutMs = 45_000) {
    if (this.closed) return Promise.reject(this.closed);
    const id = ++this.nextId;
    return new Promise((resolve, reject) => {
      const timeout = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`Codex did not answer ${method} within ${timeoutMs / 1000} seconds.`));
      }, timeoutMs);
      this.pending.set(id, { timeout, resolve, reject });
      this.write({ id, method, params });
    });
  }

  respond(id, result) {
    this.write({ id, result });
  }

  reject(id, message) {
    this.write({ id, error: { code: -32601, message } });
  }

  close(error = new Error('Codex disconnected.')) {
    if (this.closed) return;
    this.closed = error;
    for (const request of this.pending.values()) {
      clearTimeout(request.timeout);
      request.reject(error);
    }
    this.pending.clear();
    this.child.stdin.destroy();
    if (this.child.exitCode === null) this.child.kill();
    this.emit('disconnected', error);
  }
}

module.exports = { AppServer };
