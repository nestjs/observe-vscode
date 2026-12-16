export interface OrderItem {
  sku: string;
  quantity: number;
}

export interface Order {
  id: number;
  items: OrderItem[];
  total: number;
}

export interface CreateOrderDto {
  items: OrderItem[];
  coupon?: string;
}
