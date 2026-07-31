import { Controller, Get, NotFoundException, Param, ParseIntPipe, Post } from '@nestjs/common';
import {
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiParam,
  ApiTags,
} from '@nestjs/swagger';
import { SettlementBatchView } from './settlement.dto';
import { SettlementService } from './settlement.service';

@ApiTags('settlements')
@Controller('settlements')
export class SettlementController {
  constructor(private readonly settlement: SettlementService) {}

  @Post('run')
  @ApiOperation({
    summary: 'Run settlement now',
    description:
      "Batches each merchant's pending captures, reconciles, and pays out. The nightly cron calls " +
      'the same code path, so the on-demand and scheduled runs cannot drift apart.',
  })
  @ApiOkResponse({ type: [SettlementBatchView], description: 'The batches this run created.' })
  async run(): Promise<SettlementBatchView[]> {
    return this.settlement.runSettlement();
  }

  @Get()
  @ApiOperation({ summary: 'All settlement batches, newest first' })
  @ApiOkResponse({ type: [SettlementBatchView] })
  async list(): Promise<SettlementBatchView[]> {
    return this.settlement.listBatches();
  }

  @Get('pending')
  @ApiOperation({
    summary: 'How many captures are awaiting settlement',
    description: 'The settlement backlog — a stuck consumer or poller shows up here first.',
  })
  @ApiOkResponse({
    schema: { type: 'object', properties: { pendingItems: { type: 'number', example: 3 } } },
  })
  async pending(): Promise<{ pendingItems: number }> {
    return { pendingItems: await this.settlement.pendingItemCount() };
  }

  @Get(':id')
  @ApiOperation({ summary: 'One settlement batch' })
  @ApiParam({ name: 'id', example: 1 })
  @ApiOkResponse({ type: SettlementBatchView })
  @ApiNotFoundResponse({ description: 'No such batch.' })
  async get(@Param('id', ParseIntPipe) id: number): Promise<SettlementBatchView> {
    const batch = await this.settlement.findBatch(id);
    if (!batch) {
      throw new NotFoundException(`unknown settlement batch: ${String(id)}`);
    }
    return batch;
  }
}
