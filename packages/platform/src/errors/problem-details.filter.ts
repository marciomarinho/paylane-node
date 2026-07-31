import {
  type ArgumentsHost,
  Catch,
  type ExceptionFilter,
  HttpException,
  HttpStatus,
  Logger,
} from '@nestjs/common';
import { HttpAdapterHost } from '@nestjs/core';
import { DomainError } from './domain-errors';

/** RFC 7807 problem detail — the wire shape of every error this API returns. */
export interface ProblemDetail {
  type: string;
  title: string;
  status: number;
  detail: string;
  instance?: string;
  /** Present on validation failures: one entry per rejected field. */
  errors?: string[];
}

/** Statuses at or above this are ours to explain, so they get logged with a stack. */
const SERVER_ERROR_THRESHOLD = 500;

const TITLES: Record<number, string> = {
  400: 'Bad Request',
  401: 'Unauthorized',
  403: 'Forbidden',
  404: 'Not Found',
  409: 'Conflict',
  422: 'Unprocessable Entity',
  500: 'Internal Server Error',
  503: 'Service Unavailable',
};

/**
 * One error contract for the whole API, in `application/problem+json`.
 *
 * Written against `HttpAdapterHost` rather than an Express `Response` so it works unchanged on
 * both HTTP adapters — the payment-api runs on either (see ADR 003), and an error filter that only
 * worked on one of them would quietly undermine that claim.
 */
@Catch()
export class ProblemDetailsFilter implements ExceptionFilter {
  private readonly logger = new Logger(ProblemDetailsFilter.name);

  constructor(private readonly adapterHost: HttpAdapterHost) {}

  catch(exception: unknown, host: ArgumentsHost): void {
    const { httpAdapter } = this.adapterHost;
    const response = host.switchToHttp().getResponse<unknown>();
    const request = host.switchToHttp().getRequest<unknown>();
    // `getRequestUrl` is typed loosely across adapters; narrow it before it reaches the payload.
    const requestUrl: unknown = httpAdapter.getRequestUrl(request);
    const problem = this.toProblem(
      exception,
      typeof requestUrl === 'string' ? requestUrl : undefined,
    );

    if (problem.status >= SERVER_ERROR_THRESHOLD) {
      this.logger.error(
        `${problem.status} ${problem.detail}`,
        exception instanceof Error ? exception.stack : undefined,
      );
    }

    httpAdapter.setHeader(response, 'Content-Type', 'application/problem+json');
    httpAdapter.reply(response, problem, problem.status);
  }

  private toProblem(exception: unknown, instance: string | undefined): ProblemDetail {
    if (exception instanceof DomainError) {
      return this.problem(exception.status, exception.message, instance, exception.code);
    }

    if (exception instanceof HttpException) {
      const status = exception.getStatus();
      const body = exception.getResponse();
      const { detail, errors } = describeHttpException(body, exception.message);
      const problem = this.problem(status, detail, instance);
      return errors ? { ...problem, errors } : problem;
    }

    return this.problem(
      HttpStatus.INTERNAL_SERVER_ERROR,
      exception instanceof Error ? exception.message : 'unexpected error',
      instance,
    );
  }

  private problem(
    status: number,
    detail: string,
    instance: string | undefined,
    code?: string,
  ): ProblemDetail {
    const title = TITLES[status] ?? 'Error';
    return {
      type: `https://paylane.dev/problems/${code ?? slug(title)}`,
      title,
      status,
      detail,
      ...(instance !== undefined ? { instance } : {}),
    };
  }
}

/** Nest's ValidationPipe puts field errors in `message`; lift them into `errors`. */
function describeHttpException(
  body: unknown,
  fallback: string,
): { detail: string; errors?: string[] } {
  if (typeof body === 'string') {
    return { detail: body };
  }
  if (typeof body === 'object' && body !== null && 'message' in body) {
    const { message } = body;
    if (Array.isArray(message)) {
      const errors = message.map((entry) => String(entry));
      return { detail: errors.join('; '), errors };
    }
    if (typeof message === 'string') {
      return { detail: message };
    }
  }
  return { detail: fallback };
}

function slug(title: string): string {
  return title.toLowerCase().replace(/\s+/g, '-');
}
