import { Inject, Injectable, Logger, type OnApplicationShutdown } from '@nestjs/common';
import { type MessageAttributeValue, PublishCommand, SNSClient } from '@aws-sdk/client-sns';
import { injectTraceContext } from '@paylane/platform';

export const SNS_OPTIONS = Symbol('SNS_OPTIONS');

export interface SnsOptions {
  region: string;
  topicArn: string;
  /** When set (e.g. http://localstack:4566) we talk to LocalStack with dummy static credentials. */
  endpoint?: string;
}

/**
 * Publishes domain events to SNS.
 *
 * The trace-context injection is the interesting line. `traceparent` goes into the message
 * attributes, and because the SNS→SQS subscription uses raw message delivery those attributes
 * survive to the consumer, which extracts them and parents its spans to this one. One payment is
 * therefore one trace all the way across the async boundary. The JVM build got that from the
 * OpenTelemetry agent's messaging instrumentation; here it is four explicit lines, which is both
 * fewer moving parts and much easier to point at.
 */
@Injectable()
export class SnsPublisher implements OnApplicationShutdown {
  private readonly logger = new Logger(SnsPublisher.name);
  private readonly client: SNSClient;
  private readonly topicArn: string;

  constructor(@Inject(SNS_OPTIONS) options: SnsOptions) {
    this.topicArn = options.topicArn;
    this.client = new SNSClient({
      region: options.region,
      ...(options.endpoint !== undefined
        ? {
            endpoint: options.endpoint,
            credentials: { accessKeyId: 'test', secretAccessKey: 'test' },
          }
        : {}),
    });
  }

  async publish(type: string, aggregateId: string, payload: string): Promise<string | undefined> {
    const attributes: Record<string, MessageAttributeValue> = {
      type: stringAttribute(type),
      aggregateId: stringAttribute(aggregateId),
    };

    // W3C trace context (traceparent, and tracestate when present) rides the message attributes.
    for (const [name, value] of Object.entries(injectTraceContext())) {
      attributes[name] = stringAttribute(value);
    }

    const result = await this.client.send(
      new PublishCommand({
        TopicArn: this.topicArn,
        Message: payload,
        MessageAttributes: attributes,
      }),
    );
    this.logger.debug(`published ${type} for ${aggregateId} as ${result.MessageId ?? '?'}`);
    return result.MessageId;
  }

  onApplicationShutdown(): void {
    this.client.destroy();
  }
}

function stringAttribute(value: string): MessageAttributeValue {
  return { DataType: 'String', StringValue: value };
}
