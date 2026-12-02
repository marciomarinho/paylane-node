import { FastifyAdapter } from '@nestjs/platform-fastify';

/**
 * Fastify, configured to behave identically to Express on the one place they diverge.
 *
 * `POST /payments/:id/capture` takes no body, and clients routinely send `Content-Type:
 * application/json` with an empty one anyway (k6 and many HTTP clients do it by default). Express's
 * body parser treats that as `{}`; Fastify rejects it with a 400. Left alone, the *same request*
 * would succeed on one adapter and fail on the other — quietly falsifying the claim in ADR 003 that
 * this is one application on two adapters.
 *
 * The benchmark is what surfaced it: fastify reported exactly one failed request per three-request
 * iteration until this parser was added. Every test that ran on the default adapter was blind to it,
 * which is the argument for running the comparison rather than asserting it.
 *
 * Malformed JSON is still a 400 on both — tolerating an *empty* body is not the same as tolerating
 * garbage, and `adapter-parity.int-spec.ts` pins both halves of that.
 */
export function createFastifyAdapter(): FastifyAdapter {
  const adapter = new FastifyAdapter();
  adapter
    .getInstance()
    .addContentTypeParser(
      'application/json',
      { parseAs: 'string' },
      (_request, body: string, done) => {
        if (body === '') {
          done(null, {});
          return;
        }
        try {
          done(null, JSON.parse(body));
        } catch (error) {
          // Say it is the client's fault, the way Express's body-parser does (`status: 400`).
          // A bare SyntaxError carries no status, and since NestJS 12 it reaches the exception
          // filter as-is — where an error with no status is, correctly, a 500.
          const invalid = Object.assign(
            new Error(
              `Malformed JSON body: ${error instanceof Error ? error.message : 'unparseable'}`,
            ),
            { statusCode: 400 },
          );
          done(invalid, undefined);
        }
      },
    );
  return adapter;
}

/**
 * Nest would otherwise register its own `application/json` parser during init, and Fastify permits
 * exactly one parser per content type. Any code path that builds the app on Fastify must pass this.
 */
export const FASTIFY_APP_OPTIONS = { bodyParser: false } as const;
