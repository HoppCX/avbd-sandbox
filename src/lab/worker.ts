// Entry point of the solver workers. Everything happens in LabSession, which also runs without a worker.
import type { FromWorker, ToWorker } from './protocol.ts';
import { LabSession } from './session.ts';

/** The part of DedicatedWorkerGlobalScope used here; the DOM typings the project is compiled with do not have it. */
interface WorkerScope {
  onmessage: ((e: MessageEvent<ToWorker>) => void) | null;
  postMessage(message: FromWorker, transfer?: Transferable[]): void;
}

const scope = globalThis as unknown as WorkerScope;
const session = new LabSession((message, transfer) => scope.postMessage(message, transfer));
scope.onmessage = (e) => session.handle(e.data);
