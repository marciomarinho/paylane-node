import { ApiProperty } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  ArrayMinSize,
  IsArray,
  IsInt,
  IsNotEmpty,
  IsString,
  MaxLength,
  ValidateNested,
} from 'class-validator';
import { ACCOUNT_TYPES, type AccountType } from '../domain/account-type';

/**
 * Request and response shapes for the ledger API.
 *
 * These decorators are the OpenAPI spec — `npm run openapi` reads them straight off the classes,
 * and the dashboard's typed client is generated from the result. One declaration drives runtime
 * validation, the published contract, and the frontend's types.
 */

export class PostingDto {
  @ApiProperty({
    example: 'scheme_receivable',
    description: 'Account code from the chart of accounts',
  })
  @IsString()
  @IsNotEmpty()
  @MaxLength(64)
  account!: string;

  @ApiProperty({
    example: 12000,
    description:
      'Signed amount in minor units (cents). Positive debits the account, negative credits it. Must be non-zero.',
  })
  @IsInt()
  amountMinor!: number;
}

export class PostEntryRequest {
  @ApiProperty({
    example: 'capture:6d2d5a5e-1f4c-4d9e-9a1b-8f0d2e4c6a71',
    description:
      'Caller-supplied idempotency key. Re-posting the same ref returns the entry recorded the first time.',
  })
  @IsString()
  @IsNotEmpty()
  @MaxLength(200)
  externalRef!: string;

  @ApiProperty({ example: 'capture 6d2d5a5e' })
  @IsString()
  @IsNotEmpty()
  @MaxLength(500)
  description!: string;

  @ApiProperty({
    type: [PostingDto],
    description: 'At least two legs, and they must sum to exactly zero.',
  })
  @IsArray()
  @ArrayMinSize(2)
  @ValidateNested({ each: true })
  @Type(() => PostingDto)
  postings!: PostingDto[];
}

export class PostingView {
  @ApiProperty({ example: 'scheme_receivable' })
  accountCode!: string;

  @ApiProperty({ example: 12000, description: 'Signed minor units' })
  amountMinor!: number;
}

export class JournalEntryView {
  @ApiProperty({ example: 42 })
  id!: number;

  @ApiProperty({ example: 'capture:6d2d5a5e-1f4c-4d9e-9a1b-8f0d2e4c6a71' })
  externalRef!: string;

  @ApiProperty({ example: 'capture 6d2d5a5e' })
  description!: string;

  @ApiProperty({ example: '2026-07-31T04:12:09.881Z' })
  createdAt!: string;

  @ApiProperty({ type: [PostingView] })
  postings!: PostingView[];
}

export class AccountBalanceView {
  @ApiProperty({ example: 'merchant_payable' })
  code!: string;

  @ApiProperty({ example: 'Merchant payable' })
  name!: string;

  @ApiProperty({ enum: ACCOUNT_TYPES, example: 'LIABILITY' })
  type!: AccountType;

  @ApiProperty({ example: 'AUD' })
  currency!: string;

  @ApiProperty({
    example: -9680,
    description:
      'Derived by re-summing the journal. Negative means a credit balance. All balances together sum to zero.',
  })
  balanceMinor!: number;

  @ApiProperty({ example: 3, description: 'How many postings contribute to this balance' })
  postingCount!: number;
}
