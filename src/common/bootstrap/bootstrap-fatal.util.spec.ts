import { handleBootstrapRejection } from './bootstrap-fatal.util';

describe('handleBootstrapRejection (D.14)', () => {
  const originalExit = process.exit;
  const originalError = console.error;

  afterEach(() => {
    process.exit = originalExit;
    console.error = originalError;
  });

  it('registra error truncado y sale con código 1', () => {
    const exitMock = jest.fn(() => undefined as never);
    process.exit = exitMock as typeof process.exit;
    const errorMock = jest.fn();
    console.error = errorMock as typeof console.error;

    handleBootstrapRejection(new Error('listen EADDRINUSE'));

    expect(exitMock).toHaveBeenCalledWith(1);
    expect(errorMock).toHaveBeenCalledTimes(1);
    const payload = JSON.parse(String(errorMock.mock.calls[0][0]));
    expect(payload).toEqual({
      event: 'bootstrap_failed',
      error: 'listen EADDRINUSE',
    });
  });

  it('rechazo no-Error → unknown_bootstrap_error', () => {
    const exitMock = jest.fn(() => undefined as never);
    process.exit = exitMock as typeof process.exit;
    console.error = jest.fn() as typeof console.error;

    handleBootstrapRejection(42);

    expect(exitMock).toHaveBeenCalledWith(1);
    const payload = JSON.parse(String((console.error as jest.Mock).mock.calls[0][0]));
    expect(payload.error).toBe('unknown_bootstrap_error');
  });
});
