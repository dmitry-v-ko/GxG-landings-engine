// Portable runner for functional tests, not the Linux AC-33 isolation proof.
export class TestSandbox {
  constructor() {
    if (process.env.NODE_ENV !== 'test') throw new Error('Test sandbox requires NODE_ENV=test');
    this.launches = 0;
  }
  wrap(command) { this.launches++; return command; }
}
