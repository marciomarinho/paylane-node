import { ApiProperty } from '@nestjs/swagger';

export const BATCH_STATUSES = ['SETTLED', 'SUSPENDED'] as const;
export type BatchStatus = (typeof BATCH_STATUSES)[number];

export interface SettlementItem {
  id: number;
  paymentId: string;
  merchantId: string;
  amountMinor: number;
  feeMinor: number;
}

export class SettlementBatchView {
  @ApiProperty({ example: 1 })
  id!: number;

  @ApiProperty({ format: 'uuid' })
  merchantId!: string;

  @ApiProperty({ example: 25000, description: 'Sum of the captured payments in this batch' })
  grossMinor!: number;

  @ApiProperty({ example: 815, description: 'Sum of the per-payment fees' })
  feeMinor!: number;

  @ApiProperty({ example: 24185, description: 'gross − fees, and what is paid out' })
  payoutMinor!: number;

  @ApiProperty({
    enum: BATCH_STATUSES,
    example: 'SETTLED',
    description:
      'SUSPENDED means reconciliation failed — the batch is parked for review instead of paid out.',
  })
  status!: BatchStatus;

  @ApiProperty({ example: '2026-07-31T04:20:00.000Z' })
  createdAt!: string;
}
