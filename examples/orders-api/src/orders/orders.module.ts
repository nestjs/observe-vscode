import { Module } from '@nestjs/common';
import { Pool } from 'pg';
import { OrdersController } from './orders.controller';
import { OrdersRepository } from './orders.repository';
import { OrdersService } from './orders.service';
import { PricingService } from './pricing.service';

@Module({
  controllers: [OrdersController],
  providers: [
    OrdersService,
    OrdersRepository,
    PricingService,
    { provide: Pool, useFactory: () => new Pool() },
  ],
})
export class OrdersModule {}
