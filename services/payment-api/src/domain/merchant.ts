export type MerchantStatus = 'ACTIVE' | 'SUSPENDED';

export interface Merchant {
  id: string;
  name: string;
  settlementAccount: string;
  status: MerchantStatus;
  createdAt: Date;
}
