import {
  Body,
  Controller,
  DefaultValuePipe,
  Get,
  NotFoundException,
  Param,
  ParseIntPipe,
  Post,
  Query,
} from '@nestjs/common';
import {
  ApiBadRequestResponse,
  ApiCreatedResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiParam,
  ApiQuery,
  ApiTags,
  ApiUnprocessableEntityResponse,
} from '@nestjs/swagger';
import { AccountBalanceView, JournalEntryView, PostEntryRequest } from './ledger.dto';
import { LedgerService, type TrialBalance } from './ledger.service';

@ApiTags('ledger')
@Controller()
export class LedgerController {
  constructor(private readonly ledger: LedgerService) {}

  @Post('journal-entries')
  @ApiOperation({
    summary: 'Post a balanced journal entry',
    description:
      'Idempotent on `externalRef`: re-posting the same ref returns the entry recorded the first ' +
      'time, which is what makes the at-least-once event path safe. The legs must sum to zero — ' +
      'checked in the domain and again by a deferred constraint trigger in Postgres.',
  })
  @ApiCreatedResponse({ type: JournalEntryView })
  @ApiBadRequestResponse({ description: 'The postings do not sum to zero, or a leg is malformed.' })
  @ApiUnprocessableEntityResponse({ description: 'A posting references an unknown account code.' })
  async post(@Body() request: PostEntryRequest): Promise<JournalEntryView> {
    return this.ledger.postEntry(request);
  }

  // Declared before `journal-entries/:ref`: Express matches in registration order, so the literal
  // segment has to win before the parameter can swallow it.
  @Get('journal-entries/recent')
  @ApiOperation({
    summary: 'The tail of the journal, newest first',
    description:
      'What just moved. Corrections appear here as new reversing entries, never as edits.',
  })
  @ApiQuery({ name: 'limit', required: false, example: 10 })
  @ApiOkResponse({ type: [JournalEntryView] })
  async recent(
    @Query('limit', new DefaultValuePipe(10), ParseIntPipe) limit: number,
  ): Promise<JournalEntryView[]> {
    return this.ledger.recentEntries(limit);
  }

  @Get('journal-entries/:ref')
  @ApiOperation({ summary: 'Fetch a journal entry by its external reference' })
  @ApiParam({ name: 'ref', example: 'capture:6d2d5a5e-1f4c-4d9e-9a1b-8f0d2e4c6a71' })
  @ApiOkResponse({ type: JournalEntryView })
  @ApiNotFoundResponse({ description: 'No entry has been posted with that reference.' })
  async byRef(@Param('ref') ref: string): Promise<JournalEntryView> {
    const entry = await this.ledger.findByRef(ref);
    if (!entry) {
      throw new NotFoundException(`no journal entry with external ref '${ref}'`);
    }
    return entry;
  }

  @Get('accounts')
  @ApiOperation({
    summary: 'Every account balance',
    description: 'Balances are derived by re-summing the journal, never stored. They sum to zero.',
  })
  @ApiOkResponse({ type: [AccountBalanceView] })
  async accounts(): Promise<AccountBalanceView[]> {
    return this.ledger.balances();
  }

  @Get('accounts/:code/balance')
  @ApiOperation({ summary: 'One account balance' })
  @ApiParam({ name: 'code', example: 'merchant_payable' })
  @ApiOkResponse({ type: AccountBalanceView })
  @ApiNotFoundResponse({ description: 'No such account code.' })
  async balance(@Param('code') code: string): Promise<AccountBalanceView> {
    const balance = await this.ledger.balance(code);
    if (!balance) {
      throw new NotFoundException(`unknown account code: ${code}`);
    }
    return balance;
  }

  @Get('trial-balance')
  @ApiOperation({
    summary: 'The trial balance',
    description:
      'Every account plus the total across all of them, which must be 0. This is the invariant the ' +
      'whole design protects, exposed so it can be checked from the outside at any time.',
  })
  @ApiOkResponse({
    schema: {
      type: 'object',
      properties: {
        accounts: { type: 'array', items: { $ref: '#/components/schemas/AccountBalanceView' } },
        totalMinor: { type: 'number', example: 0 },
        balanced: { type: 'boolean', example: true },
      },
      required: ['accounts', 'totalMinor', 'balanced'],
    },
  })
  async trialBalance(): Promise<TrialBalance> {
    return this.ledger.trialBalance();
  }
}
