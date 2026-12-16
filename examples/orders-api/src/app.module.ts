import { Module } from '@nestjs/common';
import { createObserveModule } from '@nestjs/observe';
import { OrdersModule } from './orders/orders.module';

export const { ObserveModule, ObserveInstrument } = createObserveModule();

@Module({
  imports: [ObserveModule.forRoot({ serviceId: 'orders-api' }), OrdersModule],
})
export class AppModule {}
