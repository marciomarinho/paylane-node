import {
  type ArgumentsHost,
  BadRequestException,
  HttpException,
  HttpStatus,
  NotFoundException,
} from '@nestjs/common';
import type { HttpAdapterHost } from '@nestjs/core';
import { BadRequestError, ConflictError, NotFoundError, UnprocessableError } from './domain-errors';
import { type ProblemDetail, ProblemDetailsFilter } from './problem-details.filter';

/**
 * One error contract for the whole API.
 *
 * Written against the adapter abstraction rather than an Express `Response`, so these tests also
 * document *why*: the payment-api runs on either HTTP adapter, and an error filter that only worked
 * on one of them would quietly undermine that.
 */
describe('ProblemDetailsFilter', () => {
  let replies: { body: ProblemDetail; status: number }[];
  let headers: Record<string, string>;
  let filter: ProblemDetailsFilter;

  const host = (): ArgumentsHost =>
    ({
      switchToHttp: () => ({
        getResponse: () => ({ kind: 'response' }),
        getRequest: () => ({ kind: 'request' }),
      }),
    }) as unknown as ArgumentsHost;

  beforeEach(() => {
    replies = [];
    headers = {};
    const adapterHost = {
      httpAdapter: {
        getRequestUrl: () => '/payments',
        setHeader: (_response: unknown, name: string, value: string) => {
          headers[name] = value;
        },
        reply: (_response: unknown, body: ProblemDetail, status: number) => {
          replies.push({ body, status });
        },
      },
    } as unknown as HttpAdapterHost;
    filter = new ProblemDetailsFilter(adapterHost);
  });

  const caught = (exception: unknown): { body: ProblemDetail; status: number } => {
    filter.catch(exception, host());
    const reply = replies.at(-1);
    if (!reply) {
      throw new Error('the filter did not reply');
    }
    return reply;
  };

  it('always answers with application/problem+json', () => {
    caught(new BadRequestError('nope'));
    expect(headers['Content-Type']).toBe('application/problem+json');
  });

  it('maps each domain error to its own status', () => {
    expect(caught(new BadRequestError('bad')).status).toBe(400);
    expect(caught(new NotFoundError('payment', 'p1')).status).toBe(404);
    expect(caught(new ConflictError('conflict')).status).toBe(409);
    expect(caught(new UnprocessableError('unknown account')).status).toBe(422);
  });

  it('carries the domain message as the problem detail', () => {
    const { body } = caught(new NotFoundError('payment', 'p1'));
    expect(body).toMatchObject({
      title: 'Not Found',
      status: 404,
      detail: 'unknown payment: p1',
      instance: '/payments',
    });
    expect(body.type).toContain('not-found');
  });

  it('maps a Nest HttpException to the same shape', () => {
    const { body, status } = caught(new NotFoundException('no such thing'));
    expect(status).toBe(404);
    expect(body.detail).toBe('no such thing');
  });

  /** ValidationPipe reports one message per rejected field; those belong in `errors`. */
  it('lifts validation messages into an errors array', () => {
    const { body } = caught(
      new BadRequestException([
        'merchantId must be a UUID',
        'amountMinor must be a positive number',
      ]),
    );
    expect(body.errors).toEqual([
      'merchantId must be a UUID',
      'amountMinor must be a positive number',
    ]);
    expect(body.detail).toBe('merchantId must be a UUID; amountMinor must be a positive number');
  });

  it('handles an HttpException carrying a plain string body', () => {
    const { body, status } = caught(new HttpException('teapot', HttpStatus.I_AM_A_TEAPOT));
    expect(status).toBe(418);
    expect(body.detail).toBe('teapot');
    // No title is defined for 418; it degrades rather than crashing.
    expect(body.title).toBe('Error');
  });

  /** An unexpected error must still produce the documented contract, not an HTML stack trace. */
  it('turns an unknown error into a 500 problem detail', () => {
    const { body, status } = caught(new Error('something exploded'));
    expect(status).toBe(500);
    expect(body).toMatchObject({ title: 'Internal Server Error', detail: 'something exploded' });
  });

  /**
   * Body-parse failures are raised by the HTTP layer, not by Nest, so they are not HttpExceptions.
   * Each adapter tags them differently; both must come out as the 400 they are.
   */
  it.each([
    [
      'Express body-parser (status)',
      Object.assign(new SyntaxError('Unexpected token'), { status: 400 }),
    ],
    [
      'Fastify parser (statusCode)',
      Object.assign(new Error('Malformed JSON body'), { statusCode: 400 }),
    ],
  ])('keeps the client-error status a framework attached: %s', (_name, exception) => {
    const { body, status } = caught(exception);
    expect(status).toBe(400);
    expect(body).toMatchObject({ title: 'Bad Request', detail: exception.message });
  });

  it('does not trust a framework-attached 5xx, or a non-numeric status', () => {
    expect(caught(Object.assign(new Error('upstream'), { statusCode: 502 })).status).toBe(500);
    expect(caught(Object.assign(new Error('odd'), { status: '400' })).status).toBe(500);
  });

  it('handles a thrown non-Error', () => {
    const { body, status } = caught('just a string');
    expect(status).toBe(500);
    expect(body.detail).toBe('unexpected error');
  });
});
