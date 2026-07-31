import {
  Body,
  Controller,
  DefaultValuePipe,
  Get,
  Headers,
  HttpCode,
  HttpStatus,
  NotFoundException,
  Param,
  ParseIntPipe,
  ParseUUIDPipe,
  Post,
  Query,
} from '@nestjs/common';
import {
  ApiBadRequestResponse,
  ApiConflictResponse,
  ApiCreatedResponse,
  ApiHeader,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiQuery,
  ApiTags,
} from '@nestjs/swagger';
import { IdempotencyService } from '../idempotency/idempotency.service';
import {
  CreateMerchantRequest,
  CreatePaymentRequest,
  MerchantView,
  PaymentView,
} from './payments.dto';
import { PaymentService } from './payment.service';

const IDEMPOTENCY_HEADER = 'idempotency-key';
const DEFAULT_CURRENCY = 'AUD';
const MAX_LIST_LIMIT = 500;

/** Documents the header on every write, so the requirement is visible in the published spec. */
const IdempotencyKeyHeader = (): MethodDecorator =>
  ApiHeader({
    name: 'Idempotency-Key',
    required: true,
    description:
      'Client-generated key. Replaying the same key returns the original response without ' +
      'repeating the effect; reusing it with a different body is a 409.',
    example: 'pay-12000-attempt-1',
  });

@ApiTags('payments')
@Controller()
export class PaymentsController {
  constructor(
    private readonly payments: PaymentService,
    private readonly idempotency: IdempotencyService,
  ) {}

  @Post('merchants')
  @HttpCode(HttpStatus.CREATED)
  @IdempotencyKeyHeader()
  @ApiOperation({ summary: 'Onboard a merchant' })
  @ApiCreatedResponse({ type: MerchantView })
  @ApiBadRequestResponse({ description: 'Missing Idempotency-Key, or an invalid body.' })
  @ApiConflictResponse({ description: 'Idempotency-Key reused with a different body.' })
  async createMerchant(
    @Headers(IDEMPOTENCY_HEADER) key: string | undefined,
    @Body() request: CreateMerchantRequest,
  ): Promise<MerchantView> {
    const fingerprint = IdempotencyService.fingerprint(
      'POST /merchants',
      request.name,
      request.settlementAccount,
    );
    return this.idempotency.runIdempotent(key, fingerprint, HttpStatus.CREATED, () =>
      this.payments.createMerchant(request.name, request.settlementAccount),
    );
  }

  @Post('payments')
  @HttpCode(HttpStatus.CREATED)
  @IdempotencyKeyHeader()
  @ApiOperation({
    summary: 'Take a payment (create + authorize)',
    description:
      'Creates the intent and authorizes it. Emitting `payment.captured` happens on capture, not here.',
  })
  @ApiCreatedResponse({ type: PaymentView })
  @ApiBadRequestResponse({ description: 'Missing Idempotency-Key, or an invalid body.' })
  @ApiNotFoundResponse({ description: 'Unknown merchant.' })
  @ApiConflictResponse({ description: 'Idempotency-Key reused with a different body.' })
  async createPayment(
    @Headers(IDEMPOTENCY_HEADER) key: string | undefined,
    @Body() request: CreatePaymentRequest,
  ): Promise<PaymentView> {
    const currency = request.currency ?? DEFAULT_CURRENCY;
    const fingerprint = IdempotencyService.fingerprint(
      'POST /payments',
      request.merchantId,
      request.amountMinor,
      currency,
    );
    return this.idempotency.runIdempotent(key, fingerprint, HttpStatus.CREATED, () =>
      this.payments.createAndAuthorize(request.merchantId, request.amountMinor, currency),
    );
  }

  @Post('payments/:id/capture')
  @HttpCode(HttpStatus.OK)
  @IdempotencyKeyHeader()
  @ApiOperation({
    summary: 'Capture an authorized payment',
    description:
      'Moves the payment to CAPTURED and writes `payment.captured` to the outbox in the same ' +
      'transaction. Capturing an already-captured payment with a *different* key is a 409 from the ' +
      'state machine — only a replay of the same key is a no-op.',
  })
  @ApiOkResponse({ type: PaymentView })
  @ApiNotFoundResponse({ description: 'Unknown payment.' })
  @ApiConflictResponse({
    description: 'Illegal state transition, or key reused with a different body.',
  })
  async capture(
    @Headers(IDEMPOTENCY_HEADER) key: string | undefined,
    @Param('id', ParseUUIDPipe) id: string,
  ): Promise<PaymentView> {
    const fingerprint = IdempotencyService.fingerprint('POST /payments/capture', id);
    return this.idempotency.runIdempotent(key, fingerprint, HttpStatus.OK, () =>
      this.payments.capture(id),
    );
  }

  @Get('payments/:id')
  @ApiOperation({ summary: 'Fetch one payment' })
  @ApiOkResponse({ type: PaymentView })
  @ApiNotFoundResponse({ description: 'Unknown payment.' })
  async get(@Param('id', ParseUUIDPipe) id: string): Promise<PaymentView> {
    const payment = await this.payments.find(id);
    if (!payment) {
      throw new NotFoundException(`unknown payment: ${id}`);
    }
    return payment;
  }

  @Get('payments')
  @ApiOperation({ summary: 'Most recent payments' })
  @ApiQuery({ name: 'limit', required: false, example: 50 })
  @ApiOkResponse({ type: [PaymentView] })
  async list(
    @Query('limit', new DefaultValuePipe(50), ParseIntPipe) limit: number,
  ): Promise<PaymentView[]> {
    return this.payments.listRecent(Math.min(Math.max(limit, 1), MAX_LIST_LIMIT));
  }

  @Get('merchants')
  @ApiOperation({ summary: 'All merchants' })
  @ApiOkResponse({ type: [MerchantView] })
  async merchants(): Promise<MerchantView[]> {
    return this.payments.listMerchants();
  }
}
