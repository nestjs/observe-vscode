import { Injectable } from '@nestjs/common';
import { OrderItem } from './order';

const PRICES: Record<string, number> = { mug: 12, shirt: 25, sticker: 3 };

@Injectable()
export class PricingService {
  async total(items: OrderItem[]): Promise<number> {
    let total = 0;
    for (const item of items) {
      total += await this.priceOf(item);
    }
    return total;
  }

  async priceOf({ sku, quantity }: OrderItem): Promise<number> {
    return (PRICES[sku] ?? 10) * quantity;
  }
}
