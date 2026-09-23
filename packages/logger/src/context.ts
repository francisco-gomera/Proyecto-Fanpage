import { AsyncLocalStorage } from 'node:async_hooks';

export interface TraceContext {
  traceId?: string | undefined;
  requestId?: string | undefined;
  workspaceId?: string | undefined;
  userId?: string | undefined;
  jobId?: string | undefined;
  jobName?: string | undefined;
  [key: string]: unknown;
}

export const traceStorage = new AsyncLocalStorage<TraceContext>();

export function runWithTraceContext<T>(context: TraceContext, fn: () => T): T {
  const current = traceStorage.getStore() || {};
  return traceStorage.run({ ...current, ...context }, fn);
}

export function getTraceContext(): TraceContext | undefined {
  return traceStorage.getStore();
}

export function setTraceContext(update: Partial<TraceContext>): void {
  const store = traceStorage.getStore();
  if (store) {
    Object.assign(store, update);
  }
}
