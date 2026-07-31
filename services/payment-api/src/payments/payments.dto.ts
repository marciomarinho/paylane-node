import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import {
  IsInt,
  IsNotEmpty,
  IsOptional,
  IsPositive,
  IsString,
  IsUUID,
  Matches,
  MaxLength,
} from 'class-validator';
import { PAYMENT_STATUSES, type PaymentStatus } from '../domain/payment-status';
import type { Payment } from '../domain/payment';
import type { Merchant, MerchantStatus } from '../domain/merchant';

export class CreateMerchantRequest {
  @ApiProperty({ example: 'Acme Coffee' })
  @IsString()
  @IsNotEmpty()
  @MaxLength(200)
  name!: string;

  @ApiProperty({ example: 'BSB-062-000-12345678', description: 'Where payouts are sent' })
  @IsString()
  @IsNotEmpty()
  @MaxLength(100)
  settlementAccount!: string;
}

export class CreatePaymentRequest {
  @ApiProperty({ format: 'uuid', example: '9f1c2d3e-4b5a-6c7d-8e9f-0a1b2c3d4e5f' })
  @IsUUID()
  merchantId!: string;

  @ApiProperty({
    example: 12000,
    description: 'Amount in minor units (cents). A$120.00 is 12000. Never a decimal.',
  })
  @IsInt()
  @IsPositive()
  amountMinor!: number;

  @ApiPropertyOptional({ example: 'AUD', default: 'AUD', description: 'ISO 4217 code' })
  @IsOptional()
  @IsString()
  @Matches(/^[A-Za-z]{3}$/, { message: 'currency must be a 3-letter ISO code' })
  // Normalise before validation so `aud` and `AUD` are the same request — and therefore produce
  // the same idempotency fingerprint.
  @Transform(({ value }: { value: unknown }): unknown =>
    typeof value === 'string' ? value.toUpperCase() : value,
  )
  currency?: string;
}

export class PaymentView {
  @ApiProperty({ format: 'uuid' })
  id!: string;

  @ApiProperty({ format: 'uuid' })
  merchantId!: string;

  @ApiProperty({ example: 12000 })
  amountMinor!: number;

  @ApiProperty({ example: 'AUD' })
  currency!: string;

  @ApiProperty({ enum: PAYMENT_STATUSES, example: 'AUTHORIZED' })
  status!: PaymentStatus;

  @ApiProperty({ example: '2026-07-31T04:12:09.881Z' })
  createdAt!: string;

  @ApiProperty({ example: '2026-07-31T04:12:09.905Z' })
  updatedAt!: string;

  static of(payment: Payment): PaymentView {
    return {
      id: payment.id,
      merchantId: payment.merchantId,
      amountMinor: payment.amountMinor,
      currency: payment.currency,
      status: payment.status,
      createdAt: payment.createdAt.toISOString(),
      updatedAt: payment.updatedAt.toISOString(),
    };
  }
}

export class MerchantView {
  @ApiProperty({ format: 'uuid' })
  id!: string;

  @ApiProperty({ example: 'Acme Coffee' })
  name!: string;

  @ApiProperty({ example: 'BSB-062-000-12345678' })
  settlementAccount!: string;

  @ApiProperty({ enum: ['ACTIVE', 'SUSPENDED'], example: 'ACTIVE' })
  status!: MerchantStatus;

  @ApiProperty({ example: '2026-07-31T04:10:00.000Z' })
  createdAt!: string;

  static of(merchant: Merchant): MerchantView {
    return {
      id: merchant.id,
      name: merchant.name,
      settlementAccount: merchant.settlementAccount,
      status: merchant.status,
      createdAt: merchant.createdAt.toISOString(),
    };
  }
}

/** The `payment.captured` event body, as written to the outbox and consumed by the worker. */
export class CapturedEvent {
  @ApiProperty({ format: 'uuid' })
  paymentId!: string;

  @ApiProperty({ format: 'uuid' })
  merchantId!: string;

  @ApiProperty({ example: 12000 })
  amountMinor!: number;

  @ApiProperty({ example: 'AUD' })
  currency!: string;

  @ApiProperty({ example: '2026-07-31T04:12:09.905Z' })
  capturedAt!: string;
}
