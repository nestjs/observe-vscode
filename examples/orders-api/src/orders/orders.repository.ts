import { Injectable } from '@nestjs/common';
import { Pool } from 'pg';
import { Order, OrderItem } from './order';

@Injectable()
export class OrdersRepository {
  constructor(private readonly pool: Pool) {}

  async findById(id: number): Promise<Order | undefined> {
    const { rows } = await this.pool.query<Order>(
      'SELECT id, items, total FROM orders WHERE id = $1',
      [id],
    );
    return rows[0];
  }

  async findAll(): Promise<Order[]> {
    const { rows } = await this.pool.query<Order>('SELECT * FROM orders');
    return rows;
  }

  async insert(items: OrderItem[], total: number): Promise<Order> {
    const { rows } = await this.pool.query<Order>(
      'INSERT INTO orders (items, total) VALUES ($1, $2) RETURNING *',
      [JSON.stringify(items), total],
    );
    return rows[0];
  }

  async markRefunded(id: number): Promise<void> {
    await this.pool.query('UPDATE order_refunds SET refunded = true WHERE id = $1', [id]);
  }
}
