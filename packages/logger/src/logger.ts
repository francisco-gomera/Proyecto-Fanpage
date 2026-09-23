import { redactSensitiveData } from './redact.js';
import { getTraceContext } from './context.js';

export type LogLevel = 'debug' | 'info' | 'warn' | 'error';

const LEVEL_SEVERITY: Record<LogLevel, number> = {
  debug: 10,
  info: 20,
  warn: 30,
  error: 40,
};

export interface LogEntry {
  timestamp: string;
  level: LogLevel;
  message: string;
  context?: string | undefined;
  traceId?: string | undefined;
  requestId?: string | undefined;
  workspaceId?: string | undefined;
  userId?: string | undefined;
  jobId?: string | undefined;
  jobName?: string | undefined;
  error?:
    | {
        name: string;
        message: string;
        stack?: string | undefined;
        code?: string | number | undefined;
      }
    | undefined;
  [key: string]: unknown;
}

export interface LoggerOptions {
  context?: string | undefined;
  minLevel?: LogLevel | undefined;
  bindings?: Record<string, unknown> | undefined;
  destination?: ((jsonLine: string, level: LogLevel) => void) | undefined;
}

export class StructuredLogger {
  private readonly context: string | undefined;
  private readonly minLevel: LogLevel;
  private readonly bindings: Record<string, unknown>;
  private readonly destination: (jsonLine: string, level: LogLevel) => void;

  constructor(options: LoggerOptions = {}) {
    this.context = options.context;
    this.minLevel =
      options.minLevel ||
      (process.env.LOG_LEVEL as LogLevel) ||
      (process.env.NODE_ENV === 'test' ? 'error' : 'info');
    this.bindings = options.bindings || {};
    this.destination =
      options.destination ||
      ((line: string, level: LogLevel) => {
        if (level === 'error' || level === 'warn') {
          process.stderr.write(line + '\n');
        } else {
          process.stdout.write(line + '\n');
        }
      });
  }

  private shouldLog(level: LogLevel): boolean {
    return LEVEL_SEVERITY[level] >= LEVEL_SEVERITY[this.minLevel];
  }

  private write(
    level: LogLevel,
    message: string,
    meta?: Record<string, unknown>,
    err?: unknown,
  ): void {
    if (!this.shouldLog(level)) return;

    const traceContext = getTraceContext() || {};
    const entry: LogEntry = {
      timestamp: new Date().toISOString(),
      level,
      message,
      ...(this.context !== undefined ? { context: this.context } : {}),
      ...(traceContext.traceId !== undefined ? { traceId: traceContext.traceId } : {}),
      ...(traceContext.requestId !== undefined ? { requestId: traceContext.requestId } : {}),
      ...(traceContext.workspaceId !== undefined ? { workspaceId: traceContext.workspaceId } : {}),
      ...(traceContext.userId !== undefined ? { userId: traceContext.userId } : {}),
      ...(traceContext.jobId !== undefined ? { jobId: traceContext.jobId } : {}),
      ...(traceContext.jobName !== undefined ? { jobName: traceContext.jobName } : {}),
      ...this.bindings,
    };

    if (err) {
      if (err instanceof Error) {
        entry.error = {
          name: err.name,
          message: err.message,
          ...(err.stack !== undefined ? { stack: err.stack } : {}),
          ...('code' in err && (err as any).code !== undefined ? { code: (err as any).code } : {}),
        };
      } else {
        entry.error = {
          name: 'Error',
          message: typeof err === 'string' ? err : JSON.stringify(err),
        };
      }
    }

    if (meta && typeof meta === 'object') {
      const sanitized = redactSensitiveData(meta) as Record<string, unknown>;
      Object.assign(entry, sanitized);
    }

    if (entry.error) {
      entry.error = redactSensitiveData(entry.error) as LogEntry['error'];
    }

    const json = JSON.stringify(entry);
    this.destination(json, level);
  }

  debug(message: string, meta?: Record<string, unknown>): void {
    this.write('debug', message, meta);
  }

  info(message: string, meta?: Record<string, unknown>): void {
    this.write('info', message, meta);
  }

  warn(message: string, meta?: Record<string, unknown>, err?: unknown): void {
    this.write('warn', message, meta, err);
  }

  error(message: string, err?: unknown, meta?: Record<string, unknown>): void {
    this.write('error', message, meta, err);
  }

  child(options: { context?: string | undefined; [key: string]: unknown }): StructuredLogger {
    const { context, ...bindings } = options;
    return new StructuredLogger({
      context: context !== undefined ? context : this.context,
      minLevel: this.minLevel,
      bindings: { ...this.bindings, ...bindings },
      destination: this.destination,
    });
  }

  // NestJS LoggerService compatible methods
  log(message: any, ...optionalParams: any[]): void {
    const { context, meta } = this.parseNestParams(optionalParams);
    const effectiveLogger = context ? this.child({ context }) : this;
    effectiveLogger.info(String(message), meta);
  }

  verbose(message: any, ...optionalParams: any[]): void {
    const { context, meta } = this.parseNestParams(optionalParams);
    const effectiveLogger = context ? this.child({ context }) : this;
    effectiveLogger.debug(String(message), meta);
  }

  fatal(message: any, ...optionalParams: any[]): void {
    const { context, meta, err } = this.parseNestParams(optionalParams);
    const effectiveLogger = context ? this.child({ context }) : this;
    effectiveLogger.error(String(message), err, meta);
  }

  private parseNestParams(params: any[]): {
    context?: string | undefined;
    meta?: Record<string, unknown> | undefined;
    err?: unknown;
  } {
    let context: string | undefined;
    let meta: Record<string, unknown> | undefined;
    let err: unknown;

    for (const p of params) {
      if (typeof p === 'string' && context === undefined) {
        context = p;
      } else if (p instanceof Error) {
        err = p;
      } else if (typeof p === 'object' && p !== null) {
        meta = { ...meta, ...p };
      }
    }
    const result: {
      context?: string | undefined;
      meta?: Record<string, unknown> | undefined;
      err?: unknown;
    } = {};
    if (context !== undefined) result.context = context;
    if (meta !== undefined) result.meta = meta;
    if (err !== undefined) result.err = err;
    return result;
  }
}

export const logger = new StructuredLogger();
