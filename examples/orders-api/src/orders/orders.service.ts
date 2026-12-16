import { Injectable, NotFoundException } from '@nestjs/common';
import { CreateOrderDto, Order } from './order';
import { OrdersRepository } from './orders.repository';
import { PricingService } from './pricing.service';

@Injectable()
export class OrdersService {
  constructor(
    private readonly repository: OrdersRepository,
    private readonly pricing: PricingService,
  ) {}

  async findOne(id: number): Promise<Order> {
    const order = await this.repository.findById(id);
    if (!order) {
      throw new NotFoundException(`Order ${id} not found`);
    }
    return order;
  }

  async create({ items, coupon }: CreateOrderDto): Promise<Order> {
    const total = await this.pricing.total(items);
    return this.repository.insert(items, this.applyDiscount(total, coupon));
  }

  async refund(id: number): Promise<void> {
    const order = await this.findOne(id);
    await this.repository.markRefunded(order.id);
  }

  private applyDiscount(total: number, coupon?: string): number {
    return coupon === 'WELCOME' ? total * 0.9 : total;
  }

  async exportLegacyCsv(): Promise<string> {
    const orders = await this.repository.findAll();
    return orders.map(({ id, total }) => `${id};${total}`).join('\n');
  }
}
